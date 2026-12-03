// A written type to its schema expression (VIP-15, VIP-44): a port of the Go parser's vibelangSchemaOf,
// vibelangSchemaFields, vibelangOptionalSchema, vibelangSchemaTuple and the library references
// (typescript/tsc/internal/parser/vibelang.go, vibelang_schema_optional.go, vibelang_schema_tuple.go,
// vibelang_schema_generic.go) over a TypeScript type node.
import type ts from "typescript"
import { addRef, call, isCallOf, member, type Expr, type Key, type Prop, type Span } from "./ir.ts"
import { calleeAnchor, skipTrivia } from "./text.ts"

export interface TypeContext {
  readonly ts: typeof ts
  readonly text: string
  /** In a schema or variant body a member that is no field is Schema.Never (SC1505), elsewhere Schema.Unknown. */
  readonly body: boolean
}

const keywordSchema = (K: typeof ts.SyntaxKind, kind: ts.SyntaxKind): string | undefined =>
  kind === K.StringKeyword ? "String" : kind === K.NumberKeyword ? "Number" : kind === K.BooleanKeyword ? "Boolean" :
  kind === K.BigIntKeyword ? "BigInt" : kind === K.SymbolKeyword ? "Symbol" : kind === K.UndefinedKeyword ? "Undefined" : undefined
const SCALARS = ["Date", "URL", "RegExp", "Uint8Array", "Error"]

const span = (node: ts.Node): Span => ({ pos: node.pos, end: node.end })
const startOf = (cx: TypeContext, node: ts.Node): number => Math.min(skipTrivia(cx.text, node.pos), node.end)
const src = (cx: TypeContext, node: ts.Node, check: boolean): Expr => ({ k: "src", pos: startOf(cx, node), end: node.end, check })

function unparen(cx: TypeContext, node: ts.TypeNode): ts.TypeNode {
  while (cx.ts.isParenthesizedTypeNode(node)) node = node.type
  return node
}

/** vibelangSchemaUnionMembers: grouped unions flattened in source order. */
function unionMembers(cx: TypeContext, node: ts.TypeNode, out: ts.TypeNode[] = []): ts.TypeNode[] {
  node = unparen(cx, node)
  if (cx.ts.isUnionTypeNode(node)) for (const t of node.types) unionMembers(cx, t, out)
  else out.push(node)
  return out
}

function literalOf(cx: TypeContext, node: ts.TypeNode): ts.Node | undefined {
  node = unparen(cx, node)
  return cx.ts.isLiteralTypeNode(node) && node.literal.kind !== cx.ts.SyntaxKind.NullKeyword ? node.literal : undefined
}

/** A union of several written types, as the parser synthesizes one (spanning the first). */
type Typ = ts.TypeNode | { readonly union: readonly ts.TypeNode[]; readonly pos: number; readonly end: number } | { readonly undefinedAt: Span }

export function schemaOf(cx: TypeContext, node: ts.TypeNode): Expr { return schemaOfTyp(cx, node) }

function schemaOfTyp(cx: TypeContext, typ: Typ): Expr {
  if ("undefinedAt" in typ) return member("Undefined", calleeAnchor(cx.text, typ.undefinedAt))
  if ("union" in typ) return unionSchema(cx, typ.union, typ)
  const { ts: t, text } = cx
  const K = t.SyntaxKind
  const node = typ
  if (t.isParenthesizedTypeNode(node)) return schemaOf(cx, node.type)
  const keyword = keywordSchema(K, node.kind)
  if (keyword) return member(keyword, calleeAnchor(text, span(node)))
  if (t.isLiteralTypeNode(node)) {
    if (node.literal.kind === K.NullKeyword) return member("Null", calleeAnchor(text, span(node)))
    return call("Literal", span(node), src(cx, node.literal, false))
  }
  if (t.isUnionTypeNode(node)) return unionSchema(cx, unionMembers(cx, node), span(node))
  if (t.isArrayTypeNode(node)) return call("mutable", span(node), call("Array", span(node), schemaOf(cx, node.elementType)))
  if (t.isTypeOperatorNode(node) && node.operator === K.ReadonlyKeyword && (t.isArrayTypeNode(node.type) || t.isTupleTypeNode(node.type))) {
    if (t.isTupleTypeNode(node.type)) return tupleSchema(cx, node.type)
    const value = schemaOf(cx, node.type)
    return isCallOf(value, "mutable") ? value.args[0] : value
  }
  if (t.isTupleTypeNode(node)) return call("mutable", span(node), tupleSchema(cx, node))
  if (t.isTypeLiteralNode(node)) return fieldsSchema(cx, node.members, span(node))
  if (t.isTypeReferenceNode(node)) {
    const reference = referenceSchema(cx, node)
    if (reference) return reference
  }
  return member("Unknown", span(node), "unknown")
}

function unionSchema(cx: TypeContext, members: readonly ts.TypeNode[], at: Span): Expr {
  const literals = members.map(m => literalOf(cx, m))
  const array = (items: Expr[]): Expr => ({ k: "arr", items, pos: at.pos, end: at.end })
  if (literals.every(l => l)) return call("Literals", at, array(literals.map(l => src(cx, l as ts.Node, false))))
  return call("Union", at, array(members.map(m => schemaOf(cx, m))))
}

const nameParts = (cx: TypeContext, name: ts.EntityName): string[] =>
  cx.ts.isQualifiedName(name) ? [...nameParts(cx, name.left), name.right.text] : [name.text]

function refName(cx: TypeContext, name: ts.EntityName): Ref["name"] {
  return { start: startOf(cx, name), end: name.end, parts: nameParts(cx, name) }
}
type Ref = Parameters<typeof addRef>[1]

function referenceSchema(cx: TypeContext, node: ts.TypeReferenceNode): Expr | undefined {
  const { ts: t } = cx
  const args = node.typeArguments ?? []
  const name = node.typeName
  const nameSpan = span(name)
  if (args.length === 1) {
    const inner = unparen(cx, args[0])
    if (t.isTypeReferenceNode(inner) && inner.typeArguments?.length === 2) return readonlyRecord(cx, name, inner.typeName, inner.typeArguments)
  }
  const id = t.isIdentifier(name) ? name.text : undefined
  if (!args.length) return libraryReference(cx, name)
  if (args.length === 1 && (id === "Array" || id === "ReadonlyArray")) {
    let value: Expr = call("Array", nameSpan, schemaOf(cx, args[0]))
    if (id === "Array") value = call("mutable", nameSpan, value)
    return arrayReference(cx, name, value, true)
  }
  if (args.length === 1 && id !== "Readonly") return arrayReference(cx, name, call("Array", nameSpan, schemaOf(cx, args[0])), false)
  if (args.length === 2) {
    const key = schemaOf(cx, args[0]), mapped = schemaOf(cx, args[1])
    const value = call("Record", nameSpan, key, call("mutableKey", span(args[1]), mapped))
    addRef(value, { arity: 2, name: refName(cx, name), library: call("ReadonlyMap", nameSpan, key, mapped), legacy: id === "Record" })
    return value
  }
  return undefined
}

/** vibelangArraySchemaReference: the visible array codec, with ReadonlySet for a library ReadonlySet. */
function arrayReference(cx: TypeContext, name: ts.EntityName, value: Expr, legacy: boolean): Expr {
  const array = isCallOf(value, "mutable") ? value.args[0] : value
  const argument = (array as { args: readonly Expr[] }).args[0]
  addRef(value, { arity: 1, name: refName(cx, name), library: call("ReadonlySet", span(name), argument), legacy })
  return value
}

/** vibelangLibrarySchemaReference: the written name, or the library scalar it names when nothing shadows it. */
function libraryReference(cx: TypeContext, name: ts.EntityName): Expr {
  const visible: Expr = { k: "src", pos: startOf(cx, name), end: name.end, check: true }
  const parts = nameParts(cx, name)
  const last = parts[parts.length - 1]
  let library: Expr | undefined
  if (SCALARS.includes(last)) library = last === "Error" ? { k: "error", pos: name.pos, end: name.end } : member(last, calleeAnchor(cx.text, span(name)))
  addRef(visible, { arity: 0, name: refName(cx, name), library, legacy: false })
  return visible
}

/** vibelangReadonlyRecordReference: Outer<Inner<K, V>>, a Readonly<Record>, or an array or set of a record or map. */
function readonlyRecord(cx: TypeContext, outer: ts.EntityName, inner: ts.EntityName, parts: readonly ts.TypeNode[]): Expr {
  const { ts: t } = cx
  const key = schemaOf(cx, parts[0]), value = schemaOf(cx, parts[1])
  const readonlyRecordValue = call("Record", span(outer), key, value)
  const mutableRecord = call("Record", span(inner), key, call("mutableKey", span(parts[1]), value))
  const innerId = t.isIdentifier(inner) ? inner.text : undefined
  addRef(mutableRecord, { arity: 2, name: refName(cx, inner), library: call("ReadonlyMap", span(inner), key, value), legacy: innerId === "Record" })
  const readonlyArray = call("Array", span(outer), mutableRecord)
  const mutableArray = call("mutable", span(outer), call("Array", span(outer), mutableRecord))
  const set = call("ReadonlySet", span(outer), mutableRecord)
  let kind = 2, legacy = false
  const outerId = t.isIdentifier(outer) ? outer.text : undefined
  if (outerId === "Array") { kind = 1; legacy = true }
  else if (outerId === "ReadonlyArray") legacy = true
  else if (outerId === "Readonly" && innerId === "Record") { kind = 4; legacy = true }
  legacy = legacy && (innerId === "Record" || kind !== 4 && innerId === "ReadonlyMap")
  const visible = kind === 1 ? mutableArray : kind === 4 ? readonlyRecordValue : readonlyArray
  addRef(visible, { arity: 1, name: refName(cx, outer), library: set, legacy })
  return visible
}

/** vibelangOptionalSchema: Schema.optional of the type without its top-level undefined arms. */
export function optionalSchema(cx: TypeContext, typ: ts.TypeNode | Typ, anchor: Span): Expr {
  let inner: Typ = typ
  if (!("union" in typ) && !("undefinedAt" in typ)) {
    const members = unionMembers(cx, typ)
    const kept = members.filter(m => m.kind !== cx.ts.SyntaxKind.UndefinedKeyword)
    if (kept.length && kept.length !== members.length) inner = kept.length === 1 ? kept[0] : { union: kept, pos: typ.pos, end: typ.end }
  }
  return call("optional", anchor, schemaOfTyp(cx, inner))
}

/** A property key as the parser writes it: `__proto__` becomes the computed `["__proto__"]` (decided detail 111). */
export function keyOf(cx: TypeContext, name: ts.PropertyName): Key {
  const start = startOf(cx, name)
  if ((cx.ts.isIdentifier(name) || cx.ts.isStringLiteral(name)) && name.text === "__proto__") {
    const written = cx.text.slice(start, name.end)
    if (written !== "__proto__" && written.slice(1, -1) !== "__proto__") return { kind: "atom", start, end: name.end, text: "[\"__proto__\"]" }
    return { kind: "proto", start, end: name.end, quote: cx.ts.isIdentifier(name) }
  }
  return { kind: "src", start, end: name.end }
}

const writtenReadonly = (cx: TypeContext, m: ts.TypeElement): boolean =>
  !!cx.ts.canHaveModifiers(m) && !!cx.ts.getModifiers(m)?.some(x => x.kind === cx.ts.SyntaxKind.ReadonlyKeyword)

/** vibelangSchemaProperties + vibelangSchemaFieldProperties: a field is mutableKey unless written readonly. */
export function fieldProps(cx: TypeContext, members: readonly ts.TypeElement[]): Prop[] {
  const { ts: t } = cx
  return members.map(m => {
    const at = span(m)
    if (!m.name || !t.isPropertySignature(m) || !m.type) {
      const value = member(cx.body ? "Never" : "Unknown", at, cx.body ? "never" : "unknown")
      return { key: m.name ? keyOf(cx, m.name) : { kind: "text", text: "\"\"" }, value }
    }
    let value = m.questionToken ? optionalSchema(cx, m.type, span(m.questionToken)) : schemaOf(cx, m.type)
    if (!writtenReadonly(cx, m)) value = call("mutableKey", span(m.name), value)
    return { key: keyOf(cx, m.name), value }
  })
}

/** vibelangSchemaFields: Schema.Struct({ fields }) of a body or object type spanning at. */
export function fieldsSchema(cx: TypeContext, members: readonly ts.TypeElement[], at: Span): Expr {
  const brace = skipTrivia(cx.text, at.pos)
  const object: Expr = { k: "obj", props: fieldProps(cx, members), pos: at.pos, end: at.end }
  return call("Struct", { pos: at.pos, end: Math.min(brace + 1, at.end) }, object)
}

// Tuples (vibelang_schema_tuple.go): fixed, optional and rest positions normalized as TypeScript's TupleNormalizer.
interface Position { typ: Typ; optional: boolean; rest: boolean; restNames: ts.EntityName[] }

function element(cx: TypeContext, node: ts.TypeNode): Position {
  const { ts: t } = cx
  if (t.isNamedTupleMember(node)) return { typ: node.type, optional: !!node.questionToken, rest: !!node.dotDotDotToken, restNames: [] }
  if (t.isOptionalTypeNode(node)) return { typ: node.type, optional: true, rest: false, restNames: [] }
  if (t.isRestTypeNode(node)) return { typ: node.type, optional: false, rest: true, restNames: [] }
  return { typ: node, optional: false, rest: false, restNames: [] }
}

function restElement(cx: TypeContext, node: ts.TypeNode | undefined): ts.TypeNode | undefined {
  const { ts: t } = cx
  if (!node) return undefined
  node = unparen(cx, node)
  if (t.isTypeOperatorNode(node) && node.operator === t.SyntaxKind.ReadonlyKeyword && t.isArrayTypeNode(node.type)) node = node.type
  if (t.isArrayTypeNode(node)) return node.elementType
  if (t.isTypeReferenceNode(node) && node.typeArguments?.length === 1) return node.typeArguments[0]
  return undefined
}

function literalRestTuple(cx: TypeContext, node: ts.TypeNode): ts.TupleTypeNode | undefined {
  const { ts: t } = cx
  node = unparen(cx, node)
  if (t.isTypeOperatorNode(node) && node.operator === t.SyntaxKind.ReadonlyKeyword) node = node.type
  return t.isTupleTypeNode(node) ? node : undefined
}

function hasArrayRest(cx: TypeContext, tuple: ts.TupleTypeNode): boolean {
  return tuple.elements.some(n => {
    const e = element(cx, n)
    if (!e.rest) return false
    const nested = literalRestTuple(cx, e.typ as ts.TypeNode)
    return !!restElement(cx, e.typ as ts.TypeNode) || !!nested && hasArrayRest(cx, nested)
  })
}

function grammarValid(cx: TypeContext, tuple: ts.TupleTypeNode): boolean {
  const { ts: t } = cx
  let seenOptional = false, seenRest = false
  for (const n of tuple.elements) {
    const e = element(cx, n)
    let arrayRest = false
    if (e.rest) {
      const nested = literalRestTuple(cx, e.typ as ts.TypeNode)
      if (restElement(cx, e.typ as ts.TypeNode)) arrayRest = true
      else if (nested) arrayRest = hasArrayRest(cx, nested)
      else break
    }
    if (arrayRest) { if (seenRest) return false; seenRest = true }
    else if (e.optional) { if (seenRest) return false; seenOptional = true }
    else if (!e.rest && seenOptional) return false
  }
  return !tuple.elements.some(n => t.isNamedTupleMember(n) && (n.dotDotDotToken && n.questionToken || t.isOptionalTypeNode(n.type) || t.isRestTypeNode(n.type)))
}

function flattenTyps(cx: TypeContext, types: readonly Typ[]): Typ {
  const flat: ts.TypeNode[] = []
  const add = (typ: Typ): void => {
    if ("undefinedAt" in typ) { flat.push(undefinedNode(cx, typ.undefinedAt)); return }
    if ("union" in typ) { typ.union.forEach(add); return }
    const node = unparen(cx, typ)
    if (cx.ts.isUnionTypeNode(node)) node.types.forEach(add)
    else flat.push(node)
  }
  types.forEach(add)
  if (flat.length === 1) return flat[0]
  const first = types[0]
  const at = "undefinedAt" in first ? first.undefinedAt : first
  return { union: flat, pos: at.pos, end: at.end }
}

/** A synthesized `undefined` keyword type at a span: a factory node with the span's range. */
function undefinedNode(cx: TypeContext, at: Span): ts.TypeNode {
  const node = cx.ts.factory.createKeywordTypeNode(cx.ts.SyntaxKind.UndefinedKeyword)
  return cx.ts.setTextRange(node, at)
}

const withUndefined = (cx: TypeContext, typ: Typ): Typ => {
  const at = "undefinedAt" in typ ? typ.undefinedAt : { pos: typ.pos, end: typ.end }
  return flattenTyps(cx, [typ, { undefinedAt: at }])
}

function positionsOf(cx: TypeContext, tuple: ts.TupleTypeNode): Position[] | "invalid" | "unsupported" {
  if (!grammarValid(cx, tuple)) return "invalid"
  const positions: Position[] = []
  for (const n of tuple.elements) {
    const e = element(cx, n)
    if (e.rest) {
      const nested = literalRestTuple(cx, e.typ as ts.TypeNode)
      if (nested) {
        const expanded = positionsOf(cx, nested)
        if (typeof expanded === "string") return expanded
        positions.push(...expanded)
        continue
      }
      const original = unparen(cx, e.typ as ts.TypeNode)
      if (cx.ts.isTypeReferenceNode(original) && original.typeArguments?.length === 1) e.restNames.push(original.typeName)
      const repeated = restElement(cx, e.typ as ts.TypeNode)
      if (!repeated) return "unsupported"
      e.typ = repeated
    }
    positions.push(e)
  }
  let lastRequired = -1, firstRest = -1, lastOptionalOrRest = -1
  positions.forEach((e, i) => {
    if (!e.optional && !e.rest) lastRequired = i
    if (e.rest && firstRest < 0) firstRest = i
    if (e.optional || e.rest) lastOptionalOrRest = i
  })
  for (let i = 0; i < lastRequired; i++) {
    if (positions[i].optional) { positions[i].typ = withUndefined(cx, positions[i].typ); positions[i].optional = false }
  }
  if (firstRest >= 0 && firstRest < lastOptionalOrRest) {
    const merged = positions.slice(firstRest, lastOptionalOrRest + 1)
    const typ = flattenTyps(cx, merged.map(e => e.optional ? withUndefined(cx, e.typ) : e.typ))
    positions.splice(firstRest, merged.length, { typ, rest: true, optional: false, restNames: merged.flatMap(e => e.restNames) })
  }
  return positions
}

function tupleSchema(cx: TypeContext, tuple: ts.TupleTypeNode): Expr {
  const at = span(tuple)
  const positions = positionsOf(cx, tuple)
  if (positions === "invalid") return member("Unknown", at)
  if (positions === "unsupported") return member("Unknown", at, "unknown")
  const fixed: Expr[] = [], rest: Expr[] = []
  let inRest = false
  for (const p of positions) {
    inRest ||= p.rest
    const typSpan = "undefinedAt" in p.typ ? p.typ.undefinedAt : { pos: p.typ.pos, end: p.typ.end }
    const value = p.optional ? optionalSchema(cx, p.typ, typSpan) : schemaOfTyp(cx, p.typ)
    for (const name of p.restNames) {
      const id = cx.ts.isIdentifier(name) ? name.text : undefined
      addRef(value, { arity: 1, name: refName(cx, name), legacy: id === "Array" || id === "ReadonlyArray" })
    }
    ;(inRest ? rest : fixed).push(value)
  }
  let result = call("Tuple", at, { k: "arr", items: fixed, pos: at.pos, end: at.end })
  if (inRest) result = call("TupleWithRest", at, result, { k: "arr", items: rest, pos: at.pos, end: at.end })
  return result
}
