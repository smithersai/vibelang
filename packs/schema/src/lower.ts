// The schema pack's lower hook: `schema` structs, aliases, data and errors as effect/Schema declarations, byte for byte
// as vibelangmapper writes them (diagnostics SCxxxx). `schema service` is not ported (packs/schema/parity-accepted.json).
import type ts from "typescript"
import type { LowerContext, PackDiagnostic } from "vibelang-lang-mapper"
import { closeOf, declAt, masks, type Decl } from "./decls.ts"
import { keyNeedsCompiler, prefixTries } from "./keys.ts"
import { lowerError } from "./errors.ts"
import { blank, call, type Expr, type Prop } from "./ir.ts"
import { Scopes } from "./scope.ts"
import { fieldProps, fieldsSchema, schemaOf, typed } from "./types.ts"
import { Pieces, replacePieces, write, type WriteContext } from "./write.ts"

/** EK9001, the effect pack's unprojected form (reported with `owner`). */
const CodeUnprojectedForm = 9001

/** A TypeScript parse of `prefix` written just before text[at], every earlier character blanked, masks applied. */
export function parseAt(cx: LowerContext, prefix: string, at: number, end: number, cuts: [number, number, string][]): ts.SourceFile {
  let text = blank(cx.source.slice(0, Math.max(0, at - prefix.length))) + prefix + cx.source.slice(at, end)
  for (const [a, b, fill] of cuts) if (b <= text.length) text = text.slice(0, a) + fill.padEnd(b - a) + text.slice(b)
  return cx.ts.createSourceFile("schema.ts", text, cx.ts.ScriptTarget.Latest, true)
}

function typeAt(cx: LowerContext, prefix: string, i: number, to: number): ts.TypeAliasDeclaration | undefined {
  const tokens = cx.tokens, end = to < tokens.length ? tokens[to].start : cx.source.length
  const statement = parseAt(cx, prefix, tokens[i].start, end, masks(cx, i, to)).statements[0]
  return statement && cx.ts.isTypeAliasDeclaration(statement) ? statement : undefined
}

const bodyOf = (cx: LowerContext, i: number): ts.TypeLiteralNode | undefined => {
  const type = typeAt(cx, "type _=", i, closeOf(cx.tokens, i) + 1)?.type
  return type && cx.ts.isTypeLiteralNode(type) ? type : undefined
}

function variants(cx: LowerContext, d: Decl): Prop[] {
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
      if (literal) value = { k: "obj", props: typed(cx.ts, literal, true, () => fieldProps(literal.members)), pos: literal.pos, end: literal.end }
      i = closeOf(tokens, i) + 1
    }
    if (tokens[i]?.kind === K.CommaToken || tokens[i]?.kind === K.SemicolonToken) i++
    props.push({ key: { kind: "src", start: t.start, end: t.end }, value })
  }
  return props
}

function valueOf(cx: LowerContext, d: Decl, next: number): Expr | undefined {
  const tokens = cx.tokens
  if (d.kind === "alias") {
    const alias = typeAt(cx, "type _", d.open, next)
    if (!alias) return undefined
    d.end = alias.end
    return typed(cx.ts, alias, false, () => schemaOf(alias.type))
  }
  if (d.kind === "data") {
    const object: Expr = { k: "obj", props: d.open >= 0 ? variants(cx, d) : [], pos: d.nameEnd, end: d.end }
    return call("TaggedUnion", { pos: d.nameEnd, end: (d.open >= 0 ? tokens[d.open].start : d.nameEnd) + 1 }, object)
  }
  const literal = d.open >= 0 ? bodyOf(cx, d.open) : undefined
  if (literal) return typed(cx.ts, literal, true, () => fieldsSchema(literal.members, literal))
  const at = { pos: d.head, end: d.head }
  return call("Struct", at, { k: "obj", props: [], ...at })
}

/**
 * The `schema` words the host did not take that start a statement in TypeScript's recovery (`a schema named`): the
 * Go parser starts a statement there too, and reads a schema declaration when a name follows on the line.
 */
function recovered(ctx: LowerContext): number[] {
  const t = ctx.ts, taken = new Set(ctx.keywords.get("schema") ?? [])
  if (!ctx.tokens.some(k => k.text === "schema" && !taken.has(k.start))) return []
  const out: number[] = []
  const visit = (n: ts.Node): void => {
    if (t.isExpressionStatement(n) && t.isIdentifier(n.expression) && n.expression.text === "schema" && n.end === n.expression.end) {
      const at = n.expression.getStart(ctx.ast), next = ctx.tokens.find(k => k.start >= n.end)
      if (!taken.has(at) && next && !next.lineBreak) out.push(at)
    }
    t.forEachChild(n, visit)
  }
  visit(ctx.ast)
  return out
}

export function lower(ctx: LowerContext): void {
  const keywords = [...ctx.keywords.get("schema") ?? [], ...recovered(ctx)].sort((a, b) => a - b)
  if (!keywords.length) return
  const t = ctx.ts, tokens = ctx.tokens, text = ctx.source
  const index = new Map(tokens.map((tok, i) => [tok.start, i]))
  const cook = (raw: string): string => raw.replace(/\\u\{?([\da-fA-F]+)\}?/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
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
  // A key's EK9001 sorts at its field, before the field's own diagnostics (schemaPropertyKey runs first).
  const order = new Map<PackDiagnostic, number>(), keys = new Set<number>()
  const computedKey = (start: number, end: number, field: number): string | undefined => {
    if (!keyNeedsCompiler(ctx, start, end)) return undefined
    let written = text.slice(start, end)
    const tries = prefixTries(ctx, start, end)
    for (const k of tries) written = written.slice(0, k.start - start) + " ".repeat(k.end - k.start) + written.slice(k.end - start)
    if (keys.has(start)) return written
    keys.add(start)
    for (const k of tries) ctx.edit.replace(k.start, k.end, " ".repeat(k.end - k.start))
    // The fork copies the key unlowered: no other pack's lowering edits inside it.
    ctx.edit.freeze(start, end)
    const d: PackDiagnostic = { start, length: end - start, code: CodeUnprojectedForm, owner: "effect",
      message: "The TypeScript mapper cannot preserve this computed schema key's execution context; build with vibelang." }
    diagnostics.push(d)
    order.set(d, field)
    return written
  }
  decls.forEach((d, n) => {
    if (d.kind === "service") return
    const wc: WriteContext = { text, schema, diagnostics, computedKey, isError: () => ctx.prelude.use(module, "$isError"), lookup: name => scopes.lookup(d.start, name) }
    if (d.kind === "error") return lowerError(ctx, d, wc)
    const value = valueOf(ctx, d, decls[n + 1]?.at ?? tokens.length)
    if (!value) return
    // A written `type Name = typeof Name.Type` replaces the companion (VIP-15 foldkit-9).
    const written = companions.get(ownerKey(d)) === 1 && scopes.writtenTypes(scopes.ownerAt(d.start)).get(d.raw) === 1
    const r = d.raw, head = d.kind === "struct" ? `interface ${r} extends ${schema}.Schema.Type<typeof ${r}> {}` : `type ${r} = typeof ${r}.Type;`
    if (!written) ctx.edit.insert(d.start, head + (d.exported ? "\nexport " : "\n"))
    const out = new Pieces()
    out.write("const ")
    out.source(text, d.nameStart, d.nameEnd)
    out.write(" = ")
    write(wc, out, value)
    out.write(";")
    replacePieces((s, e, txt, atom) => ctx.edit.replace(s, e, txt, atom ? {} : undefined), d.start, d.end, out.list)
  })
  diagnostics.sort((a, b) => (order.get(a) ?? a.start) - (order.get(b) ?? b.start))
  for (const d of diagnostics) ctx.report(d)
}
