// The durable pack's checkFile hook (VIP-55, VIP-56, VIP-58): what a workflow body cannot hold, where tasks and
// durable waits may run, and tasks that reach the network without a tier. Ported from the Go fork's checker passes
// (typescript/tsc/internal/vibelang/durable_*.go) onto the lowered TypeScript: a task is `$task<S>()(tag, statics,
// schemas, function call(…) { return $gen(function* () { … }) })`, a workflow `$workflow(tag, statics, schemas,
// function call…, deps, children)`, and `try X` is `(yield* $run($try(X)))`. Codes are DUR + the legacy number.
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult } from "vibelang-lang-mapper"

const EK5502 = "{0} is a task, which runs only as a step of a workflow. Call it from a workflow's `effect call`, or write it as an `effect function`."
const EK5504 = "In a workflow, try runs a durable step or wait: a task, a workflow, W.child(…), Experimental.Durable.sleep or until, a signal's wait(), Experimental.Human, or try.all, try.race or try.any over those. {0} is not one; move this work into a task."
const EK5504Sleep = "{0} holds a fiber and vanishes on a restart, so it cannot run in a workflow. Use Experimental.Durable.sleep instead."
const EK5504Timeout = "{0} holds a fiber and vanishes on a restart, so it cannot run in a workflow. Bound a step with try.race [step, Experimental.Durable.sleep(…)], or set static readonly deadline on the workflow."
const EK5505 = "A workflow's plan is decided before it runs, so its body reads no clock, randomness or module-level let: {0}. Move the read into a task and use its result."
const EK5506 = "A workflow's plan is fixed before it runs, so {0} has no loops and no reassignments. Write the repeated work as a task, or run steps at once with try.all."
const EK5507 = "{0} reaches itself through try {1}(…), and its plan would never end. A workflow's steps never run the workflow again."
const EK5508 = "{0} ends this round and starts the next, so it stands only as a return operand: return {0}."
const EK5509 = "This retryPolicy has neither maxAttempts nor expirationMs, so it never gives up. Bound it with one of them."
const EK5601Timer = "{0} is a durable timer, which parks a workflow run. Use `sleep` in ordinary effect code, or move the wait into a workflow's `effect call`."
const EK5601Wait = "{0} is a durable wait, which runs only inside a workflow. Move the wait into a workflow's `effect call`."
const EK5801 = "Task {0} requires {1} and declares no `tier`, so it defaults to `\"sealed\"`. Declare `static readonly tier` as `\"sealed\"`, `\"compensable\"`, or `\"irreversible\"`."

const format = (text: string, ...args: string[]): string => text.replace(/\{(\d)\}/g, (_, i: string) => args[+i] ?? "")
/** A lowering helper, possibly renamed by hygiene ($gen, $gen_1). */
const helper = (node: ts.Node | undefined, name: string): boolean => !!node && node.kind === K().Identifier && new RegExp(`^\\${name}(_\\d+)?$`).test((node as ts.Identifier).text)

let kinds: typeof ts.SyntaxKind | undefined
const K = (): typeof ts.SyntaxKind => kinds!

type Durable = "task" | "workflow"
interface Declaration { readonly kind: Durable; readonly call: ts.CallExpression; readonly name: string; readonly body?: ts.FunctionLikeDeclaration }

class Checker {
  readonly diagnostics: CheckFileDiagnostic[] = []
  readonly declarations = new Map<string, Declaration>()
  /** Same-file `const a = b.c` and `const { c: a } = b` aliases: name -> the dotted path it stands for. */
  readonly aliases = new Map<string, string>()
  readonly moduleLets = new Set<string>()
  /** Names imported from modules other than the lowering's prelude. */
  readonly imported = new Set<string>()
  private readonly typeCache = new Map<number, Promise<string | undefined>>()

  readonly ctx: CheckContext
  readonly t: typeof ts
  readonly file: ts.SourceFile

  constructor(ctx: CheckContext, t: typeof ts, file: ts.SourceFile) {
    this.ctx = ctx
    this.t = t
    this.file = file
  }

  report(node: ts.Node, code: number, messageText: string, category?: "warning", withTry = false): void {
    let { start, end } = this.ctx.virtual.toOriginal(node.getStart(this.file), node.end)
    // A tried call starts at its `try`, as the Go parser's call node did.
    const keyword = withTry ? /\btry\s+$/.exec(this.ctx.originalText.slice(Math.max(0, start - 16), start)) : null
    if (keyword) start -= keyword[0].length
    if (this.diagnostics.some(d => d.code === code && d.start === start)) return
    this.diagnostics.push({ start, length: end - start, code, messageText, ...category ? { category } : {} })
  }

  /** The type of the virtual node, as tsgo prints it, or undefined when the host cannot answer. */
  typeOf(node: ts.Node): Promise<string | undefined> {
    const offset = node.getStart(this.file)
    let found = this.typeCache.get(offset)
    if (!found) {
      found = this.ctx.queryType({ kind: "typeAtOffset", offset, originalOffset: false }).then(r => r.found ? r.typeString : undefined, () => undefined)
      this.typeCache.set(offset, found)
    }
    return found
  }

  text(node: ts.Node): string {
    const { start, end, fidelity } = this.ctx.virtual.toOriginal(node.getStart(this.file), node.end)
    return fidelity === 0 && end > start ? this.ctx.originalText.slice(start, end) : node.getText(this.file)
  }

  /** Dotted path of an entity name through same-file const aliases: `pause` -> `Experimental.Durable.sleep`. */
  path(node: ts.Expression): string {
    const t = this.t
    node = skipParens(t, node)
    if (t.isIdentifier(node)) return this.aliases.get(node.text) ?? node.text
    if (t.isPropertyAccessExpression(node)) return `${this.path(node.expression)}.${node.name.text}`
    if (t.isCallExpression(node)) return `${this.path(node.expression)}()`
    return ""
  }
}

const skipParens = (t: typeof ts, node: ts.Expression): ts.Expression => {
  while (t.isParenthesizedExpression(node)) node = node.expression
  return node
}

/** `$task<S>()(…)` or `$workflow(…)`. */
function durableKind(c: Checker, node: ts.Node): Durable | undefined {
  const t = c.t
  if (!t.isCallExpression(node)) return undefined
  let callee = node.expression
  if (t.isCallExpression(callee)) callee = callee.expression
  return helper(callee, "$task") ? "task" : helper(callee, "$workflow") ? "workflow" : undefined
}

/** The generator a lowered `effect call` runs: `function call() { return $gen(function* () { … }) }`. */
function effectBody(c: Checker, fn: ts.Node | undefined): ts.FunctionLikeDeclaration | undefined {
  const t = c.t
  if (!fn || !(t.isFunctionExpression(fn) || t.isArrowFunction(fn))) return undefined
  const body = fn.body
  const ret = body && t.isBlock(body) && body.statements.length === 1 && t.isReturnStatement(body.statements[0]) ? body.statements[0].expression : body
  if (ret && t.isCallExpression(ret) && helper(ret.expression, "$gen") && ret.arguments.length === 1 && t.isFunctionExpression(ret.arguments[0])) return ret.arguments[0]
  return fn
}

function collect(c: Checker): void {
  const t = c.t
  for (const statement of c.file.statements) {
    if (t.isImportDeclaration(statement) && t.isStringLiteral(statement.moduleSpecifier) && !/prelude$/.test(statement.moduleSpecifier.text)) {
      const bindings = statement.importClause?.namedBindings
      if (statement.importClause?.name) c.imported.add(statement.importClause.name.text)
      if (bindings && t.isNamedImports(bindings)) for (const e of bindings.elements) c.imported.add(e.name.text)
      if (bindings && t.isNamespaceImport(bindings)) c.imported.add(bindings.name.text)
    }
    if (!t.isVariableStatement(statement)) continue
    const isConst = (statement.declarationList.flags & t.NodeFlags.Const) !== 0
    for (const d of statement.declarationList.declarations) {
      if (!isConst && t.isIdentifier(d.name)) c.moduleLets.add(d.name.text)
      if (!isConst || !d.initializer) continue
      const kind = durableKind(c, d.initializer)
      if (kind && t.isIdentifier(d.name)) {
        const call = d.initializer as ts.CallExpression
        c.declarations.set(d.name.text, { kind, call, name: d.name.text, body: effectBody(c, call.arguments[3]) })
      } else if (t.isIdentifier(d.name) && (t.isIdentifier(d.initializer) || t.isPropertyAccessExpression(d.initializer))) {
        c.aliases.set(d.name.text, c.path(d.initializer))
      } else if (t.isObjectBindingPattern(d.name)) {
        const from = c.path(d.initializer)
        for (const e of d.name.elements) {
          const prop = e.propertyName && t.isIdentifier(e.propertyName) ? e.propertyName.text : t.isIdentifier(e.name) ? e.name.text : ""
          if (prop && t.isIdentifier(e.name)) c.aliases.set(e.name.text, `${from}.${prop}`)
        }
      }
      if (t.isIdentifier(d.name) && t.isCallExpression(d.initializer) && /(^|\.)Durable\.signal$/.test(c.path(d.initializer.expression))) {
        c.aliases.set(d.name.text, "Durable.Signal")
      }
    }
  }
}

/** The operand of a lowered try: X of `$run($try(X))`, or the operation of `$run(Effect.all([…]))`. */
function triedOperand(c: Checker, node: ts.Node): ts.Expression | undefined {
  const t = c.t
  if (!t.isCallExpression(node) || !helper(node.expression, "$run") || node.arguments.length !== 1) return undefined
  const inner = skipParens(t, node.arguments[0])
  if (t.isCallExpression(inner) && helper(inner.expression, "$try") && inner.arguments.length === 1) return inner.arguments[0]
  return inner
}

/** The elements of try.all, try.race and try.any (`Effect.all([…])`, `Effect.raceAll`, `Effect.raceAllFirst`). */
function operationElements(c: Checker, node: ts.Expression): readonly ts.Expression[] | undefined {
  const t = c.t
  node = skipParens(t, node)
  if (!t.isCallExpression(node) || !t.isPropertyAccessExpression(node.expression) || !t.isIdentifier(node.expression.expression)) return undefined
  if (node.expression.expression.text !== "Effect" || !["all", "raceAll", "raceAllFirst"].includes(node.expression.name.text)) return undefined
  const list = node.arguments[0]
  return list && t.isArrayLiteralExpression(list) ? list.elements : undefined
}

const WAITS = /(^|\.)Durable\.(sleep|until)$|(^|\.)Human\.(confirm|ask|select|json)$|^Durable\.Signal\.wait$/

/** "timer", "wait" or undefined: a durable wait (VIP-56) by what its callee names through same-file aliases. */
async function durableWait(c: Checker, node: ts.Expression): Promise<"timer" | "wait" | undefined> {
  const t = c.t
  node = skipParens(t, node)
  if (!t.isCallExpression(node) || durableKind(c, node)) return undefined
  const path = c.path(node.expression)
  if (WAITS.test(path)) return /\.(sleep|until)$/.test(path) ? "timer" : "wait"
  const callee = node.expression
  if (t.isPropertyAccessExpression(callee) && callee.name.text === "wait" && !c.declarations.has(c.path(callee.expression))) {
    const type = await c.typeOf(callee.expression)
    if (type && /^(Experimental\.)?(Durable\.)?Signal</.test(type)) return "wait"
  }
  return undefined
}

const isRace = (c: Checker, node: ts.Expression): boolean => {
  node = skipParens(c.t, node)
  return c.t.isCallExpression(node) && /(^|\.)Durable\.race$/.test(c.path(node.expression))
}

/** "task" or "workflow" when node calls one (W.child(…) is a workflow call that starts a separate run). */
async function durableCall(c: Checker, node: ts.Expression): Promise<Durable | "child" | undefined> {
  const t = c.t
  node = skipParens(t, node)
  if (!t.isCallExpression(node) || durableKind(c, node)) return undefined
  const callee = node.expression
  const own = c.declarations.get(c.path(callee))
  if (own) return own.kind
  if (t.isPropertyAccessExpression(callee) && callee.name.text === "child") {
    const of = c.declarations.get(c.path(callee.expression))
    if (of?.kind === "workflow" || /^Workflow</.test(await c.typeOf(callee.expression) ?? "")) return "child"
  }
  if (t.isIdentifier(callee) && c.aliases.has(callee.text)) return undefined
  const type = await c.typeOf(callee)
  return type?.startsWith("Task<") ? "task" : type?.startsWith("Workflow<") ? "workflow" : undefined
}

/** A call of an imported entity whose type the host did not answer (or errored via TS2307): neither a step nor proof of one. */
async function unknownImport(c: Checker, node: ts.Expression): Promise<boolean> {
  const t = c.t
  node = skipParens(t, node)
  if (!t.isCallExpression(node)) return false
  let root: ts.Expression = node.expression
  while (t.isPropertyAccessExpression(root)) root = root.expression
  if (!t.isIdentifier(root) || !c.imported.has(root.text)) return false
  const ty = await c.typeOf(node.expression)
  return ty === undefined || (ty === "any" && c.ctx.diagnostics.some(d => d.code === 2307))
}

const FIBER_SLEEP = /^(Effect\.)?(sleep|delay|delayWith)$|^Clock\.sleep$/
const FIBER_TIMEOUT = /^(Effect\.)?(timeout|timeoutOption|timeoutOrElse|timeoutFail|timeoutFailCause)$/

/** A fiber sleep or timeout (Effect.sleep, Effect.timeout, through aliases, pipes and `|>` topics). */
function fiberWait(c: Checker, node: ts.Expression): "sleep" | "timeout" | undefined {
  const t = c.t
  node = skipParens(t, node)
  if (t.isYieldExpression(node) && node.expression) return fiberWait(c, node.expression)
  if (!t.isCallExpression(node)) return undefined
  const callee = skipParens(t, node.expression)
  if (helper(callee, "$run") || helper(callee, "$gen")) {
    const inner = node.arguments[0]
    if (inner && t.isFunctionExpression(inner) && inner.body.statements.length) {
      const last = inner.body.statements[inner.body.statements.length - 1]
      return t.isReturnStatement(last) && last.expression ? fiberWait(c, last.expression) : undefined
    }
    return inner ? fiberWait(c, inner) : undefined
  }
  if (t.isPropertyAccessExpression(callee) && callee.name.text === "pipe") {
    for (const arg of node.arguments) { const kind = fiberWait(c, arg); if (kind) return kind }
    return fiberWait(c, callee.expression)
  }
  if (t.isIdentifier(callee) && isShadowed(c, callee)) return undefined
  const path = c.path(callee)
  return FIBER_SLEEP.test(path) ? "sleep" : FIBER_TIMEOUT.test(path) ? "timeout" : undefined
}

/** A name declared inside a function (a parameter or a local), so not the module's or the platform's. */
function isShadowed(c: Checker, name: ts.Identifier): boolean {
  const t = c.t
  for (let scope: ts.Node | undefined = name.parent; scope && !t.isSourceFile(scope); scope = scope.parent) {
    if (t.isFunctionLike(scope) && scope.parameters.some(p => bindsName(t, p.name, name.text))) return true
    if (t.isBlock(scope) || t.isModuleBlock(scope)) {
      for (const s of scope.statements) {
        if (t.isVariableStatement(s) && s.declarationList.declarations.some(d => bindsName(t, d.name, name.text))) return true
        if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === name.text) return true
      }
    }
  }
  return false
}

function bindsName(t: typeof ts, name: ts.BindingName, text: string): boolean {
  if (t.isIdentifier(name)) return name.text === text
  return name.elements.some(e => !t.isOmittedExpression(e) && bindsName(t, e.name, text))
}

/** The function-like node that owns node, looking through the `$gen` generators of effect functions and blocks. */
function owner(c: Checker, node: ts.Node): ts.Node | undefined {
  const t = c.t
  for (let n = node.parent; n; n = n.parent) {
    if (!t.isFunctionLike(n)) continue
    if (!isGenerator(c, n)) return n
    // `$run($gen(…))` (a `|>` topic) is transparent; an effect function's body is its function; an effect block owns itself.
    const gen = n.parent!
    if (gen.parent && t.isCallExpression(gen.parent) && helper(gen.parent.expression, "$run")) { n = gen; continue }
    const ret = gen.parent
    if (ret && t.isReturnStatement(ret) && t.isBlock(ret.parent) && ret.parent.statements.length === 1 && t.isFunctionLike(ret.parent.parent)) return ret.parent.parent
    if (ret && t.isArrowFunction(ret) && ret.body === gen) return ret
    return n
  }
  return undefined
}

/** The generator of `$gen(function* () { … })`. */
const isGenerator = (c: Checker, n: ts.Node): boolean =>
  c.t.isFunctionExpression(n) && !!n.asteriskToken && !!n.parent && c.t.isCallExpression(n.parent) && helper(n.parent.expression, "$gen")

/** Effect code: the nearest function is a `$gen` generator. */
const inEffectCode = (c: Checker, node: ts.Node): boolean => {
  const fn = nearestFunction(c.t, node)
  return !!fn && isGenerator(c, fn)
}

/** A workflow's `effect call`, or a handler passed to an Effect workflow's `toLayer`. */
function isWorkflowContext(c: Checker, fn: ts.Node | undefined): boolean {
  if (!fn) return false
  if (isWorkflowBody(c, fn)) return true
  let node = fn
  while (node.parent && c.t.isParenthesizedExpression(node.parent)) node = node.parent
  const call = node.parent
  if (!call || !c.t.isCallExpression(call) || !call.arguments.includes(node as ts.Expression)) return false
  const callee = skipParens(c.t, call.expression)
  return c.t.isPropertyAccessExpression(callee) && callee.name.text === "toLayer"
}

const nearestFunction = (t: typeof ts, node: ts.Node): ts.Node | undefined => {
  for (let n = node.parent; n; n = n.parent) if (t.isFunctionLike(n)) return n
  return undefined
}

function insideLoop(t: typeof ts, node: ts.Node, fn: ts.Node): boolean {
  for (let n = node.parent; n && n !== fn; n = n.parent) if (t.isIterationStatement(n, false)) return true
  return false
}

function assignsVariable(t: typeof ts, target: ts.Expression): boolean {
  target = skipParens(t, target)
  if (t.isIdentifier(target)) return true
  if (t.isArrayLiteralExpression(target)) return target.elements.some(e => assignsVariable(t, e))
  if (t.isObjectLiteralExpression(target)) {
    return target.properties.some(p => t.isShorthandPropertyAssignment(p) || t.isPropertyAssignment(p) && assignsVariable(t, p.initializer) ||
      t.isSpreadAssignment(p) && assignsVariable(t, p.expression))
  }
  if (t.isSpreadElement(target)) return assignsVariable(t, target.expression)
  if (t.isBinaryExpression(target) && target.operatorToken.kind === t.SyntaxKind.EqualsToken) return assignsVariable(t, target.left)
  return false
}

/** The left side of an assignment that stands inside another assignment's destructuring target. */
function isAssignmentTarget(t: typeof ts, node: ts.Node): boolean {
  for (let n = node, p = node.parent; p; n = p, p = p.parent) {
    if (t.isParenthesizedExpression(p) || t.isArrayLiteralExpression(p) || t.isObjectLiteralExpression(p) || t.isSpreadElement(p) ||
      t.isPropertyAssignment(p) || t.isShorthandPropertyAssignment(p) || t.isSpreadAssignment(p)) continue
    return t.isBinaryExpression(p) && p.operatorToken.kind === t.SyntaxKind.EqualsToken && p.left === n
  }
  return false
}

const IMPURE = new Set(["Date.now", "Math.random", "performance.now", "crypto.randomUUID", "crypto.getRandomValues"])

/** The global a name or globalThis.name resolves to, unless a local or module binding shadows it. */
function hostGlobal(c: Checker, node: ts.Expression): string {
  const t = c.t
  node = skipParens(t, node)
  if (t.isPropertyAccessExpression(node) && hostGlobal(c, node.expression) === "globalThis") return node.name.text
  if (!t.isIdentifier(node) || isShadowed(c, node)) return ""
  const moduleBinding = c.file.statements.some(s => t.isVariableStatement(s) && s.declarationList.declarations.some(d => bindsName(t, d.name, node.text)) ||
    (t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === node.text)
  return moduleBinding ? "" : node.text
}

/** What node reads that a plan cannot depend on: the clock, randomness or a module-level let. */
function impureRead(c: Checker, node: ts.Node): string {
  const t = c.t
  if (t.isCallExpression(node) && t.isPropertyAccessExpression(node.expression)) {
    const object = hostGlobal(c, node.expression.expression)
    if (object && IMPURE.has(`${object}.${node.expression.name.text}`)) return `${c.text(node.expression)}()`
  }
  if (t.isNewExpression(node) && hostGlobal(c, node.expression) === "Date" && !node.arguments?.length) return "new Date()"
  if (t.isIdentifier(node) && c.moduleLets.has(node.text) && node.parent) {
    const p = node.parent
    if (t.isPropertyAccessExpression(p) && p.name === node) return ""
    if ((t.isPropertyAssignment(p) || t.isVariableDeclaration(p) || t.isParameter(p) || t.isBindingElement(p) || t.isFunctionDeclaration(p)) && p.name === node) return ""
    if (isShadowed(c, node)) return ""
    return node.text
  }
  return ""
}

async function checkOperand(c: Checker, decl: Declaration, operand: ts.Expression, tried = false): Promise<void> {
  const withTry = tried && c.t.isCallExpression(skipParens(c.t, operand))
  const kind = await durableCall(c, operand)
  if (kind === "workflow") {
    const callee = skipParens(c.t, operand) as ts.CallExpression
    if (reaches(c, c.path(callee.expression), decl, new Set())) c.report(operand, 5507, format(EK5507, decl.name, c.text(callee.expression)), undefined, withTry)
    return
  }
  if (kind || isRace(c, operand) || await durableWait(c, operand)) return
  if (await unknownImport(c, operand)) return
  const fiber = fiberWait(c, operand)
  c.report(operand, 5504, format(fiber === "sleep" ? EK5504Sleep : fiber === "timeout" ? EK5504Timeout : EK5504, c.text(operand)), undefined, withTry)
}

/** Whether running the same-file workflow `name` runs decl again, directly or through the workflows it runs. */
function reaches(c: Checker, name: string, decl: Declaration, seen: Set<string>): boolean {
  const target = c.declarations.get(name)
  if (!target || target.kind !== "workflow") return false
  if (target === decl) return true
  if (seen.has(name)) return false
  seen.add(name)
  let found = false
  const visit = (node: ts.Node): void => {
    if (found) return
    const operand = triedOperand(c, node)
    if (operand) {
      for (const e of [operand, ...operationElements(c, operand) ?? []]) {
        const call = skipParens(c.t, e)
        if (c.t.isCallExpression(call) && reaches(c, c.path(call.expression), decl, seen)) { found = true; return }
      }
    }
    c.t.forEachChild(node, visit)
  }
  if (target.body) c.t.forEachChild(target.body, visit)
  return found
}

async function checkWorkflow(c: Checker, decl: Declaration): Promise<void> {
  const t = c.t, fn = decl.body
  if (!fn?.body) return
  const pending: Promise<void>[] = []
  const visit = (node: ts.Node): void => {
    if (nearestFunction(t, node) === fn) {
      if (t.isIterationStatement(node, false)) c.report(node, 5506, format(EK5506, decl.name))
      else if (t.isBinaryExpression(node) && node.operatorToken.kind >= t.SyntaxKind.FirstAssignment && node.operatorToken.kind <= t.SyntaxKind.LastAssignment &&
        assignsVariable(t, node.left) && !isAssignmentTarget(t, node) && !insideLoop(t, node, fn)) c.report(node.left, 5506, format(EK5506, decl.name))
      else if ((t.isPrefixUnaryExpression(node) || t.isPostfixUnaryExpression(node)) && (node.operator === t.SyntaxKind.PlusPlusToken ||
        node.operator === t.SyntaxKind.MinusMinusToken) && t.isIdentifier(skipParens(t, node.operand)) && !insideLoop(t, node, fn)) c.report(node, 5506, format(EK5506, decl.name))
    }
    const read = impureRead(c, node)
    if (read) c.report(node, 5505, format(EK5505, read))
    const operand = triedOperand(c, node)
    if (operand && owner(c, node) === decl.call.arguments[3]) {
      const elements = operationElements(c, operand)
      if (elements) for (const e of elements) pending.push(checkOperand(c, decl, e))
      else pending.push(checkOperand(c, decl, operand, true))
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(fn.body, visit)
  await Promise.all(pending)
}

function checkRetryPolicy(c: Checker, statics: ts.Expression | undefined): void {
  const t = c.t
  if (!statics || !t.isObjectLiteralExpression(statics)) return
  for (const p of statics.properties) {
    if (!t.isPropertyAssignment(p) || !t.isIdentifier(p.name) || p.name.text !== "retryPolicy") continue
    const policy = skipParens(t, p.initializer)
    if (!t.isObjectLiteralExpression(policy)) continue
    const bounded = policy.properties.some(f => t.isSpreadAssignment(f) || f.name && t.isComputedPropertyName(f.name) ||
      f.name && (t.isIdentifier(f.name) || t.isStringLiteral(f.name)) && ["maxAttempts", "expirationMs"].includes(f.name.text))
    if (!bounded) c.report(p.name, 5509, EK5509, "warning")
  }
}

const hasTier = (c: Checker, statics: ts.Expression | undefined): boolean => !!statics && c.t.isObjectLiteralExpression(statics) &&
  statics.properties.some(p => c.t.isPropertyAssignment(p) && c.t.isIdentifier(p.name) && p.name.text === "tier" &&
    !(c.t.isIdentifier(p.initializer) && p.initializer.text === "undefined"))

/** The requirements (last type argument) of the Effect type text `Effect<A, E, R>`. */
export function requirementsOf(type: string): string {
  const at = type.lastIndexOf("Effect<")
  if (at < 0) return ""
  const args: string[] = []
  let depth = 0, from = at + 7
  for (let i = from; i < type.length; i++) {
    const ch = type[i]
    if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) { if (depth-- === 0) { args.push(type.slice(from, i)); break } }
    else if (ch === "," && depth === 0) { args.push(type.slice(from, i)); from = i + 1 }
  }
  return args.length === 3 ? args[2].trim() : ""
}

async function checkTier(c: Checker, decl: Declaration): Promise<void> {
  if (hasTier(c, decl.call.arguments[1]) || !decl.body) return
  const gen = decl.body.parent
  // The $gen call's type is its signature's return type (a query at its first token would answer for `$gen`).
  const callee = gen && c.t.isCallExpression(gen) ? gen.expression : undefined
  const type = callee ? await c.ctx.queryType({ kind: "callSignatureAtOffset", offset: callee.getStart(c.file), originalOffset: false })
    .then(r => r.found ? r.returnTypeString : undefined, () => undefined) : undefined
  const needed = requirementsOf(type ?? "")
  const services = ["HttpClient", "ChildProcessSpawner"].filter(s => new RegExp(`(^|[^\\w.])${s}\\b`).test(needed))
  if (/\bChildProcess\b(?!Spawner)/.test(needed)) services.push("Experimental.ChildProcess")
  if (!services.length) return
  const tag = decl.call.arguments[0]
  const name = tag && c.t.isStringLiteral(tag) ? tag.text : "task"
  const list = services.length < 3 ? services.join(" and ") : `${services.slice(0, -1).join(", ")} and ${services[services.length - 1]}`
  c.report(tag ?? decl.call, 5801, format(EK5801, name, list), "warning")
}

const isWorkflowBody = (c: Checker, fn: ts.Node | undefined): boolean =>
  !!fn && [...c.declarations.values()].some(d => d.kind === "workflow" && d.call.arguments[3] === fn)

export async function check(ctx: CheckContext): Promise<CheckFileResult | undefined> {
  const text = ctx.virtual.text
  if (!/\$(task|workflow|handoff)|Durable|Human/.test(text)) return undefined
  kinds = ctx.ts.SyntaxKind
  const c = new Checker(ctx, ctx.ts, ctx.virtual.ast)
  const t = c.t
  collect(c)
  const pending: Promise<void>[] = []
  for (const decl of c.declarations.values()) {
    checkRetryPolicy(c, decl.call.arguments[1])
    if (decl.kind === "workflow") pending.push(checkWorkflow(c, decl))
    else pending.push(checkTier(c, decl))
  }
  const visit = (node: ts.Node): void => {
    if (t.isCallExpression(node) && !durableKind(c, node)) {
      const fn = owner(c, node)
      const callee = node.expression
      if (helper(callee, "$handoff") || t.isPropertyAccessExpression(callee) && callee.name.text === "to" && c.declarations.get(c.path(callee.expression))?.kind === "workflow") {
        let top: ts.Node = node
        while (top.parent && t.isParenthesizedExpression(top.parent)) top = top.parent
        if (!top.parent || !t.isReturnStatement(top.parent)) c.report(node, 5508, format(EK5508, c.text(node)))
      } else if (!isWorkflowBody(c, fn) && !isDeclarationList(c, node)) {
        const own = c.declarations.get(c.path(callee))
        if (own?.kind === "task") c.report(callee, 5502, format(EK5502, c.text(callee)))
        else if (!own && t.isIdentifier(callee) && c.imported.has(callee.text)) {
          pending.push(c.typeOf(callee).then(type => { if (type?.startsWith("Task<")) c.report(callee, 5502, format(EK5502, c.text(callee))) }))
        }
      }
    }
    if (t.isCallExpression(node) && inEffectCode(c, node) && !isWorkflowContext(c, owner(c, node))) {
      const call = node
      pending.push(durableWait(c, call).then(wait => {
        if (wait) c.report(call.expression, 5601, format(wait === "timer" ? EK5601Timer : EK5601Wait, c.text(call.expression)))
      }))
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(c.file, visit)
  await Promise.all(pending)
  c.diagnostics.sort((a, b) => a.start - b.start || a.code - b.code)
  return { diagnostics: c.diagnostics }
}


/** A call inside a workflow's dependency lists (`() => [Fetch]`) is not a step. */
const isDeclarationList = (c: Checker, node: ts.Node): boolean => {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    const p = n.parent
    if (p && c.t.isCallExpression(p) && durableKind(c, p) === "workflow" && p.arguments.indexOf(n as ts.Expression) >= 4) return true
  }
  return false
}
