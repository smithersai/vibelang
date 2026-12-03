// `schema error` (D279, D304): the Go parser's parseErrorDeclaration and vibelangmapper.errorClassDeclaration. The
// keywords become `class`, the head gets `extends Schema.TaggedError<Self>()("Name", { field schemas })` or, for a
// subclass, `Base.extend<Self>("Name")({ _tag: Schema.tag("Name"), ... })`, and each field stays as a declare member.
import type ts from "typescript"
import type { LowerContext } from "vibelang-lang-mapper"
import { closeOf, masks, type Decl } from "./decls.ts"
import { call } from "./ir.ts"
import { parseAt } from "./lower.ts"
import { skipTrivia } from "./text.ts"
import { keyOf, optionalSchema, schemaOf, withTypes, type TypeContext } from "./types.ts"
import { Pieces, write, writeKey, type WriteContext } from "./write.ts"

/** A field: a typed property without initializer whose only modifier is readonly. */
const isField = (t: typeof ts, m: ts.ClassElement): m is ts.PropertyDeclaration => t.isPropertyDeclaration(m) && !m.initializer && !!m.type &&
  !t.isPrivateIdentifier(m.name) && !m.exclamationToken && (m.modifiers ?? []).every(x => x.kind === t.SyntaxKind.ReadonlyKeyword)

export function lowerError(cx: LowerContext, d: Decl, types: TypeContext, wc: WriteContext): void {
  const t = cx.ts, text = cx.source, tokens = cx.tokens, edit = cx.edit
  const cuts = d.open >= 0 ? masks(cx, d.open, closeOf(tokens, d.open), false) : []
  const mutable = new Set(cuts.filter(c => !c[2]).map(c => c[0]))
  // Parsed as `class Name<T> extends Base { members }`, offsets kept; a field named constructor stays a field.
  for (const m of text.slice(d.nameStart, d.end).matchAll(/\b(constructor|"constructor")\s*[?:]/g)) cuts.push([d.nameStart + (m.index ?? 0) + (m[1][0] === "\"" ? 1 : 0), d.nameStart + (m.index ?? 0) + (m[1][0] === "\"" ? 12 : 11), "Constructor"])
  const file = parseAt(cx, "class".padEnd(d.nameStart - d.start), d.nameStart, d.end, cuts)
  const node = (d.open < 0 ? t.createSourceFile("e.ts", file.text + "{}", t.ScriptTarget.Latest, true) : file).statements.find(t.isClassDeclaration)
  if (!node?.name) return
  const tc: TypeContext = { ...types, text: node.getSourceFile().text }
  const startOf = (n: ts.Node): number => skipTrivia(tc.text, n.pos), written = (n: ts.Node): string => text.slice(startOf(n), n.end)
  const base = node.heritageClauses?.find(h => h.token === t.SyntaxKind.ExtendsKeyword)?.types[0]
  const fields = node.members.filter((m): m is ts.PropertyDeclaration => isField(t, m) && !(base && t.isComputedPropertyName(m.name)))
  const tag = fields.find(m => !t.isComputedPropertyName(m.name) && written(m.name).replace(/^["']|["']$/g, "") === "_tag")
  const self = d.raw + (node.typeParameters ? `<${node.typeParameters.map(p => p.name.text).join(", ")}>` : "")
  const quoted = JSON.stringify(d.raw)
  let tagText = quoted
  if (tag?.type) {
    tagText += " as " + written(tag.type)
    const at = text.lastIndexOf("_tag", startOf(tag.type))
    if (at >= 0) edit.insert(at, "declare readonly ")
  } else if (d.abstract) tagText += " as string"
  const schemas = fields.filter(m => m !== tag).map(m => {
    const nameStart = startOf(m.name)
    const before = tokens[tokens.findIndex(k => k.start === nameStart) - 1]
    const mut = before && mutable.has(before.start) ? before.start : undefined, ro = before?.text === "readonly" ? before.start : undefined
    const ctor = (t.isIdentifier(m.name) || t.isStringLiteral(m.name)) && written(m.name).replace(/"/g, "") === "constructor"
    let value = withTypes(tc, () => m.questionToken ? optionalSchema(m.type as ts.TypeNode, m.questionToken) : schemaOf(m.type as ts.TypeNode))
    if (mut !== undefined) value = call("mutableKey", m.name, value)
    const out = new Pieces()
    writeKey(wc, out, ctor ? { kind: "src", start: nameStart, end: m.name.end } : withTypes(tc, () => keyOf(m.name)))
    out.write(": ")
    write(wc, out, value)
    // errorField: a declare member, readonly unless written mutable or readonly already.
    if (mut !== undefined) edit.replace(mut, mut + 7, "declare")
    else if (ro !== undefined) edit.insert(ro, "declare ")
    else if (!ctor) edit.insert(nameStart, "declare readonly ")
    if (ctor) edit.replace(nameStart, m.name.end, (mut ?? ro) === undefined ? "declare readonly [\"constructor\"]" : "[\"constructor\"]")
    return out.toString()
  })
  const schema = wc.schema
  edit.replace(d.start, tokens[d.nameIdx - 1].end, "class")
  if (!base) edit.insert(d.head, ` extends ${schema}.TaggedError<${self}>()(${tagText}, { ${schemas.join(", ")} })`)
  else edit.insert(base.expression.end, `.extend<${self}>(${quoted})({ ${[`_tag: ${schema}.tag(${tagText})`, ...schemas].join(", ")} })`)
  if (d.open < 0) { edit.insert(d.end, " {}"); return }
  if (base) return
  // A comma after a payload field is a class separator: `;` (errorPayloadComma).
  const ends = new Set(node.members.filter(m => isField(t, m)).map(m => m.end))
  for (let i = d.open + 1; i < closeOf(tokens, d.open); i++) {
    if (tokens[i].match > i && tokens[i].kind !== t.SyntaxKind.CloseBraceToken) i = tokens[i].match
    else if (tokens[i].kind === t.SyntaxKind.CommaToken && ends.has(tokens[i - 1].end)) edit.replace(tokens[i].start, tokens[i].end, ";")
  }
}
