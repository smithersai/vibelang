// Purity (vibelangmapper purity.go): what a top-level Effect function's body says from syntax alone about how its
// calls run. A provably pure body behaves the same as plain JavaScript and as an Effect body: it calls only provably
// pure functions of the same file and pure globals, and has no escaping throw, yield, await, using, for...of, this,
// arguments, or VibeLang syntax. The executable rendering compiles such a function to f$direct and its Effect
// wrapper (D10). Both answers are greatest fixpoints over the file's functions (D56).
import type { ts } from "vibelang-lang-mapper"
import type { Edit } from "../plan.ts"
import type { Projector } from "../projector.ts"
import { builtinGlobals, isDeclarationName, isMemberName, preludeNames } from "../names.ts"
import { isProjectedFunction } from "../functions.ts"
import { nameChain, Resolver } from "../forms/resolve.ts"
import { declaredServices } from "../forms/services.ts"

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean))
/** The prelude names whose calls are Effect operations. */
const EFFECT_OPERATIONS = words(`all die exit forEach log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan
  fork handle resume resumeWith abandon sync callback runPromise runFork runSync runCallback detach forkIn interrupt yieldNow
  uninterruptible restore interruptible try attempt suspend handoff`)
/** effect's root modules with Effect-returning call signatures. */
const EFFECT_MODULES = words(`Arbitrary Cache Cause Channel Clock ConfigProvider Console DateTime Deferred Effect Effectable
  ErrorReporter Fiber FiberHandle FiberMap FiberSet Filter Latch Layer LayerMap LayerRef LogLevel Logger Metric
  PartitionedSemaphore Pool PubSub Pull Queue Random RcMap RcRef Ref Request RequestResolver Resource Schedule Schema
  SchemaGetter SchemaParser Scope ScopedCache ScopedRef Semaphore Stream SubscriptionRef SynchronizedRef TxChunk
  TxDeferred TxHashMap TxHashSet TxPriorityQueue TxPubSub TxQueue TxReentrantLock TxRef TxSemaphore TxSubscriptionRef`)
/** Global objects whose members are plain functions, never service keys. */
const JAVASCRIPT_GLOBALS = words("Math JSON Object Promise Date Reflect Proxy Map Set WeakMap WeakSet Error Intl Atomics ArrayBuffer Uint8Array TextEncoder TextDecoder URL Buffer")

/** The worst thing a body's syntax holds: nothing, a call or for...of syntax cannot tell, or anything else. */
const None = 0, Unknown = 1, Blocking = 2
type Obstacle = 0 | 1 | 2

export interface FunctionPurity {
  readonly name: string
  readonly pure: boolean
}

/** Bindings by name, excluding export specifiers, which reference existing bindings. */
export function purityDeclarations(p: Projector): Map<string, number> {
  const t = p.t, counts = new Map<string, number>()
  const visit = (node: ts.Node): void => {
    if (t.isIdentifier(node) && !p.isSynthesizedNode(node) && !isMemberName(t, node) && isDeclarationName(t, node) &&
      !t.isShorthandPropertyAssignment(node.parent) && !t.isExportSpecifier(node.parent)) counts.set(node.text, (counts.get(node.text) ?? 0) + 1)
    t.forEachChild(node, visit)
  }
  t.forEachChild(p.file, visit)
  return counts
}

export class Purity {
  readonly p: Projector
  readonly t: typeof ts
  readonly r: Resolver
  private servicesValue: ReadonlyMap<string, ts.ClassDeclaration> | undefined

  constructor(p: Projector) { this.p = p; this.t = p.t; this.r = new Resolver(p) }

  private get services(): ReadonlyMap<string, ts.ClassDeclaration> { return this.servicesValue ??= declaredServices(this.r) }

  /** builtinFailure: an unshadowed shipped contract's failure class (JSON.parse: SyntaxError), or "". */
  builtinFailure(call: ts.CallExpression): string {
    const named = nameChain(this.t, call.expression)
    if (!named || call.questionDotToken || this.r.binding(named.root, named.root.text)) return ""
    return this.r.table.builtin([named.root.text, ...named.chain].join("."))
  }

  private isPreludeName(name: string): boolean {
    return preludeNames.has(name) && !this.p.names.declared.has(name) && !this.p.names.topLevel.has(name)
  }

  private isEffectImport(name: string): boolean {
    const from = this.p.names.importedFrom.get(name)
    return from !== undefined && (from === "effect" || from.startsWith("effect/") || from.startsWith("@effect/") || from === "vibelang-runtime") &&
      this.p.names.declarations.get(name) === 1
  }

  /** mayBeServiceKey: a pinned Context key, or a capitalized name that may hold a key. */
  private mayBeServiceKey(receiver: ts.Node): boolean {
    const named = nameChain(this.t, receiver)
    if (named && this.r.table.valueModule(this.r.calleeOf(named.root, named.chain, 0).canonical) === "effect/Context") return true
    if (!this.t.isIdentifier(receiver) || this.p.isSynthesizedNode(receiver)) return false
    const name = receiver.text
    if (name === "" || name[0] < "A" || name[0] > "Z") return false
    if (this.services.has(name)) return true
    const from = this.p.names.importedFrom.get(name)
    if (from !== undefined) return from !== "effect" && !from.startsWith("effect/")
    return !(preludeNames.has(name) || builtinGlobals.has(name) || JAVASCRIPT_GLOBALS.has(name)) || this.p.names.declared.has(name)
  }

  /** callObstacle: one call of a body; callee answers for a same-file function's name. */
  private callObstacle(call: ts.CallExpression, callee: (name: string) => Obstacle | undefined): Obstacle {
    const t = this.t
    if (this.builtinFailure(call) !== "") return Blocking
    if (isPureGlobal(this.p, call)) return None
    const target = call.expression
    if (t.isIdentifier(target)) {
      const name = target.text, o = callee(name)
      if (o !== undefined) return call.questionDotToken ? Math.max(o, Unknown) as Obstacle : o
      if (call.arguments.length === 0 && this.mayBeServiceKey(target)) return Blocking
      if (EFFECT_OPERATIONS.has(name) && (this.isPreludeName(name) || this.isEffectImport(name))) return Blocking
    } else if (t.isPropertyAccessExpression(target) && t.isIdentifier(target.expression)) {
      const name = target.expression.text
      if (this.isEffectImport(name) || EFFECT_MODULES.has(name) && this.isPreludeName(name)) return Blocking
      if (this.mayBeServiceKey(target.expression)) return Blocking
    }
    return Unknown
  }

  /** Whether node runs a try outside any nested function (a try in a parameter default blocks a direct entry). */
  private runsTry(node: ts.Node): boolean {
    if (this.p.isTried(node) || this.p.tryValueHelper(node) === "$try") return true
    if (this.t.isFunctionLike(node)) return false
    return !!this.t.forEachChild(node, n => this.runsTry(n) || undefined)
  }

  /** The worst obstacle in fn's body, outside deferred function and class bodies; computed names and IIFEs run here. */
  bodyObstacle(fn: ts.FunctionDeclaration, callee: (name: string) => Obstacle | undefined): Obstacle {
    const { t, p } = this
    if (fn.parameters.some(parameter => this.runsTry(parameter))) return Blocking
    let worst: Obstacle = None
    const raise = (o: Obstacle): boolean => { if (o > worst) worst = o; return worst === Blocking }
    const K = t.SyntaxKind
    const visit = (node: ts.Node): boolean => {
      if (p.isSynthesizedNode(node) || p.isTried(node)) return raise(Blocking)
      switch (node.kind) {
        case K.ThisKeyword: case K.SuperKeyword: case K.ThrowStatement: case K.TryStatement: case K.YieldExpression: case K.AwaitExpression:
          return raise(Blocking)
        case K.Identifier: if ((node as ts.Identifier).text === "arguments") return raise(Blocking); break
        case K.VariableDeclarationList: if (node.flags & t.NodeFlags.Using) return raise(Blocking); break
        case K.ForOfStatement: if ((node as ts.ForOfStatement).awaitModifier) return raise(Blocking); raise(Unknown); break
        case K.TaggedTemplateExpression: raise(Unknown); break
        case K.CallExpression: {
          let target: ts.Expression = (node as ts.CallExpression).expression
          while (t.isParenthesizedExpression(target)) target = target.expression
          // An IIFE's body executes in this call.
          if (t.isArrowFunction(target) || t.isFunctionExpression(target)) { if (visit(target.body)) return true }
          else if (raise(this.callObstacle(node as ts.CallExpression, callee))) return true
        }
      }
      if (t.isClassLike(node)) return node.members.some(m => !!m.name && t.isComputedPropertyName(m.name) && visit(m.name))
      if (t.isFunctionLike(node)) { const name = (node as ts.FunctionLikeDeclaration).name; return !!name && t.isComputedPropertyName(name) && visit(name) }
      return !!t.forEachChild(node, n => visit(n) || undefined)
    }
    if (fn.body) t.forEachChild(fn.body, n => visit(n) || undefined)
    return worst
  }
}

/** Whether every edit in fn's body, other than its own Effect body's, is a call that runs or syntax. */
function plainEdits(p: Projector, fn: ts.FunctionDeclaration, edits: readonly Edit[]): boolean {
  const body = fn.body!
  const lo = p.tokenStart(body) + 1, hi = body.end - 1
  for (const e of edits) {
    if (e.pos < lo || e.pos > hi) continue
    if (e.kind === "effectBody" && (e.pos === lo && e.part === "open" || e.pos === hi && e.part === "close")) continue
    // S5-1: a returned program must run even without a call in the body.
    if (e.kind === "run" && e.arg === "return") return false
    if (e.kind !== "run" && e.kind !== "syntax") return false
  }
  return true
}

/** The purity of each top-level function the plan lowers as an Effect function, the file's only one of its name. */
export function purity(p: Projector, edits: readonly Edit[], purityOf: Purity): FunctionPurity[] {
  const t = p.t
  const declarations = purityDeclarations(p)
  const opens = new Set(edits.filter(e => e.kind === "effectBody" && e.part === "open").map(e => e.pos))
  const closes = new Set(edits.filter(e => e.kind === "contract" && e.part === "close").map(e => e.pos))
  const functions: ts.FunctionDeclaration[] = [], index = new Map<string, number>()
  for (const statement of p.file.statements) {
    if (!isProjectedFunction(p, statement) || !statement.name || t.getModifiers(statement)?.some(m => m.kind === t.SyntaxKind.DeclareKeyword)) continue
    const name = statement.name.text, body = statement.body!
    if (declarations.get(name) !== 1 || !opens.has(p.tokenStart(body) + 1) && !closes.has(body.end)) continue
    index.set(name, functions.length)
    functions.push(statement)
  }
  const plain = functions.map(() => true), pure = functions.map(() => true)
  const callee = (name: string): Obstacle | undefined => {
    const i = index.get(name)
    if (i === undefined) return undefined
    return pure[i] ? None : plain[i] ? Unknown : Blocking
  }
  for (let changed = true; changed;) {
    changed = false
    functions.forEach((fn, i) => {
      if (plain[i] && purityOf.bodyObstacle(fn, callee) === Blocking) { plain[i] = pure[i] = false; changed = true }
    })
  }
  for (let changed = true; changed;) {
    changed = false
    functions.forEach((fn, i) => {
      if (pure[i] && (purityOf.bodyObstacle(fn, callee) !== None || !plainEdits(p, fn, edits))) { pure[i] = false; changed = true }
    })
  }
  return functions.map((fn, i) => ({ name: fn.name!.text, pure: pure[i] }))
}

const PURE_OBJECTS = new Set(["Math", "Number", "JSON"])
const PURE_FUNCTIONS = new Set("String Number Boolean parseInt parseFloat isNaN isFinite".split(" "))
const PURE_MEMBERS: Readonly<Record<string, ReadonlySet<string>>> = {
  Object: new Set(["keys", "values", "entries"]), Array: new Set(["isArray"]), String: new Set(["fromCharCode", "fromCodePoint"]),
}

/** Whether call calls a pure global (Math.max, Number, JSON.stringify) that no declaration of the file shadows. */
export function isPureGlobal(p: Projector, call: ts.CallExpression): boolean {
  const t = p.t
  if (call.questionDotToken) return false
  const target = call.expression
  if (t.isIdentifier(target)) return PURE_FUNCTIONS.has(target.text) && !p.names.declared.has(target.text)
  if (!t.isPropertyAccessExpression(target) || !t.isIdentifier(target.expression) || target.questionDotToken || p.names.declared.has(target.expression.text)) return false
  return PURE_OBJECTS.has(target.expression.text) || !!PURE_MEMBERS[target.expression.text]?.has(target.name.text)
}
