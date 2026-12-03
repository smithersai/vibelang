// Token-level recognition of VIP-16/VIP-28 `data` declarations: a port of the Go fork's parseDataDeclaration
// (typescript/tsc/internal/parser/vibelang_data.go) over lang-mapper's shared scanner tokens. A payload's
// fields and the type parameters are TypeScript, parsed with the host's `typescript` module.
import type ts from "typescript"
import type { LowerContext, PackDiagnostic, Token } from "vibelang-lang-mapper"

export const CodeDefaultExport = 1603
export const CodeMissingBody = 1604
export const CodeMissingSeparator = 1605
export const CodeVariant = 1606

export interface Field {
  readonly start: number
  readonly end: number
  readonly kind: ts.SyntaxKind
  readonly name?: { start: number; end: number; text: string; tag: boolean }
  readonly typed: boolean
  readonly readonly: boolean
  /** A written `mutable` before the field: [start, end) to delete. */
  readonly mutable?: readonly [number, number]
}

export type Payload =
  | { readonly kind: "unit" }
  | { readonly kind: "paren"; readonly start: number; readonly end: number }
  | { readonly kind: "fields"; readonly fields: readonly Field[] }

export interface Variant { readonly name: Token; readonly payload: Payload }

export interface TypeParam { readonly start: number; readonly end: number; readonly name: string; readonly constraint?: [number, number]; readonly default?: [number, number] }

export interface Decl {
  readonly keyword: Token
  readonly name: Token
  readonly exported: boolean
  readonly declared: boolean
  readonly defaultExport?: Token
  /** After the name, or after the type parameters' `>`. */
  readonly head: number
  readonly typeParams?: readonly TypeParam[]
  readonly open: number
  readonly end: number
  readonly variants: readonly Variant[]
}

/** A field list or type parameter list parsed as TypeScript at its own offsets. */
function parseAt(t: typeof ts, prefix: string, text: string, start: number, end: number): [ts.SourceFile, number] {
  return [t.createSourceFile("data.ts", prefix + text.slice(start, end), t.ScriptTarget.Latest, true), start - prefix.length]
}

export function parseFields(ctx: LowerContext, tokens: readonly Token[], open: number): Field[] {
  const t = ctx.ts, K = t.SyntaxKind, close = tokens[open].match
  if (close < 0) return []
  // `mutable name` opts a field out of the implicit readonly: blank the word for TypeScript, keep its range.
  let text = ctx.source
  const mutables = new Map<number, [number, number]>()
  for (let i = open + 1; i < close; i++) {
    const tok = tokens[i], next = tokens[i + 1], prev = tokens[i - 1]
    if (tok.kind !== K.Identifier || tok.text !== "mutable" || next.lineBreak || i + 1 >= close) continue
    if (![K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(prev.kind) && !tok.lineBreak) continue
    if (next.kind !== K.Identifier && next.kind !== K.StringLiteral && next.kind !== K.OpenBracketToken && !(next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword)) continue
    mutables.set(next.start, [tok.start, next.start])
    text = text.slice(0, tok.start) + " ".repeat(tok.end - tok.start) + text.slice(tok.end)
  }
  const [file, shift] = parseAt(t, "type _ = ", text, tokens[open].start, tokens[close].end)
  const alias = file.statements[0]
  if (!alias || !t.isTypeAliasDeclaration(alias) || !t.isTypeLiteralNode(alias.type)) return []
  return alias.type.members.map(member => {
    const start = member.getStart(file) + shift
    const name = member.name
    let named: Field["name"]
    if (name) {
      const nameStart = name.getStart(file) + shift, nameEnd = name.end + shift
      const literal = t.isIdentifier(name) || t.isStringLiteral(name) ? name.text
        : t.isComputedPropertyName(name) && t.isStringLiteral(name.expression) ? name.expression.text : undefined
      named = { start: nameStart, end: nameEnd, text: ctx.source.slice(nameStart, nameEnd), tag: literal === "_tag" }
    }
    const modifiers = t.canHaveModifiers(member) ? t.getModifiers(member) ?? [] : []
    return { start, end: member.end + shift, kind: member.kind, name: named, typed: "type" in member && !!member.type,
      readonly: modifiers.some(m => m.kind === K.ReadonlyKeyword), mutable: mutables.get(start) }
  })
}

function parseTypeParams(ctx: LowerContext, lt: number, gt: number): TypeParam[] {
  const t = ctx.ts
  const [file, shift] = parseAt(t, "type _", ctx.source, lt, gt)
  const alias = file.statements[0]
  if (!alias || !t.isTypeAliasDeclaration(alias)) return []
  const span = (node: ts.Node | undefined): [number, number] | undefined => node && [node.getStart(file) + shift, node.end + shift]
  return (alias.typeParameters ?? []).map(p => ({ start: p.getStart(file) + shift, end: p.end + shift, name: p.name.text,
    constraint: span(p.constraint), default: span(p.default) }))
}

const isName = (K: typeof ts.SyntaxKind, tok: Token | undefined): boolean =>
  !!tok && (tok.kind === K.Identifier || tok.kind >= K.FirstKeyword && tok.kind <= K.LastKeyword)

/** Parses the declaration whose `data` keyword is tokens[k]; diagnostics are the Go fork parser's. */
export function parseDecl(ctx: LowerContext, tokens: readonly Token[], k: number, diagnostics: PackDiagnostic[]): Decl | undefined {
  const K = ctx.ts.SyntaxKind
  const keyword = tokens[k], name = tokens[k + 1]
  if (!name || name.lineBreak || name.kind !== K.Identifier && !(name.kind >= K.FirstContextualKeyword && name.kind <= K.LastContextualKeyword)) return undefined
  let exported = false, declared = false, defaultExport: Token | undefined
  for (let j = k - 1; j >= 0 && ["export", "declare", "default"].includes(tokens[j].text); j--) {
    if (tokens[j].text === "export") exported = true
    else if (tokens[j].text === "declare") declared = true
    else defaultExport = tokens[j]
    if (tokens[j].lineBreak) break
  }
  // After `export default`, `data as`/`data satisfies` stay expressions and a declaration needs `{` or `<` next.
  if (defaultExport && (name.kind === K.AsKeyword || name.kind === K.SatisfiesKeyword ||
    tokens[k + 2]?.kind !== K.OpenBraceToken && tokens[k + 2]?.kind !== K.LessThanToken)) return undefined
  if (defaultExport) diagnostics.push({ start: keyword.start, length: keyword.end - keyword.start, code: CodeDefaultExport,
    message: "A `data` declaration cannot follow `export default`; write a named declaration and `export { Name as default }`." })
  let i = k + 2, head = name.end
  let typeParams: TypeParam[] | undefined
  if (tokens[i]?.kind === K.LessThanToken) {
    let depth = 0, j = i
    for (; j < tokens.length; j++) {
      const kind = tokens[j].kind
      if (kind === K.LessThanToken) depth++
      else if (kind === K.GreaterThanToken) depth--
      else if (kind === K.GreaterThanGreaterThanToken) depth -= 2
      else if (kind === K.OpenBraceToken || kind === K.SemicolonToken) break
      if (depth <= 0) break
    }
    if (j < tokens.length && depth <= 0 && tokens[j].kind !== K.OpenBraceToken) {
      typeParams = parseTypeParams(ctx, tokens[i].start, tokens[j].end)
      head = tokens[j].end
      i = j + 1
    }
  }
  const variants: Variant[] = []
  if (tokens[i]?.kind !== K.OpenBraceToken) {
    return { keyword, name, exported, declared, defaultExport, head, typeParams, open: -1, end: head, variants }
  }
  const open = i, close = tokens[open].match < 0 ? tokens.length : tokens[open].match
  for (let j = open + 1; j < close;) {
    const tok = tokens[j]
    if (!isName(K, tok)) {
      const separator = tok.kind === K.SemicolonToken || tok.kind === K.CommaToken
      diagnostics.push({ start: tok.start, length: tok.end - tok.start, code: CodeVariant, message: "A data variant needs an identifier name, such as `Ready`." })
      j++
      if ((tokens[j]?.kind === K.OpenBraceToken || tokens[j]?.kind === K.OpenParenToken) && tokens[j].match >= 0) j = tokens[j].match + 1
      if (!separator && (tokens[j]?.kind === K.CommaToken || tokens[j]?.kind === K.SemicolonToken)) j++
      continue
    }
    j++
    let payload: Payload = { kind: "unit" }
    const next = tokens[j]
    if (next?.kind === K.OpenBraceToken && next.match >= 0 && j < close) {
      payload = { kind: "fields", fields: parseFields(ctx, tokens, j) }
      j = next.match + 1
    } else if (next?.kind === K.OpenParenToken && j < close) {
      const end = next.match >= 0 && next.match < close ? next.match : j
      payload = { kind: "paren", start: next.start, end: tokens[end].end }
      j = end + 1
    }
    variants.push({ name: tok, payload })
    const sep = tokens[j]
    if (sep && j < close && (sep.kind === K.CommaToken || sep.kind === K.SemicolonToken)) j++
    else if (j < close && !sep.lineBreak) {
      diagnostics.push({ start: tokens[j - 1].end, length: 0, code: CodeMissingSeparator, message: "These data members need a separator. Write `;` or a line break between them." })
    }
  }
  const end = close < tokens.length ? tokens[close].end : tokens[tokens.length - 1].end
  return { keyword, name, exported, declared, defaultExport, head, typeParams, open: tokens[open].start, end, variants }
}
