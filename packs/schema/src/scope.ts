// Lexical facts from the host parse (ctx.ast): name bindings around a schema, declared names, written companions.
import type ts from "typescript"

export interface Binding { readonly known: boolean; readonly found: boolean }

const CALLS = "Struct TaggedUnion TaggedStruct Array Tuple Record Union Literal Literals optional mutableKey mutable".split(" ")
const VALUES = "String Number Boolean BigInt Symbol Undefined Unknown Any Never ObjectKeyword Void Null DateTimeUtc".split(" ")

export class Scopes {
  private names?: Set<string>
  private readonly t: typeof ts
  private readonly file: ts.SourceFile
  private readonly decls: readonly { name: string; start: number }[]
  constructor(t: typeof ts, file: ts.SourceFile, decls: readonly { name: string; start: number }[]) { this.t = t; this.file = file; this.decls = decls }

  nodeAt(at: number): ts.Node {
    for (let node: ts.Node = this.file; ;) {
      const child: ts.Node | undefined = this.t.forEachChild(node, c => c.pos <= at && at < c.end ? c : undefined)
      if (!child) return node
      node = child
    }
  }

  ownerAt(at: number): ts.Node {
    const t = this.t
    let n: ts.Node | undefined = this.nodeAt(at)
    while (n && !(t.isSourceFile(n) || t.isBlock(n) || t.isModuleBlock(n) || t.isCaseBlock(n))) n = n.parent
    return n ?? this.file
  }

  /** schemaNameBinding for a reference in the declaration at at: the last declaration of name in the nearest scope. */
  lookup(at: number, name: string): Binding {
    const t = this.t
    for (let scope: ts.Node | undefined = this.nodeAt(at); scope; scope = scope.parent) {
      if (t.isFunctionLike(scope) && scope.parameters.some(p => t.isIdentifier(p.name) && p.name.text === name)) return { known: false, found: true }
      if (!t.isSourceFile(scope) && !t.isBlock(scope) && !t.isModuleBlock(scope)) continue
      const matches: [number, boolean?][] = this.decls.filter(d => d.name === name && this.ownerAt(d.start) === scope).map(d => [d.start, true])
      const visit = (n: ts.Node): void => {
        if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === name) { matches.push([n.pos, schemaValue(t, n)]); return }
        const named = (n as { name?: ts.Node }).name
        if (named && t.isIdentifier(named) && named.text === name) matches.push([n.pos])
        if (!t.isFunctionLike(n) && !t.isClassLike(n) && !t.isBlock(n) && !t.isModuleDeclaration(n)) t.forEachChild(n, visit)
      }
      t.forEachChild(scope, visit)
      if (matches.length) return { found: true, known: matches.sort((a, b) => a[0] - b[0]).reduce((k, m) => m[1] ?? k, false) }
    }
    return { known: false, found: false }
  }

  declares(name: string): boolean {
    const t = this.t
    if (!this.names) {
      const names = this.names = new Set(this.decls.map(d => d.name))
      const visit = (n: ts.Node): void => {
        const p = n.parent as ts.Node & { name?: ts.Node }
        if (t.isIdentifier(n) && p?.name === n && !t.isShorthandPropertyAssignment(p) && !t.isPropertyAccessExpression(p) && !t.isQualifiedName(p) && !t.isJsxAttribute(p)) names.add(n.text)
        t.forEachChild(n, visit)
      }
      visit(this.file)
    }
    return this.names.has(name)
  }

  writtenTypes(owner: ts.Node): Map<string, number> {
    const t = this.t, counts = new Map<string, number>()
    const statements = t.isCaseBlock(owner) ? owner.clauses.flatMap(c => [...c.statements]) : (owner as ts.Node & { statements?: readonly ts.Statement[] }).statements ?? []
    for (const s of statements) {
      if (!t.isTypeAliasDeclaration(s) || s.typeParameters || !t.isTypeQueryNode(s.type) || s.type.typeArguments) continue
      const q = s.type.exprName
      if (t.isQualifiedName(q) && t.isIdentifier(q.left) && q.left.text === s.name.text && q.right.text === "Type") counts.set(s.name.text, (counts.get(s.name.text) ?? 0) + 1)
    }
    return counts
  }
}

function schemaValue(t: typeof ts, d: ts.VariableDeclaration): boolean {
  const init = d.initializer, target = init && t.isCallExpression(init) ? init.expression : init
  if (target && t.isPropertyAccessExpression(target) && t.isIdentifier(target.expression) && target.expression.text === "Schema" &&
    (init !== target ? CALLS : VALUES).includes(target.name.text)) return true
  const ty = d.type
  return !!ty && t.isTypeReferenceNode(ty) && t.isQualifiedName(ty.typeName) && t.isIdentifier(ty.typeName.left) && ty.typeName.left.text === "Schema" &&
    ["Schema", "Top", "Codec"].includes(ty.typeName.right.text)
}
