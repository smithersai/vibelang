// What a workflow's body reaches (parser/vibelang_durable.go durableReached and finalizeDurableWorkflows): the
// names it calls as A(…), A.child(…) or A.to(…) that are free in the body's lexical scope. Tasks it calls
// directly go in the `() => [...]` thunk W.layer is built from; workflows, and names reached only through
// .child or .to, go in the untyped `others` thunk, so mutually recursive workflows type-check (no TS7022).
// Also the self-handoffs: W.to(…) in W's own body, which `$handoff` types from W's written parameters.
import type { ts } from "vibelang-lang-mapper"

export interface Reached { readonly tasks: string[]; readonly others: string[] }

function bindingNames(t: typeof ts, scope: Set<string>, name: ts.BindingName | undefined): void {
  if (!name) return
  if (t.isIdentifier(name)) scope.add(name.text)
  else for (const element of name.elements) if (t.isBindingElement(element)) bindingNames(t, scope, element.name)
}

/** `var` bindings of node, not inside nested functions (collectVarBindings). */
function varBindings(t: typeof ts, scope: Set<string>, node: ts.Node): void {
  const walk = (n: ts.Node): void => {
    if (t.isFunctionLike(n)) return
    if (t.isVariableDeclarationList(n) && !(n.flags & (t.NodeFlags.Let | t.NodeFlags.Const | t.NodeFlags.Using))) {
      for (const d of n.declarations) bindingNames(t, scope, d.name)
    }
    t.forEachChild(n, walk)
  }
  t.forEachChild(node, walk)
}

function statementBindings(t: typeof ts, scope: Set<string>, statements: readonly ts.Statement[]): void {
  for (const s of statements) {
    if (t.isVariableStatement(s)) for (const d of s.declarationList.declarations) bindingNames(t, scope, d.name)
    else if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name) scope.add(s.name.text)
  }
}

interface Use { readonly key: string; readonly member?: [string, string]; direct: boolean }

/** The names W's body calls, in first-use order, with whether one is ever called directly. */
function uses(t: typeof ts, body: ts.Block, name: string, params: readonly ts.ParameterDeclaration[]): Use[] {
  const root = new Set([name])
  for (const p of params) bindingNames(t, root, p.name)
  varBindings(t, root, body)
  const found = new Map<string, Use>()
  const walk = (node: ts.Node, scope: Set<string>): void => {
    let child = scope
    const clone = (): Set<string> => (child = new Set(scope))
    if (t.isBlock(node) || t.isCaseClause(node) || t.isDefaultClause(node)) statementBindings(t, clone(), node.statements)
    else if (t.isForStatement(node) && node.initializer && t.isVariableDeclarationList(node.initializer)) {
      clone(); for (const d of node.initializer.declarations) bindingNames(t, child, d.name)
    } else if ((t.isForInStatement(node) || t.isForOfStatement(node)) && t.isVariableDeclarationList(node.initializer)) {
      clone(); for (const d of node.initializer.declarations) bindingNames(t, child, d.name)
    } else if (t.isCatchClause(node)) { clone(); if (node.variableDeclaration) bindingNames(t, child, node.variableDeclaration.name) }
    else if (t.isFunctionDeclaration(node) || t.isFunctionExpression(node) || t.isArrowFunction(node) || t.isMethodDeclaration(node) ||
      t.isGetAccessor(node) || t.isSetAccessor(node) || t.isConstructorDeclaration(node)) {
      clone()
      if ((t.isFunctionExpression(node) || t.isFunctionDeclaration(node)) && node.name) child.add(node.name.text)
      for (const p of node.parameters) bindingNames(t, child, p.name)
      if (node.body) varBindings(t, child, node.body)
    } else if ((t.isClassDeclaration(node) || t.isClassExpression(node)) && node.name) clone().add(node.name.text)
    else if (t.isCallExpression(node)) {
      let callee: ts.Expression = node.expression, workflowOnly = false
      if (t.isPropertyAccessExpression(callee) && (callee.name.text === "child" || callee.name.text === "to")) { workflowOnly = true; callee = callee.expression }
      const base = t.isPropertyAccessExpression(callee) ? callee.expression : callee
      if (t.isIdentifier(base) && !scope.has(base.text)) {
        const member = base !== callee && t.isPropertyAccessExpression(callee) ? callee.name.text : undefined
        const key = member ? `${base.text}.${member}` : base.text
        const use = found.get(key) ?? { key, ...member ? { member: [base.text, member] as [string, string] } : {}, direct: false }
        found.set(key, use)
        if (!workflowOnly) use.direct = true
      }
    }
    t.forEachChild(node, c => walk(c, child))
  }
  walk(body, root)
  return [...found.values()]
}

/** Splits W's reached names into the task thunk and the others thunk (finalizeDurableWorkflows). */
export function reached(t: typeof ts, body: ts.Block, name: string, params: readonly ts.ParameterDeclaration[],
  namespaces: ReadonlySet<string>, tasks: ReadonlySet<string>, workflows: ReadonlySet<string>): Reached {
  const out: Reached = { tasks: [], others: [] }
  for (const use of uses(t, body, name, params)) {
    if (use.member && !namespaces.has(use.member[0])) continue
    if (!use.direct || workflows.has(use.key) && !tasks.has(use.key)) out.others.push(use.key)
    else out.tasks.push(use.key)
  }
  return out
}

/** The W.to(…) calls in W's body, skipping a function or class that declares its own W (durableSelfHandoffs). */
export function selfHandoffs(t: typeof ts, body: ts.Block, name: string): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if ((t.isFunctionLike(node) || t.isClassLike(node)) && (node as { name?: ts.Node }).name &&
      t.isIdentifier((node as { name: ts.Node }).name) && ((node as { name: ts.Identifier }).name.text === name)) return
    if (t.isCallExpression(node) && t.isPropertyAccessExpression(node.expression) && node.expression.name.text === "to" &&
      t.isIdentifier(node.expression.expression) && node.expression.expression.text === name) found.push(node)
    t.forEachChild(node, visit)
  }
  t.forEachChild(body, visit)
  return found
}
