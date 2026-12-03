// The projector's state and walk (vibelangmapper project.go): one Projector per lower call. The walk visits the
// parsed file in source order and records plan edits; forms live in their own modules and are dispatched here.
import type { ts } from "vibelang-lang-mapper"
import { Names } from "./names.ts"
import { Plan, type Keyword } from "./plan.ts"
import { nodeKey, ownStart, skipTrivia, type Reading } from "./source.ts"
import { isBangPlaceholder, type BangType } from "./bang.ts"

/** A diagnostic in stage coordinates, before the engine adds the EK prefix. */
export interface Diagnostic {
  start: number
  length: number
  code: number
  message: string
  /** Where the fork parser reports a parser diagnostic (do expressions, throw lookahead): their order. */
  emit?: number
}

/** A break or continue target: a loop, a switch, or a labeled statement. */
export interface Target {
  label: string
  loop: boolean
}

/** The generator an Effect body's code is in (regions.go frame). */
export interface Frame {
  region?: Region
  targets: Target[]
  /** The generator's body is one expression, a lambda's. */
  expression: boolean
}

/** A block of an Effect function that runs as an Effect of its own (regions.go); the regions module fills it. */
export interface Region {
  readonly kind: "region"
}

/** What the walk knows about the code around a node (project.go env). */
export interface Env {
  rawTry?: ts.Node
  trailingBlock?: boolean
  effect?: boolean
  frame?: Frame
  producer?: boolean
  voidFail?: boolean
}

export const newEffectEnv = (): Env => ({ effect: true, frame: { targets: [], expression: false } })
export const expressionEnv = (): Env => ({ effect: true, frame: { targets: [], expression: true } })

export const CodeUnprojectedForm = 9001
export const CodeFormChoice = 9005
export const CodeTryPlacement = 9007
export const UnprojectedMessage = "The TypeScript 7 mapper does not lower this VibeLang form yet; TypeScript sees its source text unchanged."

/** One form's lowering, dispatched by the walk before its generic cases. Returns true when it handled node. */
export type FormHook = (p: Projector, node: ts.Node, e: Env) => boolean

export class Projector {
  readonly t: typeof ts
  readonly K: typeof ts.SyntaxKind
  readonly file: ts.SourceFile
  /** The keyword-blanked text the plan renders (the mapper's p.text). */
  readonly text: string
  /** The text the parser read: text with the parse-only stand-ins (placeholders, `~`, `class`). */
  readonly parseText: string
  readonly reading: Reading
  readonly keywords: Keyword[]
  readonly names: Names
  readonly plan = new Plan()
  readonly diagnostics: Diagnostic[] = []
  readonly statementStarts = new Set<number>()
  readonly reported = new Set<ts.Node>()
  readonly functions = new Set<string>()
  statement: ts.Node | undefined
  /** The calls the parse wrote for do expressions, by the do keyword's position (parse.ts). */
  doCalls: ReadonlyMap<number, ts.CallExpression> = new Map()
  /** The completion statements of do expressions, which return their value (dos.ts). */
  readonly completions_ = new Set<ts.Node>()
  /** Continue statements targeting an enclosing for concurrent loop (lowered as returns in the callback). */
  readonly concurrentContinues = new Set<ts.ContinueStatement>()
  /** The parser's do diagnostics, reported after the walk's (do_control.go). */
  readonly doDiagnostics: Diagnostic[] = []
  /** Diagnostics reported after the do diagnostics (catch expressions in hatches). */
  readonly lateDiagnostics: Diagnostic[] = []
  /** isSource memo (synth.ts). */
  readonly sources = new Map<ts.Node, boolean>()
  /** Ranges parsed on their own frames, whose positions read against the base text. */
  readonly frames: [number, number][] = []
  /** Nodes parsed inside an Effect type's own frame (bang.ts), whose positions read against the base text. */
  private readonly bangParts = new WeakSet<ts.Node>()
  /** fork.in scopes, parsed on their own, by the fork keyword's position. */
  readonly forkScopes = new Map<number, ts.Expression>()
  /** for concurrent limits, parsed on their own, by the for keyword's position. */
  readonly limits = new Map<number, ts.Expression>()
  /** Completion records named so far (regions.ts freshCompletion). */
  completions = 0
  /** The loop body scopeLoopStatement is lowering inside its region. */
  loopRegion: ts.Node | undefined
  /** Whether fn is an arrow the parser writes whose code is the region's (a do block's function). */
  isRegionTransparent: (fn: ts.Node) => boolean = () => false
  /** Whether node calls the prelude's fork (fibers.ts). */
  isPreludeForkCall: (node: ts.Node) => boolean = () => false
  /** A spanned form (its own lowering renders it: try, fiber forms, catch, for concurrent). */
  isSpannedForm: (node: ts.Node) => boolean = () => false
  /** The interruption word of a block, or "". */
  maskWordOf: (node: ts.Node) => string = () => ""
  /** A written block or loop body that owns a fork, run in a scope of its own (synth.go isScopeRegion). */
  isScopeRegion: (node: ts.Node, e: Env) => boolean = () => false
  /** A node the fork parser synthesizes (NodeFlagsReparsed): one of the pass's stand-ins. */
  isSynthesizedNode: (node: ts.Node) => boolean = () => false
  /** Whether a return is the one the parser writes for a do expression's completion value. */
  /** Forms dispatched before the generic walk (registered by lower.ts). */
  readonly forms: FormHook[] = []
  /** Forms dispatched in Effect bodies only, before the generic Effect cases. */
  readonly effectForms: FormHook[] = []
  private readonly effectFunctionNodes = new Set<ts.Node>()
  /** Registers the forms of a node parsed on its own (a for concurrent limit) as the file's are. */
  readonly markParsed: (node: ts.Node) => void
  private readonly triedNodes = new Set<ts.Node>()
  private readonly tryValueNodes = new Map<ts.Node, string>()
  private readonly effectBlockNodes = new Set<ts.Node>()

  /** `A!E!R` types by start (bang.ts); their placeholders' children in the walk are the parts. */
  readonly bangTypes: ReadonlyMap<number, BangType>
  /** D282's plain-contract check (plain_contract_effects.go), when a module provides it. */
  checkPlainContract?: (fn: ts.SignatureDeclaration) => void

  constructor(t: typeof ts, file: ts.SourceFile, reading: Reading, bangTypes: ReadonlyMap<number, BangType>, parseText = file.text) {
    this.bangTypes = bangTypes
    this.t = t
    this.K = t.SyntaxKind
    this.file = file
    this.text = reading.base
    this.parseText = parseText
    this.reading = reading
    this.keywords = reading.keywords
    const K = t.SyntaxKind
    const visit = (node: ts.Node): void => {
      if (t.isFunctionDeclaration(node) || t.isFunctionExpression(node) || t.isArrowFunction(node) || t.isMethodDeclaration(node)) {
        if (reading.effectFunctions.has(ownStart(t, node, this.parseText))) this.effectFunctionNodes.add(node)
        if (t.isArrowFunction(node) && t.isBlock(node.body) && node.parameters.length === 0 &&
          reading.effectBlocks.has(`${skipTrivia(this.parseText, node.body.pos)}:${node.body.end}`)) {
          this.effectFunctionNodes.add(node)
          this.effectBlockNodes.add(node)
        }
      }
      const start = this.tokenStart(node)
      if (reading.tried.has(nodeKey(node, start))) this.triedNodes.add(node)
      if (t.isPrefixUnaryExpression(node) && node.operator === K.TildeToken) {
        const value = reading.tryValues.get(start)
        if (value && value.at === start) this.tryValueNodes.set(node, value.helper)
      }
      t.forEachChild(node, visit)
    }
    // Link each Effect type's parts under its placeholder, so walks up from them reach the file's scopes.
    const parts = new Map<ts.Node, ts.Node[]>()
    const markBangPart = (n: ts.Node): void => { this.bangParts.add(n); t.forEachChild(n, markBangPart) }
    const link = (node: ts.Node): void => {
      if (isBangPlaceholder(t, node)) {
        const bang = bangTypes.get(this.tokenStart(node))
        if (bang) {
          const children = [bang.result, ...bang.slots.flatMap(s => s.node ? [s.node] : [])]
          for (const child of children) {
            Object.defineProperty(child, "parent", { value: node, configurable: true, writable: true })
            markBangPart(child)
          }
          parts.set(node, children)
          children.forEach(link)
        }
      }
      t.forEachChild(node, link)
    }
    link(file)
    visit(file)
    this.markParsed = visit
    for (const children of parts.values()) children.forEach(visit)
    const inRetiredCatchType = (node: ts.Node): boolean => {
      for (let n: ts.Node | undefined = node; n?.parent; n = n.parent) {
        if (t.isVariableDeclaration(n.parent) && n.parent.type === n && n.parent.parent && t.isCatchClause(n.parent.parent)) return true
      }
      return false
    }
    this.names = new Names(t, file, this.text, node => inRetiredCatchType(node) || reading.provideExpressions.some(([at, brace]) => at <= node.pos && node.end <= brace), node => parts.get(node) ?? [])
    for (const mark of reading.retired.values()) for (const name of mark.names) this.names.useFree(name)
  }

  /** The position of node's first token (scanner.GetTokenPosOfNode). */
  tokenStart(node: ts.Node): number {
    if (node.pos === node.end && node.pos >= 0) return node.pos
    if (this.bangParts.has(node)) return skipTrivia(this.text, node.pos)
    for (const [start, end] of this.frames) if (start <= node.pos && node.pos < end) return skipTrivia(this.text, node.pos)
    return skipTrivia(this.parseText, node.pos)
  }

  /** The do expression call at node, if node is one. */
  doCallAt(node: ts.Node): boolean {
    return this.t.isCallExpression(node) && this.doCalls.get(this.tokenStart(node)) === node
  }

  /** The arrow of a do expression's call. */
  doArrow(node: ts.Node): boolean {
    const call = node.parent?.parent
    return this.t.isArrowFunction(node) && !!call && this.doCallAt(call)
  }

  /** A function written effect, or the arrow of an effect block (NodeFlagsVibeLangEffect). */
  isWrittenEffect(node: ts.Node): boolean { return this.effectFunctionNodes.has(node) }
  /** An effect block's arrow, `effect { … }`. */
  isEffectBlock(node: ts.Node): boolean { return this.effectBlockNodes.has(node) }
  /** A node a written try runs where it stands (NodeFlagsVibeLangTry). */
  isTried(node: ts.Node): boolean { return this.triedNodes.has(node) }
  /** The helper of `try operand` the parser writes as a call ($try, $tryAll, ...), for its `~` stand-in. */
  tryValueHelper(node: ts.Node): string | undefined { return this.tryValueNodes.get(node) }

  report(at: ts.Node, code: number, message: string): void {
    const start = this.tokenStart(at)
    this.diagnostics.push({ start, length: Math.max(0, at.end - start), code, message })
  }

  formChoice(at: ts.Node, message: string): void { this.report(at, CodeFormChoice, message) }

  /** EK9001 at node, at most once per top-level statement. */
  unprojected(node: ts.Node): void {
    const K = this.K
    if (node.kind === K.ReadonlyKeyword || node.kind === K.AbstractKeyword || (this.statement && this.reported.has(this.statement))) return
    if (this.statement) this.reported.add(this.statement)
    const start = skipTrivia(this.parseText, node.pos)
    this.diagnostics.push({ start, length: Math.max(node.end, start) - start, code: CodeUnprojectedForm, message: UnprojectedMessage })
  }

  /** EK9001 over [start, end), at most once per top-level statement. */
  unprojectedAt(start: number, end: number): void {
    if (this.statement && this.reported.has(this.statement)) return
    if (this.statement) this.reported.add(this.statement)
    this.diagnostics.push({ start, length: end - start, code: CodeUnprojectedForm, message: UnprojectedMessage })
  }

  visit(node: ts.Node, e: Env): void {
    const defining = this.computedNameEnvs.get(node)
    if (defining) e = defining
    if (this.t.isClassLike(node) || this.t.isObjectLiteralExpression(node)) this.rememberComputedNames(node, e)
    for (const form of this.forms) if (form(this, node, e)) return
    if (e.effect) {
      for (const form of this.effectForms) if (form(this, node, e)) return
      const t = this.t
      if (t.isExpressionStatement(node) && isStatementListItem(t, node)) this.statementStarts.add(this.tokenStart(node))
      if (t.isFunctionLike(node) || t.isClassLike(node)) e = { ...e, effect: false }
    }
    this.visitChildren(node, e)
  }

  /** Computed names run where their object or class is defined; member bodies keep their own environments. */
  readonly computedNameEnvs = new Map<ts.Node, Env>()
  rememberComputedNames(node: ts.Node, e: Env): void {
    this.t.forEachChild(node, member => {
      const name = (member as ts.Node & { name?: ts.Node }).name
      if (name && this.t.isComputedPropertyName(name) && !this.computedNameEnvs.has(name)) this.computedNameEnvs.set(name, e)
    })
  }

  visitChildren(node: ts.Node, e: Env): void {
    if (this.t.isObjectLiteralExpression(node)) this.rememberComputedNames(node, e)
    if (this.t.isBlock(node)) { this.visitList(node.statements, e); return }
    this.t.forEachChild(node, child => { this.visit(child, e) })
  }

  visitList(nodes: readonly ts.Node[] | undefined, e: Env): void {
    for (const node of nodes ?? []) this.visit(node, e)
  }

  /** Inserts a ; before a run that begins an expression statement of a statement list (ASI guard). */
  guardStatementStart(start: number): void {
    if (this.statementStarts.has(start)) {
      this.plan.insert(start, ";")
      this.statementStarts.delete(start)
    }
  }
}

/** A statement in a list, where a line that starts with ( continues the previous one. */
export function isStatementListItem(t: typeof ts, statement: ts.Node): boolean {
  const parent = statement.parent
  return !!parent && (t.isBlock(parent) || t.isSourceFile(parent) || t.isCaseClause(parent) || t.isDefaultClause(parent) || t.isModuleBlock(parent))
}
