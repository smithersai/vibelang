// The executable rendering's lowering pass (render_exec.go execLowering): rewrites a projector's plan for the code
// that runs. It pairs the plan's spanned edits, makes the file-level decisions (which top-level functions split
// into a direct or fast entry and their Effect wrapper, which calls call those entries, which bodies get a private
// Scope) and records them as syntax edits, so the rendering (render.ts) stays one function of one edit.
import type { ts } from "vibelang-lang-mapper"
import { helperRef, type Edit, type EditKind } from "../plan.ts"
import type { Projector } from "../projector.ts"
import { isProjectedFunction } from "../functions.ts"
import { holdsScope, holdsScopeFrom } from "../regions.ts"
import { execText } from "./render.ts"
import { lowerLoops } from "./loops.ts"
import { isPureGlobal, Purity, purity, purityDeclarations } from "./purity.ts"

/** The edits of one paired kind, by index in the plan: open, middle (-1 when none), and close. */
export interface Span {
  open: number
  middle: number
  close: number
}

/** A top-level function declaration that the executable rendering splits. */
interface ExecFunction {
  node: ts.FunctionDeclaration
  name: string
  /** The body is provably pure from syntax: f compiles to f$direct and a wrapper (D10), else f$body, f and f$fast. */
  pure: boolean
  cyclic: boolean
  /** f$direct or f$fast, the name a same-file call uses; body is the generator's name, f$body. */
  direct: string
  body: string
  effectBody?: Span
  contract?: Span
}

const PAIRED = new Set<EditKind>(["run", "effectBody", "contract", "program", "fail", "dual", "scoped", "producer", "each"])
const syntaxEdit = (pos: number, end: number, text: string): Edit =>
  ({ pos, end, kind: "syntax", part: "whole", text, arg: "", pair: 0, fields: [], atom: false, moved: false, from: 0, to: 0 })
const RUNNERS = new Set("runMain runPromise runFork runSync runCallback".split(" "))

export class ExecLowering {
  readonly p: Projector
  readonly t: typeof ts
  readonly edits: Edit[]
  readonly spans = new Map<EditKind, Span[]>()
  /** The file's call expressions by `token start:end`. */
  readonly calls = new Map<string, ts.CallExpression>()
  readonly functions = new Map<string, ExecFunction>()
  /** The open edit of each Effect body or program with a block fork of its own (scopeBodies). */
  readonly scoped = new Set<number>()
  readonly args: string
  readonly purity: Purity

  constructor(p: Projector) {
    this.p = p
    this.t = p.t
    this.purity = new Purity(p)
    this.edits = p.plan.edits.map(e => ({ ...e }))
    this.pair()
    this.collect(p.file)
    this.args = this.freshWord("$args")
    this.hatches()
    this.scopeBodies()
    this.splitFunctions()
    this.lowerCalls()
    this.lowerImports()
    this.entry()
    lowerLoops(this)
  }

  spansOf(kind: EditKind): Span[] { return this.spans.get(kind) ?? [] }

  /** name, or name_1, name_2, ..., spelled by no word of the file (regions.go freshWord). */
  freshWord(name: string): string {
    if (!this.p.names.words.has(name)) return name
    for (let i = 1; ; i++) if (!this.p.names.words.has(`${name}_${i}`)) return `${name}_${i}`
  }

  /** In record order a close belongs to the latest open of its kind still unclosed. */
  private pair(): void {
    const stacks = new Map<EditKind, Span[]>()
    this.edits.forEach((e, i) => {
      if (!PAIRED.has(e.kind)) return
      const stack = stacks.get(e.kind) ?? []
      stacks.set(e.kind, stack)
      if (e.part === "open") stack.push({ open: i, middle: -1, close: -1 })
      else if (e.part === "middle") { if (stack.length) stack[stack.length - 1].middle = i }
      else if (e.part === "close" && stack.length) {
        const s = stack.pop()!
        s.close = i
        this.spans.set(e.kind, [...this.spansOf(e.kind), s])
      }
    })
  }

  private collect(node: ts.Node): void {
    this.t.forEachChild(node, child => {
      if (this.t.isCallExpression(child)) this.calls.set(`${this.p.tokenStart(child)}:${child.end}`, child)
      this.collect(child)
    })
  }

  /** Replaces edit i with syntax text, keeping its position. */
  set(i: number, text: string): void { const e = this.edits[i]; this.edits[i] = syntaxEdit(e.pos, e.end, text) }
  /** Adds syntax text before the original character at pos, after the edits the walk recorded there. */
  insert(pos: number, text: string): void { this.edits.push(syntaxEdit(pos, pos, text)) }
  replace(pos: number, end: number, text: string): void { this.edits.push(syntaxEdit(pos, end, text)) }

  /** An explicit async hatch function runs through Effect's promise boundary, which supplies the AbortSignal. */
  private hatches(): void {
    for (const e of this.edits) {
      if (e.kind !== "hatch" || e.arg) continue
      const fn = this.freshWord("$evaluate"), inputs = this.freshWord("$inputs")
      e.arg = "((" + fn + ", ..." + inputs + ") => " + helperRef("$promise") + "(" + fn + ".bind(undefined, ..." + inputs + ")))"
    }
  }

  /**
   * Gives only a block's own forks its private Scope (D14, D19). Nested scope regions already belong to the plan;
   * wrapping their enclosing function would capture ordinary scoped acquisitions and end their lifetimes early.
   */
  private scopeBodies(): void {
    const { t, p } = this
    const scope = helperRef("$scope")
    const regionOpen = helperRef("$region") + "((" + scope + ") => "
    const blocks = new Map<number, ts.Node>()
    const visit = (n: ts.Node): void => {
      // A do block's function and a match expression's run in the region around them, which owns their forks (D408).
      const body = (n as ts.FunctionLikeDeclaration).body
      if (t.isFunctionLike(n) && body && t.isBlock(body) && !p.isRegionTransparent(n)) {
        for (const at of [p.tokenStart(n), p.tokenStart(body), p.tokenStart(body) + 1, body.end]) blocks.set(at, body)
      }
      // An arrow's expression body owns its forks too (D353).
      if (t.isArrowFunction(n) && !t.isBlock(n.body) && !p.isRegionTransparent(n)) {
        for (const at of [p.tokenStart(n), p.tokenStart(n.body)]) if (!blocks.has(at)) blocks.set(at, n.body)
      }
      t.forEachChild(n, visit)
    }
    visit(p.file)
    const bodies = [...this.spansOf("effectBody"), ...this.spansOf("program"), ...this.spansOf("producer"), ...this.spansOf("contract")]
    for (const b of bodies) {
      const contract = this.edits[b.open].kind === "contract"
      const body = blocks.get(this.edits[contract ? b.close : b.open].pos)
      if (!body || (t.isBlock(body) ? !holdsScope(p, body.statements) : !holdsScopeFrom(p, body, body))) continue
      const opening = b.middle >= 0 ? b.middle : b.open
      const open = execText(this.edits[opening]) ?? ""
      let close = execText(this.edits[b.close]) ?? ""
      let gen = open.indexOf(helperRef("$gen"))
      if (gen < 0) gen = open.indexOf(helperRef("$producerGen"))
      if (gen < 0) continue
      this.scoped.add(b.open)
      this.set(opening, open.slice(0, gen) + regionOpen + open.slice(gen))
      close = contract ? (close.endsWith("}") ? close.slice(0, -1) : close) + ")}" : close + ")"
      this.set(b.close, close)
    }
    this.edits.forEach((e, i) => {
      if (e.kind !== "region" && e.kind !== "scopeRegion") return
      let text = e.text.split(helperRef("$scopedBody") + "(").join(regionOpen)
      if (e.kind === "scopeRegion" && e.part === "open") text = "{ " + text
      this.edits[i].text = text
      if (e.kind === "scopeRegion" && e.part === "close") {
        for (let j = i + 1; j < this.edits.length; j++) {
          if (this.edits[j].pos === e.pos && this.edits[j].kind === "dispatch") { this.edits[j].text += "; }"; break }
        }
      }
    })
  }

  /**
   * Decides how each top-level Effect function compiles: a candidate has a body, is projected as an Effect function,
   * and is the file's only declaration of its name; the purity result decides which get a direct entry (D10, D56).
   */
  private splitFunctions(): void {
    const { t, p } = this
    const bodies = new Map<number, Span>(), contracts = new Map<number, Span>()
    for (const s of this.spansOf("effectBody")) bodies.set(this.edits[s.open].pos, s)
    for (const s of this.spansOf("contract")) contracts.set(this.edits[s.close].pos, s)
    const declarations = purityDeclarations(p)
    const order: ExecFunction[] = []
    for (const statement of p.file.statements) {
      if (!isProjectedFunction(p, statement) || !statement.name) continue
      const name = statement.name.text
      if (declarations.get(name) !== 1 || t.getModifiers(statement)?.some(m => m.kind === t.SyntaxKind.DeclareKeyword)) continue
      const body = statement.body!
      const f: ExecFunction = { node: statement, name, pure: false, cyclic: false, direct: "", body: "" }
      const effectBody = bodies.get(p.tokenStart(body) + 1), contract = contracts.get(body.end)
      if (effectBody) f.effectBody = effectBody
      else if (contract) f.contract = contract
      else continue // a plain function (L2), or one the walk did not lower
      // Its body is scoped, so it runs only as an Effect (scopeBodies).
      if (f.effectBody && this.scoped.has(f.effectBody.open) || f.contract && this.scoped.has(f.contract.open)) continue
      this.functions.set(name, f)
      order.push(f)
    }
    const pure = new Map(purity(p, p.plan.edits, this.purity).map(f => [f.name, f.pure]))
    for (const f of order) f.pure = pure.get(f.name) ?? false
    this.markFastCycles()
    for (const f of order) this.splitFunction(f)
  }

  /** The same-file function a run edit's call calls by name, with the call. */
  private runCall(s: Span): ts.CallExpression | undefined {
    if (this.edits[s.open].arg === "return") return undefined
    return this.calls.get(`${this.edits[s.open].pos}:${this.edits[s.close].pos}`)
  }

  /** Counts only cycles of calls lowered to same-file fast entries; calls inside lambdas start on the fiber. */
  private markFastCycles(): void {
    const { t, p } = this
    const edges = new Map<ExecFunction, ExecFunction[]>()
    for (const s of this.spansOf("run")) {
      const call = this.runCall(s)
      if (!call || !t.isIdentifier(call.expression) || call.questionDotToken || p.isSynthesizedNode(call.expression)) continue
      const target = this.functions.get(call.expression.text)
      if (!target || target.pure) continue
      for (let owner: ts.Node | undefined = call.parent; owner; owner = owner.parent) {
        if (!t.isFunctionLike(owner)) continue
        const name = (owner as ts.FunctionLikeDeclaration).name
        if (name && t.isIdentifier(name)) {
          const from = this.functions.get(name.text)
          if (from && from.node === owner && !from.pure) edges.set(from, [...edges.get(from) ?? [], target])
        }
        break
      }
    }
    for (const start of this.functions.values()) {
      const seen = new Set<ExecFunction>()
      const reaches = (f: ExecFunction): boolean => (edges.get(f) ?? []).some(next => next === start || !seen.has(next) && (seen.add(next), reaches(next)))
      start.cyclic = reaches(start)
    }
  }

  /** Whether fn's own body refers to arguments, outside nested functions other than arrows. */
  private readsArguments(fn: ts.FunctionDeclaration): boolean {
    const t = this.t
    const visit = (node: ts.Node): boolean => {
      if (t.isIdentifier(node) && node.text === "arguments") return true
      if (t.isFunctionLike(node) && !t.isArrowFunction(node)) return false
      return !!t.forEachChild(node, visit)
    }
    return !!fn.body && !!t.forEachChild(fn.body, visit)
  }

  /** Forwards each argument once to the body, where defaults and destructuring bind; rest arguments spread. */
  private fastParameters(f: ExecFunction): string {
    const list: string[] = []
    f.node.parameters.forEach((parameter, i) => {
      const name = parameter.name
      if (this.t.isIdentifier(name) && name.text === "this") return
      const word = this.t.isIdentifier(name) ? name.text : this.freshWord("$arg" + i)
      list.push(parameter.dotDotDotToken ? "..." + word : word)
    })
    return list.join(", ")
  }

  /**
   * Rewrites f's declaration: a pure f to its wrapper and f$direct, any other to the wrapper, the generator f$body
   * and its fast entry f$fast. The wrapper is a function declaration, hoisted as the checking rendering's is; the
   * modifiers move to it, so f$direct and f$body are module locals and an export default stays the wrapper.
   */
  private splitFunction(f: ExecFunction): void {
    const { t, p } = this
    const node = f.node
    const start = p.tokenStart(node)
    let keyword = start
    const modifiers: string[] = []
    for (const modifier of t.getModifiers(node) ?? []) {
      modifiers.push(t.tokenToString(modifier.kind) ?? "")
      keyword = p.tokenStart({ pos: modifier.end, end: modifier.end + 1 } as ts.Node)
    }
    if (!p.text.startsWith("function", keyword)) return
    const head = [...modifiers, "function " + f.name].join(" ")
    const args = this.args
    let wrapper: string
    if (f.pure) {
      f.direct = this.freshWord(f.name + "$direct")
      wrapper = head + "(..." + args + ") { return " + helperRef("$plainSync") + "(" + f.direct + ", this, " + args + ") } " +
        f.name + "[" + helperRef("$direct") + "] = " + f.direct + ";\n"
      this.insert(node.name!.end, f.direct.slice(f.name.length))
    } else {
      f.direct = this.freshWord(f.name + "$fast")
      f.body = this.freshWord(f.name + "$body")
      const effect = this.freshWord(f.name + "$effect")
      wrapper = head + "(..." + args + ") { return (" + effect + " ??= " + helperRef("$fnUntraced") + "(" + f.body + ")).apply(this, " + args + ") } var " + effect + "; "
      // A body that reads arguments needs every argument, which only the counted entry forwards.
      if (f.cyclic || this.readsArguments(node)) wrapper += "const " + f.direct + " = " + helperRef("$fast") + "(" + f.body + ");\n"
      else {
        const parameters = this.fastParameters(f)
        const it = this.freshWord("it"), step = this.freshWord("s")
        wrapper += "function " + f.direct + "(" + parameters + ") { const " + it + " = " + f.body + "(" + parameters + "), " + step + " = " + it + ".next(); return " + step +
          ".done ? " + helperRef("$done") + "(" + step + ".value) : " + helperRef("$settle") + "(" + it + ", " + step + ") }\n"
      }
      this.insert(keyword + "function".length, "*")
      this.insert(node.name!.end, f.body.slice(f.name.length))
    }
    this.replace(start, keyword, wrapper)
    // The body is the split function's own, not a generator's.
    if (f.effectBody) { this.set(f.effectBody.open, ""); this.set(f.effectBody.close, "") }
    if (f.contract) { this.set(f.contract.open, ": $Contract<"); this.set(f.contract.middle, "> "); this.set(f.contract.close, "") }
  }

  /**
   * Rewrites the calls that run by their callee: a pure global is called as it is, a same-file pure f as f$direct(x),
   * another same-file f through its fast entry, and an imported f through its $direct property, looked up again
   * after the call because the arguments may pause and run other calls in between.
   */
  private lowerCalls(): void {
    const { t, p } = this
    for (const s of this.spansOf("run")) {
      const call = this.runCall(s)
      if (!call) continue
      if (isPureGlobal(p, call) && this.purity.builtinFailure(call) === "") { this.set(s.open, ""); this.set(s.close, ""); continue }
      const callee = call.expression
      // An intrinsic, such as the keyword fork's callee, is the prelude's export, never a function of the file (H5).
      if (!t.isIdentifier(callee) || call.questionDotToken || p.isSynthesizedNode(callee) || p.isPreludeForkCall(call)) continue
      const name = callee.text
      const f = this.functions.get(name)
      if (f) {
        if (f.pure) { this.set(s.open, ""); this.set(s.close, "") }
        // A fast entry gives the value when the body finished at once.
        else { this.edits[s.open].arg = ""; this.edits[s.close].arg = "" }
        this.insert(callee.end, f.direct.slice(name.length))
        continue
      }
      const from = p.names.importedFrom.get(name)
      if (from?.startsWith(".") && p.names.declarations.get(name) === 1) {
        const tmp = helperRef("$t"), direct = helperRef("$direct")
        // Without a direct entry the call's value runs: always under a written try, and when it is an Effect otherwise.
        const run = this.edits[s.open].arg === "try" ? "(yield* " + tmp + ")" : "(" + helperRef("$isRun") + "(" + tmp + ") ? (yield* " + tmp + ") : " + tmp + ")"
        this.set(s.open, "((" + tmp + " = (")
        this.insert(callee.end, "[" + direct + "] ?? " + name + ")")
        this.set(s.close, "), " + name + "[" + direct + "] ? " + tmp + " : " + run + ")")
      }
    }
  }

  /** A relative import or export of a .vibe or .ts module names the JavaScript it compiles to, ./users.js. */
  private lowerImports(): void {
    const { t, p } = this
    for (const statement of p.file.statements) {
      const specifier = t.isImportDeclaration(statement) || t.isExportDeclaration(statement) ? statement.moduleSpecifier : undefined
      if (!specifier || !t.isStringLiteral(specifier)) continue
      const module = specifier.text
      const extension = /\.vibex$/.test(module) ? ".vibex" : module.endsWith(".ts") ? ".ts" : ".vibe"
      if (!module.startsWith(".") || !module.endsWith(extension)) continue
      const start = p.tokenStart(specifier), quote = p.text[start]
      this.replace(start, specifier.end, quote + module.slice(0, -extension.length) + ".js" + quote)
    }
  }

  /**
   * Appends the entry statement of a module that exports a function named main with no parameters and calls no
   * runner at its top level (D135). A main with no effect modifier is plain and runs through Effect.sync.
   */
  private entry(): void {
    const { t, p } = this
    let main: ts.FunctionDeclaration | undefined
    for (const statement of p.file.statements) {
      if (t.isFunctionDeclaration(statement) && statement.name?.text === "main" && statement.body && !statement.parameters.length) {
        const modifiers = t.getModifiers(statement) ?? []
        if (modifiers.some(m => m.kind === t.SyntaxKind.ExportKeyword) && !modifiers.some(m => m.kind === t.SyntaxKind.DefaultKeyword)) main = statement
      } else if (t.isExpressionStatement(statement) && callsRunner(t, statement.expression)) return
    }
    if (!main || !isProjectedFunction(p, main)) return
    // Only a main written effect returns a program; a plain main is called.
    const program = p.isWrittenEffect(main) ? "main()" : helperRef("$sync") + "(main)"
    this.insert(p.text.length, "\n" + helperRef("$entry") + "(import.meta.main, import.meta.url, main, () => " + helperRef("$runMain") + "(" + program + "));\n")
  }
}

/** Whether expression calls a runner, such as NodeRuntime.runMain(…) or runPromise(…). */
function callsRunner(t: typeof ts, expression: ts.Expression): boolean {
  while (t.isParenthesizedExpression(expression)) expression = expression.expression
  if (!t.isCallExpression(expression)) return false
  const callee = expression.expression
  return t.isIdentifier(callee) ? RUNNERS.has(callee.text) : t.isPropertyAccessExpression(callee) && RUNNERS.has(callee.name.text)
}
