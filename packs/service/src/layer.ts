// The retired `layer Name: Service { members }` declaration (EK2121, reported by the check hook's owner), lowered as
// vibelangmapper.layerDeclaration lowers its Layer.succeed form: `const Name = Layer.succeed(Service, { ... })`.
// A layer with setup statements is Layer.effect over a $gen program, the effect pack's region; it stays as written.
import type ts from "typescript"
import type { LowerContext } from "vibelang-lang-mapper"
import { tokenAt } from "./parse.ts"

/** Whether some declaration of the file, at any depth, or an import declares `name` (names.declared). */
export function declares(ctx: LowerContext, name: string): boolean {
  const t = ctx.ts
  let found = false
  const visit = (node: ts.Node): void => {
    if (found) return
    const declared = (node as ts.Node & { name?: ts.Node }).name
    if (declared && t.isIdentifier(declared) && declared.text === name && (t.isDeclarationStatement(node) || t.isVariableDeclaration(node) ||
      t.isParameter(node) || t.isBindingElement(node) || t.isImportClause(node) || t.isImportSpecifier(node) || t.isNamespaceImport(node) ||
      t.isTypeParameterDeclaration(node) || t.isFunctionExpression(node) || t.isClassExpression(node))) found = true
    else t.forEachChild(node, visit)
  }
  visit(ctx.ast)
  return found
}

/** Lowers the layer whose keyword is the token at `k`; returns its end, or -1 when it is left as written. */
export function lowerLayer(ctx: LowerContext, k: number, prelude: (name: string) => string): number {
  const t = ctx.ts, K = t.SyntaxKind, tokens = ctx.tokens, text = ctx.source
  if (k < 0) return -1
  const keyword = tokens[k], name = tokens[k + 1], colon = tokens[k + 2]
  if (name?.kind !== K.Identifier || colon?.kind !== K.ColonToken) return -1
  let i = k + 3
  if (tokens[i]?.kind !== K.Identifier) return -1
  while (tokens[i + 1]?.kind === K.DotToken && tokens[i + 2]?.kind === K.Identifier) i += 2
  const service = { start: tokens[k + 3].start, end: tokens[i].end }
  const open = tokens[i + 1]
  if (open?.kind !== K.OpenBraceToken || open.match < 0) return -1
  const close = tokens[open.match]
  // The members, read as a class body at their own offsets, an `effect` member's word blanked.
  let body = ""
  let cursor = open.start
  for (let j = i + 2; j < open.match; j++) {
    const tok = tokens[j]
    const memberStart = tok.lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken, K.CloseBraceToken].includes(tokens[j - 1].kind)
    if (tok.text === "effect" && memberStart && tokens[j + 1] && !tokens[j + 1].lineBreak) {
      body += text.slice(cursor, tok.start) + " ".repeat(tok.end - tok.start)
      cursor = tok.end
    }
  }
  body += text.slice(cursor, close.end)
  const head = "class C "
  const sf = t.createSourceFile("layer.ts", " ".repeat(open.start - head.length) + head + body, t.ScriptTarget.Latest, true)
  const cls = sf.statements[0]
  if (!cls || !t.isClassDeclaration(cls) || cls.end !== close.end || sf.statements.length !== 1) return -1
  const members = cls.members.filter(m => !t.isSemicolonClassElement(m))
  for (const m of members) {
    const value = t.isPropertyDeclaration(m) && m.initializer && !m.type && (t.getModifiers(m) ?? []).every(x => x.kind === K.ReadonlyKeyword)
    const method = t.isMethodDeclaration(m) && m.body && !m.asteriskToken && !t.getModifiers(m)?.length
    if (!value && !method) return -1 // setup statements or other members: Layer.effect, the effect pack's region
  }
  const { replace, insert } = ctx.edit
  replace(keyword.start, keyword.end, "const")
  replace(name.end, service.start, ` = ${prelude("Layer")}.succeed(`)
  replace(service.end, open.start, ", ")
  members.forEach((m, n) => {
    const separator = n === members.length - 1 ? "" : ","
    if (!t.isPropertyDeclaration(m) || !m.initializer) { insert(m.end, separator); return }
    const start = m.getStart(sf), nameStart = m.name.getStart(sf)
    if (nameStart > start) replace(start, nameStart, "")
    const equals = tokens[tokenAt(tokens, m.name.end)]
    if (equals?.kind === K.EqualsToken) replace(m.name.end, equals.end, ":")
    const end = m.initializer.end
    if (end < m.end) replace(end, m.end, separator)
    else insert(end, separator)
  })
  insert(close.end, ")")
  return close.end
}
