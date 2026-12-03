// `schema error` declarations (D279, D304): the Go parser's parseErrorDeclaration for a schema error and the
// mapper's errorClassDeclaration (vibelangmapper/errors.go). The keywords become `class`, the base is written
// after the head, `Schema.TaggedError<Self>()("Name", { field schemas })` or, for a subclass,
// `Base.extend<Self>("Name")({ _tag: Schema.tag("Name"), field schemas })`, and each field stays where it is
// as a declare member, readonly unless written mutable.
import type ts from "typescript"
import type { LowerContext, Token } from "vibelang-lang-mapper"
import type { Decl } from "./decls.ts"
import { call, type Expr } from "./ir.ts"
import { blank, skipTrivia } from "./text.ts"
import { keyOf, optionalSchema, schemaOf, type TypeContext } from "./types.ts"
import { Pieces, write, writeKey, type WriteContext } from "./write.ts"

interface Field { member: ts.PropertyDeclaration; mutable?: number; readonly?: number; constructorName: boolean }

/** The `mutable` words of a class body: a member start followed on its line by a member name (parseVibeLangMutable). */
function mutables(cx: LowerContext, open: number): Set<number> {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, found = new Set<number>()
  for (let i = open + 1; i < tokens[open].match; i++) {
    const t: Token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (t.kind !== K.Identifier || t.text !== "mutable" || !next || next.lineBreak) continue
    if (!(t.lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(prev.kind))) continue
    if (next.kind === K.Identifier || next.kind === K.StringLiteral || next.kind === K.NumericLiteral || next.kind === K.OpenBracketToken ||
      next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword) found.add(t.start)
  }
  return found
}

/** Parses the declaration as a class with offsets kept: `class Name<T> extends Base { members }`. */
function parseClass(cx: LowerContext, d: Decl, mutable: Set<number>): ts.ClassDeclaration | undefined {
  const text = cx.source
  let body = text.slice(d.nameStart, d.end)
  for (const m of mutable) body = body.slice(0, m - d.nameStart) + "       " + body.slice(m - d.nameStart + 7)
  // A field named constructor is a field here, not TypeScript's constructor.
  body = body.replace(/\bconstructor(\s*[?:])/g, "Constructor$1").replace(/"constructor"(\s*[?:])/g, "\"Constructor\"$1")
  const snippet = blank(text.slice(0, d.start)) + "class".padEnd(d.nameStart - d.start) + body + (d.open < 0 ? "{}" : "")
  const file = cx.ts.createSourceFile("schema-error.ts", snippet, cx.ts.ScriptTarget.Latest, true)
  return file.statements.find(cx.ts.isClassDeclaration)
}

const isField = (t: typeof ts, m: ts.ClassElement): m is ts.PropertyDeclaration =>
  t.isPropertyDeclaration(m) && !m.initializer && !!m.type && !t.isPrivateIdentifier(m.name) && !m.exclamationToken &&
  (t.getModifiers(m) ?? []).every(x => x.kind === t.SyntaxKind.ReadonlyKeyword)

export function lowerError(cx: LowerContext, d: Decl, tc: TypeContext, wc: WriteContext): void {
  const t = cx.ts, text = cx.source
  const mutable = d.open >= 0 ? mutables(cx, d.open) : new Set<number>()
  const node = parseClass(cx, d, mutable)
  if (!node?.name) return
  const written = (n: ts.Node): string => text.slice(skipTrivia(text, n.pos), n.end)
  const extendsClause = node.heritageClauses?.find(h => h.token === t.SyntaxKind.ExtendsKeyword)
  const base = extendsClause?.types[0]
  const nameOf = (m: ts.PropertyDeclaration): string => { const w = written(m.name); return w.replace(/^["']|["']$/g, "") }
  let tag: ts.PropertyDeclaration | undefined
  const fields: Field[] = []
  for (const m of node.members) {
    if (!isField(t, m) || base && t.isComputedPropertyName(m.name)) continue
    const nm = nameOf(m)
    const start = skipTrivia(text, m.pos)
    const field: Field = { member: m, constructorName: (t.isIdentifier(m.name) || t.isStringLiteral(m.name)) && nm === "constructor",
      mutable: mutable.has(start) ? start : undefined,
      readonly: t.getModifiers(m)?.find(x => x.kind === t.SyntaxKind.ReadonlyKeyword) ? skipTrivia(text, t.getModifiers(m)![0].pos) : undefined }
    if (nm === "_tag" && !t.isComputedPropertyName(m.name) && !tag) tag = m
    else fields.push(field)
  }
  const self = d.raw + (node.typeParameters ? "<" + node.typeParameters.map(p => p.name.text).join(", ") + ">" : "")
  const quoted = JSON.stringify(d.raw)
  const abstract = false
  let tagText = quoted
  if (tag?.type) {
    tagText += " as " + written(tag.type)
    const at = text.lastIndexOf("_tag", skipTrivia(text, tag.type.pos))
    if (at >= 0) cx.edit.insert(at, "declare readonly ")
  } else if (abstract) tagText += " as string"
  const schemas = fields.map(f => {
    const m = f.member, type = m.type as ts.TypeNode
    let value: Expr = m.questionToken ? optionalSchema(tc, type, { pos: m.questionToken.pos, end: m.questionToken.end }) : schemaOf(tc, type)
    if (f.mutable !== undefined) value = call("mutableKey", { pos: m.name.pos, end: m.name.end }, value)
    const out = new Pieces()
    writeKey(wc, out, f.constructorName ? { kind: "src", start: skipTrivia(text, m.name.pos), end: m.name.end } : keyOf(tc, m.name))
    out.write(": ")
    write(wc, out, value)
    errorField(cx, f)
    return out.toString()
  })
  const schema = wc.schema
  cx.edit.replace(d.start, tokenEnd(cx, d.nameIdx - 1), "class")
  if (!base) {
    cx.edit.insert(d.head, ` extends ${schema}.TaggedError<${self}>()(${tagText}, { ${schemas.join(", ")} })`)
  } else {
    const fieldsText = schemas.length ? `{ _tag: ${schema}.tag(${tagText}), ${schemas.join(", ")} }` : `{ _tag: ${schema}.tag(${tagText}) }`
    cx.edit.insert(base.expression.end, `.extend<${self}>(${quoted})(${fieldsText})`)
  }
  if (!base && d.open >= 0) payloadCommas(cx, d, node)
  if (d.open < 0) cx.edit.insert(d.end, " {}")
}

const tokenEnd = (cx: LowerContext, i: number): number => cx.tokens[i].end

/** errorField: the field becomes a declare member, readonly unless written mutable or already readonly. */
function errorField(cx: LowerContext, f: Field): void {
  const text = cx.source, name = f.member.name
  const nameStart = skipTrivia(text, name.pos)
  if (f.constructorName) {
    let prefix = "declare readonly "
    if (f.mutable !== undefined) { cx.edit.replace(f.mutable, f.mutable + 7, "declare"); prefix = "" }
    else if (f.readonly !== undefined) { cx.edit.insert(f.readonly, "declare "); prefix = "" }
    cx.edit.replace(nameStart, name.end, prefix + "[\"constructor\"]")
    return
  }
  if (f.mutable !== undefined) cx.edit.replace(f.mutable, f.mutable + 7, "declare")
  else if (f.readonly !== undefined) cx.edit.insert(f.readonly, "declare ")
  else cx.edit.insert(nameStart, "declare readonly ")
}

/** A comma after a payload field is a class separator: `;` (errorPayloadComma). */
function payloadCommas(cx: LowerContext, d: Decl, node: ts.ClassDeclaration): void {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens
  const ends = new Set(node.members.filter(m => isField(cx.ts, m)).map(m => m.end))
  for (let i = d.open + 1; i < tokens[d.open].match; i++) {
    if (tokens[i].kind === K.OpenBraceToken || tokens[i].kind === K.OpenParenToken || tokens[i].kind === K.OpenBracketToken) { i = Math.max(i, tokens[i].match); continue }
    if (tokens[i].kind === K.CommaToken && ends.has(tokens[i - 1].end)) cx.edit.replace(tokens[i].start, tokens[i].end, ";")
  }
}
