// Boundary schemas of a task or workflow (parser/vibelang_durable.go durableSchemas, with the schema rules of
// parser vibelangSchemaOf and vibelangmapper schemaExpression): the schema text of a written TypeScript type.
// A type with no schema form is `Schema.Unknown`; the schema pack's checks (SC2109) report it, not this one.
import type { ts } from "vibelang-lang-mapper"

export interface SchemaContext {
  readonly t: typeof ts
  /** Source text of a node of the parsed type. */
  readonly text: (node: ts.Node) => string
  /** Names the file declares at top level: a declared `Date` is the user's, not the library's. */
  readonly declared: ReadonlySet<string>
  /** Local name of a prelude helper. */
  readonly helper: (name: string) => string
}

const KEYWORDS: Readonly<Record<string, string>> = { StringKeyword: "String", NumberKeyword: "Number", BooleanKeyword: "Boolean",
  BigIntKeyword: "BigInt", SymbolKeyword: "Symbol", UndefinedKeyword: "Undefined" }
const LIBRARY = new Set(["Date", "URL", "RegExp", "Uint8Array", "Error"])
const S = (member: string): string => `Schema.${member}`
const call = (member: string, ...args: string[]): string => `Schema.${member}(${args.join(", ")})`

/** The boundary schema of a durable type: never and void as well as the field types. */
export function boundarySchema(c: SchemaContext, type: ts.TypeNode): string {
  const K = c.t.SyntaxKind
  if (type.kind === K.NeverKeyword) return S("Never")
  if (type.kind === K.VoidKeyword) return S("Void")
  return schemaOf(c, type)
}

function unionMembers(c: SchemaContext, type: ts.TypeNode, out: ts.TypeNode[] = []): ts.TypeNode[] {
  while (c.t.isParenthesizedTypeNode(type)) type = type.type
  if (c.t.isUnionTypeNode(type)) for (const member of type.types) unionMembers(c, member, out)
  else out.push(type)
  return out
}

function literal(c: SchemaContext, type: ts.TypeNode): string | undefined {
  while (c.t.isParenthesizedTypeNode(type)) type = type.type
  return c.t.isLiteralTypeNode(type) && type.literal.kind !== c.t.SyntaxKind.NullKeyword ? c.text(type.literal) : undefined
}

export function schemaOf(c: SchemaContext, type: ts.TypeNode): string {
  const t = c.t, K = t.SyntaxKind
  if (t.isParenthesizedTypeNode(type)) return schemaOf(c, type.type)
  const keyword = KEYWORDS[K[type.kind]]
  if (keyword) return S(keyword)
  if (t.isLiteralTypeNode(type)) return type.literal.kind === K.NullKeyword ? S("Null") : call("Literal", c.text(type.literal))
  if (t.isUnionTypeNode(type)) {
    const members = unionMembers(c, type), literals = members.map(m => literal(c, m))
    if (literals.every(l => l !== undefined)) return call("Literals", `[${literals.join(", ")}]`)
    return call("Union", `[${members.map(m => schemaOf(c, m)).join(", ")}]`)
  }
  if (t.isArrayTypeNode(type)) return call("mutable", call("Array", schemaOf(c, type.elementType)))
  if (t.isTypeOperatorNode(type) && type.operator === K.ReadonlyKeyword) {
    if (t.isArrayTypeNode(type.type)) return call("Array", schemaOf(c, type.type.elementType))
    if (t.isTupleTypeNode(type.type)) return tuple(c, type.type) ?? S("Unknown")
  }
  if (t.isTupleTypeNode(type)) { const value = tuple(c, type); return value ? call("mutable", value) : S("Unknown") }
  if (t.isTypeLiteralNode(type)) return struct(c, type.members)
  if (t.isTypeReferenceNode(type)) return reference(c, type)
  return S("Unknown")
}

/** A tuple of fixed, required elements; optional and rest elements have no schema here. */
function tuple(c: SchemaContext, type: ts.TupleTypeNode): string | undefined {
  const elements: string[] = []
  for (const element of type.elements) {
    if (c.t.isOptionalTypeNode(element) || c.t.isRestTypeNode(element) || c.t.isNamedTupleMember(element) && (element.questionToken || element.dotDotDotToken)) return undefined
    elements.push(schemaOf(c, c.t.isNamedTupleMember(element) ? element.type : element))
  }
  return call("Tuple", `[${elements.join(", ")}]`)
}

function struct(c: SchemaContext, members: readonly ts.TypeElement[]): string {
  const t = c.t
  const fields = members.map(member => {
    if (!t.isPropertySignature(member) || !member.type) return undefined
    const readonly = member.modifiers?.some(m => m.kind === t.SyntaxKind.ReadonlyKeyword)
    let value = schemaOf(c, member.type)
    if (member.questionToken) value = call("optional", value)
    return `${c.text(member.name)}: ${readonly ? value : call("mutableKey", value)}`
  })
  if (fields.some(f => f === undefined)) return S("Unknown")
  return call("Struct", fields.length ? `{ ${fields.join(", ")} }` : "{}")
}

function reference(c: SchemaContext, type: ts.TypeReferenceNode): string {
  const t = c.t, args = type.typeArguments ?? [], name = c.text(type.typeName)
  const plain = t.isIdentifier(type.typeName) ? type.typeName.text : ""
  if (!args.length) {
    if (LIBRARY.has(plain) && !c.declared.has(plain)) {
      return plain === "Error" ? `${call("Defect")}.pipe(${call("refine", c.helper("$isError"))})` : S(plain)
    }
    return name
  }
  if (args.length === 1 && (plain === "Array" || plain === "ReadonlyArray")) {
    const value = call("Array", schemaOf(c, args[0]))
    return plain === "Array" ? call("mutable", value) : value
  }
  if (args.length === 1 && plain === "Readonly") {
    const inner = args[0]
    if (t.isTypeReferenceNode(inner) && inner.typeArguments?.length === 2 && t.isIdentifier(inner.typeName) && inner.typeName.text === "Record") {
      return call("Record", schemaOf(c, inner.typeArguments[0]), schemaOf(c, inner.typeArguments[1]))
    }
  }
  if (args.length === 1 && plain === "ReadonlySet" && !c.declared.has(plain)) return call("ReadonlySet", schemaOf(c, args[0]))
  if (args.length === 2 && plain === "ReadonlyMap" && !c.declared.has(plain)) return call("ReadonlyMap", schemaOf(c, args[0]), schemaOf(c, args[1]))
  if (args.length === 2 && plain === "Record") return call("Record", schemaOf(c, args[0]), call("mutableKey", schemaOf(c, args[1])))
  return S("Unknown")
}
