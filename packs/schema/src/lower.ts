// The schema pack's lower hook (D133, D279, D280, VIP-15, VIP-44, VIP-74): `schema Name { fields }`, `schema Name =
// Type`, `schema data Name { variants }` and `schema error Name { fields }` as effect/Schema declarations, byte for
// byte as vibelangmapper.schemaDeclaration and errorClassDeclaration write them (text, verbatim segments,
// diagnostics renumbered SCxxxx). `schema service` lowers as a service: not ported (packs/schema/parity-accepted.json).
import type ts from "typescript"
import type { LowerContext, PackDiagnostic } from "vibelang-lang-mapper"
import { closeOf, declAt, masks, type Decl } from "./decls.ts"
import { lowerError } from "./errors.ts"
import { call, type Expr, type Prop } from "./ir.ts"
import { Scopes } from "./scope.ts"
import { blank } from "./text.ts"
import { fieldProps, fieldsSchema, schemaOf, withTypes, type TypeContext } from "./types.ts"
import { Pieces, replacePieces, write, type WriteContext } from "./write.ts"

/** A TypeScript parse of `prefix` written just before text[at], every earlier character blanked, masks applied. */
export function parseAt(cx: LowerContext, prefix: string, at: number, end: number, cuts: [number, number, string][]): ts.SourceFile {
  let text = blank(cx.source.slice(0, Math.max(0, at - prefix.length))) + prefix + cx.source.slice(at, end)
  for (const [a, b, fill] of cuts) if (b <= text.length) text = text.slice(0, a) + fill.padEnd(b - a) + text.slice(b)
  return cx.ts.createSourceFile("schema.ts", text, cx.ts.ScriptTarget.Latest, true)
}

/** The written type after `type _=` or `type _` placed before token i, and the declaration's end. */
function typeAt(cx: LowerContext, prefix: string, i: number, to: number): ts.TypeAliasDeclaration | undefined {
  const tokens = cx.tokens, end = to < tokens.length ? tokens[to].start : cx.source.length
  const statement = parseAt(cx, prefix, tokens[i].start, end, masks(cx, i, to)).statements[0]
  return statement && cx.ts.isTypeAliasDeclaration(statement) ? statement : undefined
}

const bodyOf = (cx: LowerContext, i: number): ts.TypeLiteralNode | undefined => {
  const type = typeAt(cx, "type _=", i, closeOf(cx.tokens, i) + 1)?.type
  return type && cx.ts.isTypeLiteralNode(type) ? type : undefined
}

/** The variants of `schema data Name { A; B { fields } }`: `A: {}, B: { field schemas }` (parseSchemaDataVariant). */
function variants(cx: LowerContext, tc: TypeContext, d: Decl): Prop[] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, props: Prop[] = []
  for (let i = d.open + 1, close = closeOf(tokens, d.open); i < close;) {
    const t = tokens[i], after = tokens[++i]
    if (t.kind !== K.Identifier && !(t.kind >= K.FirstKeyword && t.kind <= K.LastKeyword)) {
      if (after?.kind === K.OpenBraceToken || after?.kind === K.OpenParenToken) i = after.match + 1
      continue
    }
    let value: Expr = { k: "obj", props: [], pos: t.start, end: t.end }
    if (after?.kind === K.OpenBraceToken || after?.kind === K.OpenParenToken) {
      const literal = after.kind === K.OpenBraceToken ? bodyOf(cx, i) : undefined
      if (literal) value = { k: "obj", props: withTypes({ ...tc, text: literal.getSourceFile().text }, () => fieldProps(literal.members)), pos: literal.pos, end: literal.end }
      i = closeOf(tokens, i) + 1
    }
    if (tokens[i]?.kind === K.CommaToken || tokens[i]?.kind === K.SemicolonToken) i++
    props.push({ key: { kind: "src", start: t.start, end: t.end }, value })
  }
  return props
}

/** The value a struct, alias or data declaration lowers to; an alias's end moves to its type's (and `;`). */
function valueOf(cx: LowerContext, d: Decl, tc: TypeContext, next: number): Expr | undefined {
  const tokens = cx.tokens
  const typed = (node: ts.Node, fn: () => Expr): Expr => withTypes({ ...tc, text: node.getSourceFile().text }, fn)
  if (d.kind === "alias") {
    const alias = typeAt(cx, "type _", d.open, next)
    if (!alias) return undefined
    d.end = alias.end
    return typed(alias, () => schemaOf(alias.type))
  }
  if (d.kind === "data") {
    const object: Expr = { k: "obj", props: d.open >= 0 ? variants(cx, tc, d) : [], pos: d.nameEnd, end: d.end }
    return call("TaggedUnion", { pos: d.nameEnd, end: (d.open >= 0 ? tokens[d.open].start : d.nameEnd) + 1 }, object)
  }
  const literal = d.open >= 0 ? bodyOf(cx, d.open) : undefined
  if (literal) return typed(literal, () => fieldsSchema(literal.members, literal))
  const at = { pos: d.head, end: d.head }
  return call("Struct", at, { k: "obj", props: [], ...at })
}

export function lower(ctx: LowerContext): void {
  const keywords = ctx.keywords.get("schema")
  if (!keywords?.length) return
  const t = ctx.ts, tokens = ctx.tokens, text = ctx.source
  const index = new Map(tokens.map((tok, i) => [tok.start, i]))
  const cook = (raw: string): string => !raw.includes("\\") ? raw :
    ((t.createSourceFile("n.ts", `var ${raw}`, t.ScriptTarget.Latest).statements[0] as ts.VariableStatement).declarationList.declarations[0].name as ts.Identifier).text
  const decls = keywords.map(at => index.has(at) ? declAt(t.SyntaxKind, tokens, index.get(at) as number, cook) : undefined).filter((d): d is Decl => !!d)
  if (!decls.some(d => d.kind !== "service")) return
  const scopes = new Scopes(t, ctx.ast, decls.filter(d => d.kind !== "service").map(d => ({ name: d.raw, start: d.start })))
  const diagnostics: PackDiagnostic[] = []
  const module = typeof ctx.options.prelude === "string" ? ctx.options.prelude : "vibelang-ts-mapper/prelude"
  // names.prelude: the plain name unless a declaration of the file binds it.
  const schema = ctx.prelude.use(module, "Schema", scopes.declares("Schema") ? undefined : "Schema")
  const companions = new Map<string, number>()
  const ownerKey = (d: Decl): string => { const o = scopes.ownerAt(d.start); return `${o.pos}:${o.end}:${o.kind}:${d.raw}` }
  for (const d of decls) if (d.kind !== "error" && d.kind !== "service") companions.set(ownerKey(d), (companions.get(ownerKey(d)) ?? 0) + 1)
  decls.forEach((d, n) => {
    if (d.kind === "service") return
    const wc: WriteContext = { text, schema, diagnostics, isError: () => ctx.prelude.use(module, "$isError"), lookup: name => scopes.lookup(d.start, name) }
    const tc: TypeContext = { ts: t, text, body: d.kind !== "alias" }
    if (d.kind === "error") return lowerError(ctx, d, tc, wc)
    const value = valueOf(ctx, d, tc, decls[n + 1]?.at ?? tokens.length)
    if (!value) return
    // A written `type Name = typeof Name.Type` replaces the companion (VIP-15 foldkit-9).
    const written = companions.get(ownerKey(d)) === 1 && scopes.writtenTypes(scopes.ownerAt(d.start)).get(d.raw) === 1
    const exported = d.exported ? "export " : ""
    if (!written) ctx.edit.insert(d.start, d.kind === "struct" ? `interface ${d.raw} extends ${schema}.Schema.Type<typeof ${d.raw}> {}\n${exported}` : `type ${d.raw} = typeof ${d.raw}.Type;\n${exported}`)
    const out = new Pieces()
    out.write("const ")
    out.source(text, d.nameStart, d.nameEnd)
    out.write(" = ")
    write(wc, out, value)
    out.write(";")
    replacePieces((s, e, txt, atom) => ctx.edit.replace(s, e, txt, atom ? {} : undefined), d.start, d.end, out.list)
  })
  diagnostics.sort((a, b) => a.start - b.start)
  for (const d of diagnostics) ctx.report(d)
}
