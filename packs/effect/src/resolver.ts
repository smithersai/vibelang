// Lexical bindings from syntax alone (vibelangmapper forms_resolve.go binding, type_bindings.go): which declaration
// a name means where it stands, for the forms that depend on it (Effect types, join operands, fork).
import type { ts } from "vibelang-lang-mapper"

type Named = ts.Node & { name?: ts.Node }

const nameText = (node: ts.Node | undefined): string | undefined =>
  node && (node as ts.Identifier).escapedText !== undefined ? (node as ts.Identifier).text : undefined

/** A function-like, class-like or class static block: a scope the walks do not cross. */
export function isBoundary(t: typeof ts, node: ts.Node): boolean {
  return t.isFunctionLike(node) || t.isClassLike(node) || t.isClassStaticBlockDeclaration(node)
}

/** decl when the binding name (an identifier or a pattern) binds name. */
export function bindingDeclares(t: typeof ts, binding: ts.Node | undefined, name: string, decl: ts.Node): ts.Node | undefined {
  if (!binding) return undefined
  if (t.isIdentifier(binding)) return binding.text === name ? decl : undefined
  let found: ts.Node | undefined
  t.forEachChild(binding, child => {
    if (!found && t.isBindingElement(child)) found = bindingDeclares(t, child.name, name, child)
    return found !== undefined
  })
  return found
}

export function statementDeclares(t: typeof ts, s: ts.Node, name: string): ts.Node | undefined {
  if (t.isVariableStatement(s)) {
    for (const v of s.declarationList.declarations) {
      const d = bindingDeclares(t, v.name, name, v)
      if (d) return d
    }
  } else if (t.isFunctionDeclaration(s) || t.isClassDeclaration(s) || t.isEnumDeclaration(s) || t.isModuleDeclaration(s)) {
    if (s.name && t.isIdentifier(s.name) && s.name.text === name) return s
  }
  return undefined
}

export function importDeclares(t: typeof ts, s: ts.ImportDeclaration, name: string): ts.Node | undefined {
  const clause = s.importClause
  if (!clause) return undefined
  if (clause.name?.text === name) return clause
  const bindings = clause.namedBindings
  if (!bindings) return undefined
  if (t.isNamespaceImport(bindings)) return bindings.name.text === name ? bindings : undefined
  return bindings.elements.find(e => e.name.text === name)
}

function hoistedVar(t: typeof ts, body: ts.Node, name: string): ts.Node | undefined {
  let found: ts.Node | undefined
  const visit = (n: ts.Node): boolean => {
    if (found || isBoundary(t, n)) return false
    if (t.isVariableDeclarationList(n) && !(n.flags & (t.NodeFlags.Let | t.NodeFlags.Const | t.NodeFlags.Using))) {
      for (const v of n.declarations) {
        const d = bindingDeclares(t, v.name, name, v)
        if (d) { found = d; return true }
      }
    }
    return !!t.forEachChild(n, visit)
  }
  t.forEachChild(body, visit)
  return found
}

/** The declaration of name that scope introduces. */
export function declaredIn(t: typeof ts, scope: ts.Node, name: string): ts.Node | undefined {
  if (t.isSourceFile(scope)) {
    for (const s of scope.statements) {
      const d = statementDeclares(t, s, name) ?? (t.isImportDeclaration(s) ? importDeclares(t, s, name) : undefined)
      if (d) return d
    }
  } else if (t.isBlock(scope) || t.isModuleBlock(scope) || t.isCaseClause(scope) || t.isDefaultClause(scope)) {
    for (const s of scope.statements) {
      const d = statementDeclares(t, s, name)
      if (d) return d
    }
  } else if (t.isFunctionLike(scope)) {
    for (const parameter of scope.parameters) {
      const d = bindingDeclares(t, parameter.name, name, parameter)
      if (d) return d
    }
    if (t.isFunctionExpression(scope) && scope.name?.text === name) return scope
    const body = (scope as ts.FunctionLikeDeclaration).body
    if (body && t.isBlock(body)) return hoistedVar(t, body, name)
  } else if (t.isCatchClause(scope)) {
    const v = scope.variableDeclaration
    if (v) return bindingDeclares(t, v.name, name, v)
  } else if (t.isForStatement(scope) || t.isForInStatement(scope) || t.isForOfStatement(scope)) {
    const init = scope.initializer
    if (init && t.isVariableDeclarationList(init)) {
      for (const v of init.declarations) {
        const d = bindingDeclares(t, v.name, name, v)
        if (d) return d
      }
    }
  } else if (t.isClassExpression(scope)) {
    if (scope.name?.text === name) return scope
  }
  return undefined
}

/** The declaration that binds name where id stands, or undefined when no scope of the file binds it. */
export function binding(t: typeof ts, id: ts.Node, name: string): ts.Node | undefined {
  for (let n = id.parent; n; n = n.parent) {
    const d = declaredIn(t, n, name)
    if (d) return d
  }
  return undefined
}

/** The type-meaning declaration of name where id stands: a type parameter, alias, interface, class, enum, module or import. */
export function typeBinding(t: typeof ts, id: ts.Node, name: string): ts.Node | undefined {
  for (let scope = id.parent; scope; scope = scope.parent) {
    if (t.isFunctionLike(scope) || t.isClassLike(scope) || t.isTypeAliasDeclaration(scope) || t.isInterfaceDeclaration(scope)) {
      const parameters = (scope as ts.DeclarationWithTypeParameterChildren).typeParameters
      for (const parameter of parameters ?? []) if (parameter.name.text === name) return parameter
    }
    let statements: readonly ts.Statement[] = []
    if (t.isSourceFile(scope) || t.isBlock(scope) || t.isModuleBlock(scope)) statements = scope.statements
    else if (t.isCaseBlock(scope)) statements = scope.clauses.flatMap(c => [...c.statements])
    for (const s of statements) {
      if ((t.isTypeAliasDeclaration(s) || t.isInterfaceDeclaration(s) || t.isClassDeclaration(s) || t.isEnumDeclaration(s) ||
        t.isModuleDeclaration(s)) && nameText((s as Named).name) === name) return s
      if (t.isImportDeclaration(s)) {
        const d = importDeclares(t, s, name)
        if (d) return d
      }
    }
  }
  return undefined
}

/** The module specifier of the import that holds decl, or "". */
export function moduleSpecifier(t: typeof ts, decl: ts.Node): string {
  for (let n: ts.Node | undefined = decl; n; n = n.parent) {
    if (t.isImportDeclaration(n)) return t.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : ""
  }
  return ""
}

/** Parentheses and type operators unwrapped. */
export function unwrapType(t: typeof ts, node: ts.TypeNode | undefined): ts.TypeNode | undefined {
  while (node) {
    if (t.isParenthesizedTypeNode(node)) node = node.type
    else if (t.isTypeOperatorNode(node)) node = node.type
    else return node
  }
  return node
}
