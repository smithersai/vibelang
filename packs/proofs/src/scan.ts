// Finds VIP-43 proof syntax in a stage input (vibelang parser/vibelang_proofs.go): theorems, spec functions,
// proof blocks and the proof statements in them. The words are found on the scanner's tokens, then the input is
// parsed by TypeScript with each `theorem` written `function` and each `spec` and `proof` blanked, so every form
// is a function declaration or a block; offsets map back by the one character each `theorem` grew.
import type { LowerContext, Token, ts } from "vibelang-lang-mapper"
import { skipTrivia } from "./exports.ts"

export type Kind = "theorem" | "spec" | "proof"

/** A recognized word: `at` is the word, `anchor` the token the parse finds the form by (function keyword or `{`). */
export interface Word { readonly kind: Kind; readonly at: number; readonly end: number; readonly anchor: number; readonly blanks: readonly [number, number][] }

/** One theorem, spec function or proof block, with the node the synthetic parse gave it. */
export interface Form { readonly kind: Kind; readonly word: Word; readonly start: number; readonly end: number; readonly node: ts.Node; readonly outer: boolean }

export interface ProofCall { readonly start: number; readonly end: number; readonly name: string; readonly ensures?: string }

export interface Scan {
  readonly forms: readonly Form[]
  readonly calls: readonly ProofCall[]
  readonly file: ts.SourceFile
  /** Source offset of a synthetic offset. */
  readonly at: (pos: number) => number
  /** Start of a node's first token, as a source offset. */
  readonly start: (node: ts.Node) => number
}

const MODIFIERS = new Set(["export", "default", "declare", "async"])
export const PROOF_NAMES = new Set(["assume", "assert", "ensures", "invariant", "decreases"])

/** The proof words of tokens: theorem Name ( or <, spec [async|effect] function, proof { at a statement. */
export function findWords(t: typeof ts, tokens: readonly Token[]): Word[] {
  const K = t.SyntaxKind
  const words: Word[] = []
  const sameLine = (i: number): Token | undefined => tokens[i] && !tokens[i].lineBreak ? tokens[i] : undefined
  const isName = (token: Token | undefined): boolean => !!token && (token.kind === K.Identifier ||
    token.kind > K.LastReservedWord && token.kind <= K.LastKeyword) && !["as", "satisfies", "is"].includes(token.text)
  const statement = (i: number, modifiers: boolean): boolean => {
    let j = i
    while (modifiers && j > 0 && !tokens[j].lineBreak && MODIFIERS.has(tokens[j - 1].text)) j--
    const prev = tokens[j - 1]
    return !prev || tokens[j].lineBreak || prev.kind === K.SemicolonToken || prev.kind === K.OpenBraceToken ||
      prev.kind === K.CloseBraceToken || prev.kind === K.CloseParenToken && prev.controlHeader ||
      prev.kind === K.ElseKeyword || prev.kind === K.DoKeyword
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.Identifier || tokens[i - 1]?.kind === K.DotToken || tokens[i - 1]?.kind === K.QuestionDotToken) continue
    if (token.text === "theorem" && statement(i, true) && isName(sameLine(i + 1)) &&
      (tokens[i + 2]?.kind === K.OpenParenToken || tokens[i + 2]?.kind === K.LessThanToken)) {
      words.push({ kind: "theorem", at: token.start, end: token.end, anchor: token.start, blanks: [] })
    } else if (token.text === "spec" && statement(i, true)) {
      let j = i + 1
      const blanks: [number, number][] = [[token.start, token.end]]
      const next = sameLine(j)
      if (next && (next.kind === K.AsyncKeyword || next.text === "effect")) {
        if (next.text === "effect") blanks.push([next.start, next.end])
        j++
      }
      const fn = sameLine(j)
      if (fn?.kind === K.FunctionKeyword) words.push({ kind: "spec", at: token.start, end: token.end, anchor: fn.start, blanks })
    } else if (token.text === "proof" && statement(i, false) && sameLine(i + 1)?.kind === K.OpenBraceToken) {
      words.push({ kind: "proof", at: token.start, end: token.end, anchor: tokens[i + 1].start, blanks: [[token.start, token.end]] })
    }
  }
  return words
}

const blank = (text: string): string => text.replace(/[^\r\n]/g, " ")

/** Parses source with every proof word made TypeScript, and collects the forms and proof statements. */
export function scan(ctx: LowerContext, words: readonly Word[]): Scan {
  const t = ctx.ts, source = ctx.source
  let synthetic = "", cursor = 0
  const grown: number[] = [], ends: number[] = []
  for (const word of words) {
    if (word.kind === "theorem") {
      synthetic += source.slice(cursor, word.at) + "function"
      grown.push(synthetic.length)
      ends.push(word.end)
      cursor = word.end
      continue
    }
    for (const [from, to] of word.blanks) { synthetic += source.slice(cursor, from) + blank(source.slice(from, to)); cursor = to }
  }
  synthetic += source.slice(cursor)
  const count = (list: readonly number[], pos: number): number => {
    let lo = 0, hi = list.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] <= pos) lo = mid + 1; else hi = mid }
    return lo
  }
  const at = (pos: number): number => pos - count(grown, pos)
  const toSynthetic = (pos: number): number => pos + count(ends, pos)
  const jsx = ctx.file.virtualExtension === ".tsx"
  const file = t.createSourceFile(`proofs${ctx.file.virtualExtension}`, synthetic, t.ScriptTarget.Latest, true, jsx ? t.ScriptKind.TSX : t.ScriptKind.TS)
  const start = (node: ts.Node): number => at(node.getStart(file))
  const byAnchor = new Map(words.map(w => [toSynthetic(w.anchor), w]))
  const forms: Form[] = [], calls: ProofCall[] = []
  const anchorOf = (node: ts.Node): number => {
    if (t.isBlock(node)) return node.getStart(file)
    const modifiers = t.canHaveModifiers(node) ? t.getModifiers(node) : undefined
    return skipTrivia(synthetic, modifiers?.length ? modifiers[modifiers.length - 1].end : node.getStart(file))
  }
  const visit = (node: ts.Node, outer: boolean): void => {
    const word = (t.isFunctionDeclaration(node) || t.isBlock(node)) ? byAnchor.get(anchorOf(node)) : undefined
    if (word && (word.kind === "proof") === t.isBlock(node)) {
      const begin = word.kind === "theorem" ? start(node) : Math.min(start(node), word.at)
      forms.push({ kind: word.kind, word, start: begin, end: at(node.end), node, outer })
      const body = t.isBlock(node) ? node : word.kind === "theorem" ? (node as ts.FunctionDeclaration).body : undefined
      if (body) markProofStatements(t, body.statements, byAnchor, anchorOf, call => calls.push(proofCall(t, call, source, at, file)))
      t.forEachChild(node, child => visit(child, false))
      return
    }
    t.forEachChild(node, child => visit(child, outer))
  }
  t.forEachChild(file, child => visit(child, true))
  return { forms, calls, file, at, start }
}

/** Flags the proof statements among statements, in the if statements and plain blocks they hold (markProofStatements). */
function markProofStatements(t: typeof ts, statements: readonly ts.Statement[], proofBlocks: ReadonlyMap<number, Word>,
  anchorOf: (node: ts.Node) => number, mark: (call: ts.CallExpression) => void): void {
  for (const statement of statements) {
    if (t.isExpressionStatement(statement)) {
      const call = statement.expression
      if (t.isCallExpression(call) && !call.typeArguments && !call.questionDotToken && !(call.flags & t.NodeFlags.OptionalChain) &&
        t.isIdentifier(call.expression) && PROOF_NAMES.has(call.expression.text)) mark(call)
    } else if (t.isIfStatement(statement)) {
      markProofStatements(t, [statement.thenStatement], proofBlocks, anchorOf, mark)
      if (statement.elseStatement) markProofStatements(t, [statement.elseStatement], proofBlocks, anchorOf, mark)
    } else if (t.isBlock(statement) && proofBlocks.get(anchorOf(statement))?.kind !== "proof") {
      markProofStatements(t, statement.statements, proofBlocks, anchorOf, mark)
    }
  }
}

function proofCall(t: typeof ts, call: ts.CallExpression, source: string, at: (pos: number) => number, file: ts.SourceFile): ProofCall {
  const callee = call.expression as ts.Identifier
  const start = at(callee.getStart(file)), end = at(callee.end)
  return { start, end, name: callee.text, ...callee.text === "ensures" ? { ensures: ensuresType(t, call, source, at, file) } : {} }
}

/** `$ensures<R>`'s R: the enclosing function's written return type when plain TypeScript (proofEnsuresReturnType). */
function ensuresType(t: typeof ts, call: ts.Node, source: string, at: (pos: number) => number, file: ts.SourceFile): string {
  let fn: ts.Node | undefined = call.parent
  while (fn && !t.isFunctionLike(fn)) fn = fn.parent
  const type = fn && (fn as ts.SignatureDeclaration).type
  if (!type) return "any"
  if (t.isTypePredicateNode(type)) return type.assertsModifier ? "void" : "boolean"
  const text = source.slice(at(type.getStart(file)), at(type.end)).trim()
  return !text || /!/.test(text.replace(/!==?/g, "")) ? "any" : text
}
