// Services as the effect stage reads them (vibelangmapper declarations.go isServiceClass, service_shape.go,
// forms_resolve.go formsIsServiceClass). The service pack runs first and lowers `service Count { n: number }` to
// `interface Count { n: number; … } abstract class Count extends $service<Count>("…") {}`, so a service class is an
// abstract class whose base is the $service (or, with a default, $reference) helper of its own name, and its
// members are the merged interface's. A service of any shape, `service Search: SearchApi`, has the helper of its
// shape: `$service<Search, SearchApi>(…)` or `$reference<SearchApi>(…)`.
import type { ts } from "vibelang-lang-mapper"
import type { Resolver } from "./resolve.ts"
import { nameChain, propertyName, skipParens } from "./resolve.ts"

interface Base { helper: "$service" | "$reference"; args: readonly ts.TypeNode[] }

/** The service helper call that class extends, if any. */
function serviceBase(r: Resolver, cls: ts.ClassDeclaration): Base | undefined {
  const t = r.t
  const extendsClause = cls.heritageClauses?.find(h => h.token === t.SyntaxKind.ExtendsKeyword)
  const base = extendsClause?.types[0]
  if (!base || base.typeArguments) return undefined
  const call = base.expression
  if (!t.isCallExpression(call) || !t.isIdentifier(call.expression)) return undefined
  const callee = call.expression.text
  for (const helper of ["$service", "$reference"] as const) {
    if (callee === (r.p.names.imports.get(helper) ?? helper)) return { helper, args: call.typeArguments ?? [] }
  }
  return undefined
}

const hasModifier = (t: typeof ts, node: ts.Node, kind: ts.SyntaxKind): boolean =>
  !!(t.canHaveModifiers(node) && t.getModifiers(node)?.some(m => m.kind === kind))

const ownName = (t: typeof ts, type: ts.TypeNode | undefined, name: string): boolean =>
  !!type && t.isTypeReferenceNode(type) && t.isIdentifier(type.typeName) && type.typeName.text === name && !type.typeArguments

/** formsIsServiceClass: a service declaration, an abstract class of its own service key. */
export function isServiceClass(r: Resolver, node: ts.Node | undefined): node is ts.ClassDeclaration {
  const t = r.t
  if (!node || !t.isClassDeclaration(node) || !node.name || node.typeParameters) return false
  if (!hasModifier(t, node, t.SyntaxKind.AbstractKeyword) || node.heritageClauses?.some(h => h.token === t.SyntaxKind.ImplementsKeyword)) return false
  const base = serviceBase(r, node)
  return !!base && base.args.length === 1 && ownName(t, base.args[0], node.name.text)
}

/** serviceShapeOf: the written shape of a service of any shape. */
export function serviceShapeOf(r: Resolver, node: ts.Node | undefined): ts.TypeNode | undefined {
  const t = r.t
  if (!node || !t.isClassDeclaration(node) || !node.name) return undefined
  const base = serviceBase(r, node)
  if (!base) return undefined
  if (base.helper === "$service") return base.args.length === 2 && ownName(t, base.args[0], node.name.text) ? base.args[1] : undefined
  return base.args.length === 1 && !ownName(t, base.args[0], node.name.text) ? base.args[0] : undefined
}

export const isServiceShapeClass = (r: Resolver, node: ts.Node | undefined): boolean => serviceShapeOf(r, node) !== undefined

const isStatic = (t: typeof ts, m: ts.Node): boolean => hasModifier(t, m, t.SyntaxKind.StaticKeyword)

/** The interface a lowered service's members moved to: the same-named interface just before the class. */
function serviceInterface(r: Resolver, cls: ts.ClassDeclaration): ts.InterfaceDeclaration | undefined {
  const t = r.t
  const statements = (cls.parent as ts.Node & { statements?: readonly ts.Statement[] }).statements ?? []
  const i = statements.indexOf(cls)
  const previous = i > 0 ? statements[i - 1] : undefined
  return previous && t.isInterfaceDeclaration(previous) && previous.name.text === cls.name?.text ? previous : undefined
}

/** formsClassMember: class's instance member named name (a service's, from its interface). */
export function classMember(r: Resolver, cls: ts.ClassDeclaration, name: string): ts.Node | undefined {
  const t = r.t
  for (const m of cls.members) if (propertyName(t, m) === name && !isStatic(t, m)) return m
  if (!isServiceClass(r, cls)) return undefined
  return serviceInterface(r, cls)?.members.find(m => propertyName(t, m) === name)
}

/** formsShapeMember: the member named name of a written object type. */
export function shapeMember(r: Resolver, shape: ts.TypeLiteralNode | ts.InterfaceDeclaration, name: string): ts.TypeElement | undefined {
  return shape.members.find(m => propertyName(r.t, m) === name)
}

/** formsServiceShape: the shape of `class K extends Context.Service<K, Shape>()("K") {}`. */
export function serviceShape(r: Resolver, cls: ts.ClassDeclaration): ts.TypeNode | undefined {
  const t = r.t
  const base = cls.heritageClauses?.find(h => h.token === t.SyntaxKind.ExtendsKeyword)?.types[0]
  if (!base) return undefined
  const outer = skipParens(t, base.expression)
  if (!t.isCallExpression(outer)) return undefined
  const inner = skipParens(t, outer.expression)
  if (!t.isCallExpression(inner) || inner.typeArguments?.length !== 2) return undefined
  const named = nameChain(t, inner.expression)
  const last = named?.chain.at(-1)
  return last === "Service" || last === "Tag" ? inner.typeArguments[1] : undefined
}

/** The services this file declares at top level, by name (project.go p.services). */
export function declaredServices(r: Resolver): ReadonlyMap<string, ts.ClassDeclaration> {
  const out = new Map<string, ts.ClassDeclaration>()
  for (const s of r.p.file.statements) if (r.t.isClassDeclaration(s) && s.name && (isServiceClass(r, s) || isServiceShapeClass(r, s))) out.set(s.name.text, s)
  return out
}

export { hasModifier, isStatic }
