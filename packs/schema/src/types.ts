// A written type to its schema (VIP-15, VIP-44): vibelangSchemaOf, fields, optionals, tuples, library references.
import type ts from "typescript"
import { addRef, call, calleeAnchor, isCallOf, member, skipTrivia, type Expr, type Key, type Prop, type Ref, type Span } from "./ir.ts"

let t: typeof ts, text: string, body: boolean
export function typed<T>(module: typeof ts, node: ts.Node, inBody: boolean, fn: () => T): T {
  const saved = [t, text, body] as const
  ;[t, text, body] = [module, node.getSourceFile().text, inBody]
  try { return fn() } finally { [t, text, body] = saved }
}

type Typ = ts.TypeNode
const union = (types: readonly ts.TypeNode[], at: Span): Typ => t.setTextRange(t.factory.createUnionTypeNode(types), at)

const span = (n: Span): Span => ({ pos: n.pos, end: n.end })
const startOf = (n: ts.Node): number => Math.min(skipTrivia(text, n.pos), n.end)
const src = (n: ts.Node, check: boolean): Expr => ({ k: "src", pos: startOf(n), end: n.end, check })
const unparen = (n: ts.TypeNode): ts.TypeNode => t.isParenthesizedTypeNode(n) ? unparen(n.type) : n
const isReadonly = (n: ts.TypeNode): n is ts.TypeOperatorNode => t.isTypeOperatorNode(n) && n.operator === t.SyntaxKind.ReadonlyKeyword
const idOf = (n: ts.EntityName): string | undefined => t.isIdentifier(n) ? n.text : undefined

function unionMembers(n: ts.TypeNode, out: ts.TypeNode[] = []): ts.TypeNode[] {
  n = unparen(n)
  if (t.isUnionTypeNode(n)) for (const m of n.types) unionMembers(m, out)
  else out.push(n)
  return out
}

const keyword = (kind: ts.SyntaxKind): string | undefined =>
  ["String", "Number", "Boolean", "BigInt", "Symbol", "Undefined"].find(k => t.SyntaxKind[`${k}Keyword` as "StringKeyword"] === kind)

export function schemaOf(typ: Typ): Expr {
  const n = typ, K = t.SyntaxKind
  if (t.isParenthesizedTypeNode(n)) return schemaOf(n.type)
  const kw = keyword(n.kind)
  if (kw) return member(kw, calleeAnchor(text, n))
  if (t.isLiteralTypeNode(n)) return n.literal.kind === K.NullKeyword ? member("Null", calleeAnchor(text, n)) : call("Literal", span(n), src(n.literal, false))
  if (t.isUnionTypeNode(n)) return unionSchema(unionMembers(n), n)
  if (t.isArrayTypeNode(n)) return call("mutable", n, call("Array", n, schemaOf(n.elementType)))
  if (isReadonly(n) && t.isTupleTypeNode(n.type)) return tupleSchema(n.type)
  if (isReadonly(n) && t.isArrayTypeNode(n.type)) { const v = schemaOf(n.type); return isCallOf(v, "mutable") ? v.args[0] : v }
  if (t.isTupleTypeNode(n)) return call("mutable", n, tupleSchema(n))
  if (t.isTypeLiteralNode(n)) return fieldsSchema(n.members, n)
  return t.isTypeReferenceNode(n) && referenceSchema(n) || member("Unknown", span(n), "unknown")
}

function unionSchema(members: readonly ts.TypeNode[], at: Span): Expr {
  const literals = members.map(m => { const u = unparen(m); return t.isLiteralTypeNode(u) && u.literal.kind !== t.SyntaxKind.NullKeyword ? u.literal : undefined })
  const array = (items: Expr[]): Expr => ({ k: "arr", items, pos: at.pos, end: at.end })
  if (literals.every(l => l)) return call("Literals", at, array(literals.map(l => src(l as ts.Node, false))))
  return call("Union", at, array(members.map(schemaOf)))
}

const parts = (n: ts.EntityName): string[] => t.isQualifiedName(n) ? [...parts(n.left), n.right.text] : [n.text]
const ref = (name: ts.EntityName, arity: Ref["arity"], legacy: boolean, library?: Expr): Ref =>
  ({ arity, parts: parts(name), library, legacy })

function referenceSchema(n: ts.TypeReferenceNode): Expr | undefined {
  const args = n.typeArguments ?? [], name = n.typeName, id = idOf(name)
  const inner = args.length === 1 ? unparen(args[0]) : undefined
  if (inner && t.isTypeReferenceNode(inner) && inner.typeArguments?.length === 2) return readonlyRecord(name, inner.typeName, inner.typeArguments)
  if (!args.length) {
    // vibelangLibrarySchemaReference: the written name, or the library scalar it names when nothing shadows it.
    const last = parts(name).at(-1) as string
    const library: Expr | undefined = last === "Error" ? { k: "error", pos: name.pos, end: name.end } :
      ["Date", "URL", "RegExp", "Uint8Array"].includes(last) ? member(last, calleeAnchor(text, name)) : undefined
    const visible = src(name, true)
    addRef(visible, ref(name, 0, false, library))
    return visible
  }
  if (args.length === 1 && id !== "Readonly") {
    // vibelangArraySchemaReference: an array codec, or ReadonlySet for a library ReadonlySet.
    const element = schemaOf(args[0]), array = call("Array", name, element)
    const value = id === "Array" ? call("mutable", name, array) : array
    addRef(value, ref(name, 1, id === "Array" || id === "ReadonlyArray", call("ReadonlySet", name, element)))
    return value
  }
  if (args.length !== 2) return undefined
  const key = schemaOf(args[0]), mapped = schemaOf(args[1])
  const value = call("Record", name, key, call("mutableKey", args[1], mapped))
  addRef(value, ref(name, 2, id === "Record", call("ReadonlyMap", name, key, mapped)))
  return value
}

function readonlyRecord(outer: ts.EntityName, inner: ts.EntityName, args: readonly ts.TypeNode[]): Expr {
  const key = schemaOf(args[0]), value = schemaOf(args[1])
  const record = call("Record", inner, key, call("mutableKey", args[1], value))
  const innerId = idOf(inner), outerId = idOf(outer)
  addRef(record, ref(inner, 2, innerId === "Record", call("ReadonlyMap", inner, key, value)))
  const kind = outerId === "Array" ? 1 : outerId === "Readonly" && innerId === "Record" ? 4 : 2
  const legacy = (kind !== 2 || outerId === "ReadonlyArray") && (innerId === "Record" || kind !== 4 && innerId === "ReadonlyMap")
  const visible = kind === 1 ? call("mutable", outer, call("Array", outer, record)) : kind === 4 ? call("Record", outer, key, value) : call("Array", outer, record)
  addRef(visible, ref(outer, 1, legacy, call("ReadonlySet", outer, record)))
  return visible
}

export function optionalSchema(typ: Typ, anchor: Span): Expr {
  const members = unionMembers(typ), kept = members.filter(m => m.kind !== t.SyntaxKind.UndefinedKeyword)
  return call("optional", anchor, schemaOf(!kept.length || kept.length === members.length ? typ : kept.length === 1 ? kept[0] : union(kept, typ)))
}

/** A property key as written; `__proto__` becomes the computed `["__proto__"]` (decided detail 111). */
export function keyOf(name: ts.PropertyName): Key {
  const start = startOf(name), written = text.slice(start, name.end)
  // A computed key keeps its field's start, where the fork reports what the key cannot carry (EK9001).
  if (t.isComputedPropertyName(name)) return { kind: "src", start, end: name.end, field: startOf(name.parent) }
  if (!(t.isIdentifier(name) || t.isStringLiteral(name)) || name.text !== "__proto__") return { kind: "src", start, end: name.end }
  if (written !== "__proto__" && written.slice(1, -1) !== "__proto__") return { kind: "atom", start, end: name.end, text: "[\"__proto__\"]" }
  return { kind: "proto", start, end: name.end, quote: t.isIdentifier(name) }
}

export function fieldProps(members: readonly ts.TypeElement[]): Prop[] {
  return members.map((m): Prop => {
    if (!m.name || !t.isPropertySignature(m) || !m.type) {
      return { key: m.name ? keyOf(m.name) : { kind: "text", text: "\"\"" }, value: member(body ? "Never" : "Unknown", span(m), body ? "never" : "unknown") }
    }
    let value = m.questionToken ? optionalSchema(m.type, m.questionToken) : schemaOf(m.type)
    if (!m.modifiers?.some(x => x.kind === t.SyntaxKind.ReadonlyKeyword)) value = call("mutableKey", m.name, value)
    return { key: keyOf(m.name), value }
  })
}

export function fieldsSchema(members: readonly ts.TypeElement[], at: Span): Expr {
  const object: Expr = { k: "obj", props: fieldProps(members), pos: at.pos, end: at.end }
  return call("Struct", { pos: at.pos, end: Math.min(skipTrivia(text, at.pos) + 1, at.end) }, object)
}

// Tuples (vibelang_schema_tuple.go): positions normalized as TypeScript's TupleNormalizer.
interface Position { typ: Typ; optional: boolean; rest: boolean; names: ts.EntityName[] }

const element = (n: ts.TypeNode): Position => t.isNamedTupleMember(n) ? { typ: n.type, optional: !!n.questionToken, rest: !!n.dotDotDotToken, names: [] } :
  { typ: t.isOptionalTypeNode(n) || t.isRestTypeNode(n) ? n.type : n, optional: t.isOptionalTypeNode(n), rest: t.isRestTypeNode(n), names: [] }

function restElement(n: ts.TypeNode): ts.TypeNode | undefined {
  n = unparen(n)
  if (isReadonly(n) && t.isArrayTypeNode(n.type)) n = n.type
  return t.isArrayTypeNode(n) ? n.elementType : t.isTypeReferenceNode(n) && n.typeArguments?.length === 1 ? n.typeArguments[0] : undefined
}

function literalTuple(n: ts.TypeNode): ts.TupleTypeNode | undefined {
  n = unparen(n)
  if (isReadonly(n)) n = n.type
  return t.isTupleTypeNode(n) ? n : undefined
}

/** A rest of an array (or of a literal tuple holding one): true; any other rest: undefined; no rest: false. */
const arrayRest = (e: Position): boolean | undefined => !e.rest ? false : restElement(e.typ as ts.TypeNode) ? true :
  literalTuple(e.typ as ts.TypeNode)?.elements.some(n => arrayRest(element(n)))

function grammarValid(tuple: ts.TupleTypeNode): boolean {
  let optional = false, rest = false
  for (const e of tuple.elements.map(element)) {
    const array = arrayRest(e)
    if (array === undefined) break
    if (array ? rest : e.optional ? rest : !e.rest && optional) return false
    rest ||= array
    optional ||= e.optional
  }
  return !tuple.elements.some(n => t.isNamedTupleMember(n) && (n.dotDotDotToken && n.questionToken || t.isOptionalTypeNode(n.type) || t.isRestTypeNode(n.type)))
}

function flatten(types: readonly Typ[]): Typ {
  const flat = types.flatMap(typ => unionMembers(typ))
  return flat.length === 1 ? flat[0] : union(flat, types[0])
}

const withUndefined = (typ: Typ): Typ => flatten([typ, t.setTextRange(t.factory.createKeywordTypeNode(t.SyntaxKind.UndefinedKeyword), span(typ))])

function positionsOf(tuple: ts.TupleTypeNode): Position[] | "invalid" | "unsupported" {
  if (!grammarValid(tuple)) return "invalid"
  const ps: Position[] = []
  for (const e of tuple.elements.map(element)) {
    const nested = e.rest ? literalTuple(e.typ as ts.TypeNode) : undefined
    if (nested) {
      const expanded = positionsOf(nested)
      if (typeof expanded === "string") return expanded
      ps.push(...expanded)
      continue
    }
    if (e.rest) {
      const original = unparen(e.typ as ts.TypeNode), repeated = restElement(original)
      if (t.isTypeReferenceNode(original) && original.typeArguments?.length === 1) e.names.push(original.typeName)
      if (!repeated) return "unsupported"
      e.typ = repeated
    }
    ps.push(e)
  }
  const lastRequired = ps.findLastIndex(e => !e.optional && !e.rest), firstRest = ps.findIndex(e => e.rest), last = ps.findLastIndex(e => e.optional || e.rest)
  for (const e of ps.slice(0, Math.max(0, lastRequired))) if (e.optional) { e.typ = withUndefined(e.typ); e.optional = false }
  if (firstRest >= 0 && firstRest < last) {
    const merged = ps.slice(firstRest, last + 1)
    ps.splice(firstRest, merged.length, { typ: flatten(merged.map(e => e.optional ? withUndefined(e.typ) : e.typ)), rest: true, optional: false, names: merged.flatMap(e => e.names) })
  }
  return ps
}

function tupleSchema(tuple: ts.TupleTypeNode): Expr {
  const ps = positionsOf(tuple)
  if (typeof ps === "string") return member("Unknown", span(tuple), ps === "unsupported" ? "unknown" : undefined)
  const fixed: Expr[] = [], rest: Expr[] = []
  for (const p of ps) {
    const value = p.optional ? optionalSchema(p.typ, span(p.typ)) : schemaOf(p.typ)
    for (const name of p.names) addRef(value, ref(name, 1, idOf(name) === "Array" || idOf(name) === "ReadonlyArray"))
    ;(p.rest || rest.length ? rest : fixed).push(value)
  }
  const arr = (items: Expr[]): Expr => ({ k: "arr", items, pos: tuple.pos, end: tuple.end })
  const result = call("Tuple", tuple, arr(fixed))
  return rest.length || ps.some(p => p.rest) ? call("TupleWithRest", tuple, result, arr(rest)) : result
}
