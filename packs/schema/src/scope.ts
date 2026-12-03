// Lexical facts the schema lowering reads from the host parse (ctx.ast, pack keywords blanked): which names a
// scope declares (vibelangmapper.schemaNameBinding), whether the file declares a prelude name (names.declared),
// and the statement list each declaration stands in (the parser's written-companion rule, VIP-15 foldkit-9).
import type ts from "typescript"

/** A schema declaration as scope lookups see it: it declares a known schema value. */
export interface Declared { readonly name: string; readonly start: number }

export interface Binding { readonly known: boolean; readonly found: boolean }

const STRUCT = new Set(["Struct", "TaggedUnion", "TaggedStruct", "Array", "Tuple", "Record", "Union", "Literal", "Literals", "optional", "mutableKey", "mutable"])
const VALUE = new Set(["String", "Number", "Boolean", "BigInt", "Symbol", "Undefined", "Unknown", "Any", "Never", "ObjectKeyword", "Void", "Null", "DateTimeUtc"])

export class Scopes {
  private readonly t: typeof ts
  private readonly file: ts.SourceFile
  private readonly decls: readonly Declared[]
  private declaredNames?: Set<string>

  constructor(t: typeof ts, file: ts.SourceFile, decls: readonly Declared[]) {
    this.t = t
    this.file = file
    this.decls = decls
  }

  /** The innermost node of the parse whose range holds at. */
  nodeAt(at: number): ts.Node {
    let node: ts.Node = this.file
    for (;;) {
      const child: ts.Node | undefined = this.t.forEachChild(node, c => c.pos <= at && at < c.end ? c : undefined)
      if (!child) return node
      node = child
    }
  }

  /** The node whose statement list holds a statement at at: a source file, block, module block or case block. */
  ownerAt(at: number): ts.Node { return this.owner(this.nodeAt(at)) }

  owner(node: ts.Node): ts.Node {
    const t = this.t
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      if (t.isSourceFile(n) || t.isBlock(n) || t.isModuleBlock(n) || t.isCaseBlock(n)) return n
    }
    return this.file
  }

  /** schemaNameBinding for a reference in the declaration that starts at at. */
  lookup(at: number, name: string): Binding {
    const t = this.t
    const matches: { pos: number; known?: boolean }[] = []
    for (let scope: ts.Node | undefined = this.nodeAt(at); scope; scope = scope.parent) {
      if (t.isFunctionLike(scope) && scope.parameters.some(p => t.isIdentifier(p.name) && p.name.text === name)) return { known: false, found: true }
      if (!t.isSourceFile(scope) && !t.isBlock(scope) && !t.isModuleBlock(scope)) continue
      for (const d of this.decls) if (d.name === name && this.ownerAt(d.start) === scope) matches.push({ pos: d.start, known: true })
      const visit = (n: ts.Node): void => {
        if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === name) {
          matches.push({ pos: n.pos, known: explicitSchemaValue(t, n.initializer) || annotatedSchemaValue(t, n.type) })
          return
        }
        const named = (n as { name?: ts.Node }).name
        if (named && t.isIdentifier(named) && named.text === name) matches.push({ pos: n.pos })
        if (t.isFunctionLike(n) || t.isClassLike(n) || t.isBlock(n) || t.isModuleDeclaration(n)) return
        t.forEachChild(n, visit)
      }
      t.forEachChild(scope, visit)
      if (matches.length) {
        matches.sort((a, b) => a.pos - b.pos)
        let known = false
        for (const m of matches) if (m.known !== undefined) known = m.known
        return { known, found: true }
      }
    }
    return { known: false, found: false }
  }

  /** Whether some declaration of the file, at any depth, declares name (the prelude name then needs an alias). */
  declares(name: string): boolean {
    if (!this.declaredNames) {
      const t = this.t, names = new Set(this.decls.map(d => d.name))
      const visit = (n: ts.Node): void => {
        const parent = n.parent as ts.Node & { name?: ts.Node }
        if (t.isIdentifier(n) && parent && parent.name === n && !t.isShorthandPropertyAssignment(parent) &&
          !t.isPropertyAccessExpression(parent) && !t.isQualifiedName(parent) && !t.isJsxAttribute(parent)) names.add(n.text)
        t.forEachChild(n, visit)
      }
      visit(this.file)
      this.declaredNames = names
    }
    return this.declaredNames.has(name)
  }

  /** Names with a written `type N = typeof N.Type` in the statement list of owner, counted. */
  writtenTypes(owner: ts.Node): Map<string, number> {
    const t = this.t, counts = new Map<string, number>()
    const statements = t.isCaseBlock(owner) ? owner.clauses.flatMap(c => [...c.statements]) :
      t.isSourceFile(owner) || t.isBlock(owner) || t.isModuleBlock(owner) ? owner.statements : []
    for (const s of statements) {
      if (!t.isTypeAliasDeclaration(s) || s.typeParameters || !t.isTypeQueryNode(s.type) || s.type.typeArguments) continue
      const q = s.type.exprName
      if (t.isQualifiedName(q) && t.isIdentifier(q.left) && q.left.text === s.name.text && q.right.text === "Type") counts.set(s.name.text, (counts.get(s.name.text) ?? 0) + 1)
    }
    return counts
  }
}

/** explicitSchemaValue: a constant written as a Schema constructor call or a Schema constant. */
function explicitSchemaValue(t: typeof ts, node: ts.Expression | undefined): boolean {
  if (!node) return false
  const isCall = t.isCallExpression(node)
  const target = isCall ? node.expression : node
  if (!t.isPropertyAccessExpression(target) || !t.isIdentifier(target.expression) || target.expression.text !== "Schema") return false
  return (isCall ? STRUCT : VALUE).has(target.name.text)
}

/** annotatedSchemaValue: a constant annotated Schema.Schema, Schema.Top or Schema.Codec. */
function annotatedSchemaValue(t: typeof ts, node: ts.TypeNode | undefined): boolean {
  if (!node || !t.isTypeReferenceNode(node) || !t.isQualifiedName(node.typeName)) return false
  const q = node.typeName
  return t.isIdentifier(q.left) && q.left.text === "Schema" && ["Schema", "Top", "Codec"].includes(q.right.text)
}
