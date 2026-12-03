// The schema pack's lower hook (D133, D279, D280, VIP-15, VIP-44, VIP-74): `schema Name { fields }`,
// `schema Name = Type`, `schema data Name { variants }` and `schema error Name { fields }` as effect/Schema
// declarations, reproducing vibelangmapper.schemaDeclaration and errorClassDeclaration byte for byte: the same
// text, the same verbatim segments and the same diagnostics, renumbered SCxxxx (packs/schema/codes.json).
// `schema service` is left to the service pack's lowering (it lowers as a service; see parity-accepted.json).
import type ts from "typescript"
import type { LowerContext, PackDiagnostic } from "vibelang-lang-mapper"
import { declAt, mutables, type Decl } from "./decls.ts"
import { lowerError } from "./errors.ts"
import { call, type Expr, type Prop } from "./ir.ts"
import { Scopes } from "./scope.ts"
import { blank, skipTrivia } from "./text.ts"
import { fieldProps, fieldsSchema, keyOf, schemaOf, type TypeContext } from "./types.ts"
import { Pieces, replacePieces, write, type WriteContext } from "./write.ts"

const PRELUDE = "vibelang-ts-mapper/prelude"

/** A TypeScript parse of `prefix` written just before text[at] with every earlier character blanked. */
function parseAt(cx: LowerContext, prefix: string, at: number, end: number): ts.SourceFile {
  const before = blank(cx.source.slice(0, Math.max(0, at - prefix.length)))
  return cx.ts.createSourceFile("schema.ts", before + prefix + cx.source.slice(at, end), cx.ts.ScriptTarget.Latest, true)
}

/** The type literal of a `{ fields }` body whose `{` is at open. */
function bodyMembers(cx: LowerContext, openIdx: number): ts.TypeLiteralNode | undefined {
  const match = cx.tokens[openIdx].match
  const open = cx.tokens[openIdx].start, close = match > openIdx ? cx.tokens[match].end : cx.source.length
  let file = parseAt(cx, "type _=", open, close)
  const cuts: [number, number, string][] = [...mutables(cx, openIdx)].map(m => [m, m + 7, ""])
  for (const [from, to] of computedKeys(cx, openIdx)) cuts.push([from, to, "0"])
  if (cuts.length) {
    let text = file.text
    for (const [from, to, fill] of cuts) text = text.slice(0, from) + fill.padEnd(to - from) + text.slice(to)
    file = cx.ts.createSourceFile("schema.ts", text, cx.ts.ScriptTarget.Latest, true)
  }
  const statement = file.statements[file.statements.length - 1]
  return statement && cx.ts.isTypeAliasDeclaration(statement) && cx.ts.isTypeLiteralNode(statement.type) ? statement.type : undefined
}

/**
 * The insides of computed field keys at depth one of a body, which may hold other packs' syntax (`[match (x) {..}]`):
 * the key is written from the source, so the parse reads `[0]`. An index signature (`[k: string]`) stays.
 */
function computedKeys(cx: LowerContext, openIdx: number): [number, number][] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, out: [number, number][] = []
  const close = tokens[openIdx].match > openIdx ? tokens[openIdx].match : tokens.length
  for (let i = openIdx + 1; i < close; i++) {
    const t = tokens[i]
    if (t.kind === K.OpenBraceToken || t.kind === K.OpenParenToken) { if (t.match > i) i = t.match; continue }
    if (t.kind !== K.OpenBracketToken || t.match <= i) continue
    const starts = (j: number): boolean => tokens[j].lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(tokens[j - 1].kind)
    const prev = tokens[i - 1]
    const memberStart = starts(i) || (prev.kind === K.ReadonlyKeyword || prev.text === "mutable") && !t.lineBreak && starts(i - 1)
    const colon = tokens[i + 2]?.kind === K.ColonToken
    if (memberStart && !colon) out.push([t.end, tokens[t.match].start])
    i = t.match
  }
  return out
}

/** The value of an alias, `schema Name = Type`, and where the declaration ends (its `;` included). */
function aliasType(cx: LowerContext, d: Decl, next: number): [ts.TypeNode, number] | undefined {
  const equals = cx.tokens[d.open].start
  const statement = parseAt(cx, "type _", equals, next).statements[0]
  if (!statement || !cx.ts.isTypeAliasDeclaration(statement)) return undefined
  return [statement.type, statement.end]
}

/** The variants of `schema data Name { A; B { fields } }`: `Name: { field schemas }`. */
function variants(cx: LowerContext, tc: TypeContext, d: Decl): Prop[] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, props: Prop[] = []
  const close = tokens[d.open].match > d.open ? tokens[d.open].match : tokens.length
  for (let i = d.open + 1; i < close;) {
    const t = tokens[i]
    if (!(t.kind === K.Identifier || t.kind >= K.FirstKeyword && t.kind <= K.LastKeyword)) {
      i++
      if (tokens[i]?.kind === K.OpenBraceToken || tokens[i]?.kind === K.OpenParenToken) i = tokens[i].match + 1
      continue
    }
    const key = { kind: "src" as const, start: t.start, end: t.end }
    const after = tokens[i + 1]
    let value: Expr = { k: "obj", props: [], pos: t.start, end: t.end }
    i++
    if (after?.kind === K.OpenBraceToken && after.match > i) {
      const literal = bodyMembers(cx, i)
      if (literal) value = { k: "obj", props: fieldProps({ ...tc, text: literal.getSourceFile().text }, literal.members), pos: literal.pos, end: literal.end }
      i = after.match + 1
    } else if (after?.kind === K.OpenParenToken && after.match > i) i = after.match + 1
    if (tokens[i]?.kind === K.CommaToken || tokens[i]?.kind === K.SemicolonToken) i++
    props.push({ key, value })
  }
  return props
}

export function lower(ctx: LowerContext): void {
  const keywords = ctx.keywords.get("schema")
  if (!keywords?.length) return
  const K = ctx.ts.SyntaxKind, tokens = ctx.tokens, text = ctx.source
  const index = new Map(tokens.map((t, i) => [t.start, i]))
  const cook = (raw: string): string => raw.includes("\\") ? ((ctx.ts.createSourceFile("n.ts", `var ${raw}`, ctx.ts.ScriptTarget.Latest)
    .statements[0] as ts.VariableStatement).declarationList.declarations[0].name as ts.Identifier).text : raw
  const decls: Decl[] = []
  for (const at of keywords) {
    const i = index.get(at)
    const d = i === undefined ? undefined : declAt(K, tokens, i, cook)
    if (d) decls.push(d)
  }
  if (!decls.some(d => d.kind !== "service")) return
  const scopes = new Scopes(ctx.ts, ctx.ast, decls.filter(d => d.kind !== "service").map(d => ({ name: d.raw, start: d.start })))
  const diagnostics: PackDiagnostic[] = []
  const module = typeof ctx.options.prelude === "string" ? ctx.options.prelude : PRELUDE
  const schema = scopes.declares("Schema") ? ctx.prelude.use(module, "Schema") : ctx.prelude.use(module, "Schema", "Schema")
  const companions = new Map<ts.Node, Map<string, number>>()
  for (const d of decls) {
    if (d.kind === "error" || d.kind === "service") continue
    const owner = scopes.ownerAt(d.start)
    const counts = companions.get(owner) ?? new Map<string, number>()
    counts.set(d.raw, (counts.get(d.raw) ?? 0) + 1)
    companions.set(owner, counts)
  }
  decls.forEach((d, n) => {
    if (d.kind === "service") return
    const wc: WriteContext = { text, schema, diagnostics, isError: () => ctx.prelude.use(module, "$isError"), lookup: name => scopes.lookup(d.start, name) }
    const tc: TypeContext = { ts: ctx.ts, text, body: d.kind !== "alias" }
    if (d.kind === "error") { lowerError(ctx, d, tc, { ...wc, diagnostics }); return }
    let value: Expr
    if (d.kind === "alias") {
      const next = decls[n + 1]?.start ?? text.length
      const parsed = aliasType(ctx, d, next)
      if (!parsed) return
      value = schemaOf({ ...tc, text: parsed[0].getSourceFile().text }, parsed[0])
      d.end = parsed[1]
    } else if (d.kind === "data") {
      const brace = d.open >= 0 ? tokens[d.open].start : d.nameEnd
      const object: Expr = { k: "obj", props: d.open >= 0 ? variants(ctx, tc, d) : [], pos: d.nameEnd, end: d.end }
      value = call("TaggedUnion", { pos: d.nameEnd, end: brace + 1 }, object)
    } else if (d.open >= 0) {
      const literal = bodyMembers(ctx, d.open)
      value = fieldsSchema(literal ? { ...tc, text: literal.getSourceFile().text } : tc, literal?.members ?? [], literal ? { pos: literal.pos, end: literal.end } : { pos: d.head, end: d.head })
    } else value = { k: "call", callee: { k: "member", name: "Struct", pos: d.head, end: d.head }, args: [{ k: "obj", props: [], pos: d.head, end: d.head }], pos: d.head, end: d.head }
    const owner = scopes.ownerAt(d.start)
    const dropped = companions.get(owner)?.get(d.raw) === 1 && scopes.writtenTypes(owner).get(d.raw) === 1
    const exported = d.exported ? "export " : ""
    if (!dropped) {
      ctx.edit.insert(d.start, d.kind === "struct" ? `interface ${d.raw} extends ${schema}.Schema.Type<typeof ${d.raw}> {}\n${exported}`
        : `type ${d.raw} = typeof ${d.raw}.Type;\n${exported}`)
    }
    const out = new Pieces()
    out.write("const ")
    out.source(text, d.nameStart, d.nameEnd)
    out.write(" = ")
    write(wc, out, value)
    out.write(";")
    replacePieces((s, e, t) => ctx.edit.replace(s, e, t), d.start, d.end, out.list)
  })
  diagnostics.sort((a, b) => a.start - b.start)
  for (const d of diagnostics) ctx.report(d)
}

export { keyOf, skipTrivia }
