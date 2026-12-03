// Error declarations (declarations.go errorDeclaration, errors.go): `error NotFound { id: string }` is
// `class NotFound extends TaggedError("NotFound")<{ readonly id: string }> {}`; an error written with a class's
// features keeps its body and declares its fields; `error Missing extends NotFound { … }` is an $errorSubclass.
// The source pass reads the keyword as `class` (source.ts), so the body parses as class members.
import type { ts } from "vibelang-lang-mapper"
import { helperRef } from "./plan.ts"
import type { Env, Projector } from "./projector.ts"
import { isIdentifierChar, skipTrivia } from "./source.ts"

/** A field of an error body: a property with a type and no initializer, not static. */
function isField(p: Projector, member: ts.ClassElement): member is ts.PropertyDeclaration {
  const t = p.t
  return t.isPropertyDeclaration(member) && !!member.type && !member.initializer &&
    !(t.getModifiers(member)?.some(m => m.kind === t.SyntaxKind.StaticKeyword || m.kind === t.SyntaxKind.DeclareKeyword))
}

const quote = (s: string): string => JSON.stringify(s)

/** The start of word when it ends where name's leading trivia starts (keywordBefore). */
function keywordBefore(p: Projector, name: ts.Node, word: string): number {
  const start = name.pos - word.length
  return start >= 0 && p.text.slice(start, name.pos) === word ? start : -1
}

/** Where a field's written modifier word starts, if it is the token before the name inside the member (fieldModifier). */
function fieldModifier(p: Projector, name: ts.Node, word: string): number {
  const start = keywordBefore(p, name, word)
  if (start < 0 || start > 0 && isIdentifierChar(p.text[start - 1])) return -1
  const member = name.parent
  if (member && (p.t.isPropertyDeclaration(member) || p.t.isPropertySignature(member)) && start < member.pos) return -1
  return start
}

/** The position after the body's opening brace, or -1 (errorBodyOpen). */
function bodyOpen(p: Projector, node: ts.Node, after: number): number {
  let angles = 0, parens = 0
  let at = skipTrivia(p.text, after)
  while (at < node.end) {
    const c = p.text[at]
    if (c === "<") angles++
    else if (c === ">") { if (angles > 0 && p.text[at - 1] !== "=") angles-- }
    else if (c === "(") parens++
    else if (c === ")") { if (parens > 0) parens-- }
    else if (c === "\"" || c === "'" || c === "`") {
      for (at++; at < node.end && p.text[at] !== c; at++) if (p.text[at] === "\\") at++
    } else if (c === "{" && angles === 0 && parens === 0) return at + 1
    at = skipTrivia(p.text, at + 1)
  }
  return -1
}

/** readonly unless written mutable or readonly; mutable's word goes (readonlyMember for a field). */
function readonlyField(p: Projector, member: ts.PropertyDeclaration): void {
  const t = p.t
  const start = p.tokenStart(member)
  const written = t.getModifiers(member)?.some(m => m.kind === t.SyntaxKind.ReadonlyKeyword)
  const word = p.reading.mutableWords.get(start)
  if (word !== undefined) p.plan.replace(word, skipTrivia(p.text, word + "mutable".length), "")
  else if (!written) p.plan.insert(start, "readonly ")
  t.forEachChild(member, child => { if (!t.isModifier(child)) p.visit(child, {}) })
}

/** errorField: the field becomes a declare member, readonly unless mutable or written readonly. */
function errorField(p: Projector, name: ts.PropertyName): void {
  const nameStart = p.tokenStart(name)
  const mutable = (): number => p.reading.mutableWords.get(p.tokenStart(name.parent)) ?? -1
  if ((p.t.isIdentifier(name) || p.t.isStringLiteral(name)) && name.text === "constructor") {
    let prefix = "declare readonly "
    const m = mutable(), r = fieldModifier(p, name, "readonly")
    if (m >= 0) { p.plan.replace(m, m + 7, "declare"); prefix = "" }
    else if (r >= 0) { p.plan.insert(r, "declare "); prefix = "" }
    p.plan.replace(nameStart, name.end, prefix + "[\"constructor\"]")
    return
  }
  const m = mutable()
  if (m >= 0) { p.plan.replace(m, m + 7, "declare"); return }
  const r = fieldModifier(p, name, "readonly")
  if (r >= 0) { p.plan.insert(r, "declare "); return }
  p.plan.insert(nameStart, "declare readonly ")
}

function fieldText(p: Projector, member: ts.PropertyDeclaration): string {
  let text = p.reading.mutableWords.has(p.tokenStart(member)) ? "" : "readonly "
  text += p.text.slice(p.tokenStart(member.name), member.name.end)
  if (member.questionToken) text += "?"
  return text + ": " + (member.type ? p.text.slice(p.tokenStart(member.type), member.type.end) : "") + "; "
}

const hasModifier = (p: Projector, node: ts.Node, kind: ts.SyntaxKind): boolean =>
  !!(p.t.canHaveModifiers(node) && p.t.getModifiers(node)?.some(m => m.kind === kind))

export function errorDeclaration(p: Projector, node: ts.ClassDeclaration): void {
  const t = p.t
  const name = node.name!
  const extendsClause = node.heritageClauses?.find(c => c.token === t.SyntaxKind.ExtendsKeyword)
  const implementsClause = node.heritageClauses?.some(c => c.token === t.SyntaxKind.ImplementsKeyword)
  const members = node.members.filter(m => !isField(p, m))
  const fields = node.members.filter(m => isField(p, m)) as ts.PropertyDeclaration[]
  const abstract = hasModifier(p, node, t.SyntaxKind.AbstractKeyword)
  const commas = fields.filter(f => p.reading.commas.has(f.end - 1))
  const missingSeparator = fields.some((f, i) => i > 0 && !/[\r\n;,]/.test(p.text.slice(Math.max(0, fields[i - 1].end - 1), p.tokenStart(f))))
  if (!extendsClause && !members.length && !abstract && !implementsClause && !commas.length && !missingSeparator) { simpleError(p, node, fields); return }
  const start = keywordBefore(p, name, "error")
  if (start < 0) { p.unprojected(node); return }
  let head = name.end
  if (node.typeParameters) {
    const closing = skipTrivia(p.text, node.typeParameters.end)
    if (closing >= p.text.length || p.text[closing] !== ">") { p.unprojected(node); return }
    head = closing + 1
    p.visitList(node.typeParameters, {})
  }
  let self = name.text
  if (node.typeParameters) self += "<" + node.typeParameters.map(tp => tp.name.text).join(", ") + ">"
  const quoted = quote(name.text)
  const open = bodyOpen(p, node, head)
  const bodyStart: string[] = []
  p.plan.replace(start, start + 5, "class")
  if (!extendsClause) {
    let tag = quoted, literal = "{ "
    for (const field of fields) {
      literal += fieldText(p, field)
      if (!t.isComputedPropertyName(field.name) && (field.name as ts.Identifier).text === "_tag" && field.type) {
        tag += " as " + p.text.slice(p.tokenStart(field.type), field.type.end)
      }
      errorField(p, field.name)
      if (field.type) p.visit(field.type, {})
      if (commas.includes(field)) p.plan.replace(field.end - 1, field.end, ";")
    }
    if (abstract && !tag.includes(" as ")) tag += " as string"
    p.plan.insert(head, " extends " + p.names.prelude("TaggedError") + "(" + tag + ")<" + literal + "}>")
    for (const member of members) if (!payloadComma(p, member)) p.visit(member, {})
  } else {
    const base = extendsClause.types[0]
    const expression = base.expression
    p.plan.insert(p.tokenStart(expression), helperRef("$errorSubclass") + "(")
    p.visit(expression, {})
    p.plan.insert(expression.end, ", " + quoted + ")")
    p.visitList(base.typeArguments, {})
    bodyStart.push("declare readonly _tag: " + (abstract ? "string" : quoted) + ";")
    const names: string[] = []
    let hasConstructor = false
    for (const member of node.members) {
      if (isField(p, member)) {
        errorField(p, member.name)
        if (member.type) p.visit(member.type, {})
        if ((member.name as ts.Identifier).text !== "_tag") names.push(quote((member.name as ts.Identifier).text))
        continue
      }
      if (t.isConstructorDeclaration(member)) hasConstructor = true
      p.visit(member, {})
    }
    if (names.length && !hasConstructor) {
      let baseText = p.text.slice(p.tokenStart(expression), expression.end)
      const args = base.typeArguments
      if (args?.length) baseText += "<" + p.text.slice(p.tokenStart(args[0]), args[args.length - 1].end) + ">"
      bodyStart.push("constructor(args: " + helperRef("$ErrorArgs") + "<typeof " + baseText + ", Pick<" + self + ", " + names.join(" | ") + ">>) { super(args) }")
    }
  }
  for (const clause of node.heritageClauses ?? []) {
    if (clause.token === t.SyntaxKind.ImplementsKeyword) for (const type of clause.types) p.visit(type, {})
  }
  if (bodyStart.length) {
    const text = " " + bodyStart.join(" ")
    if (open < 0) p.plan.insert(node.end, " {" + text + " }")
    else p.plan.insert(open, text)
  } else if (open < 0) p.plan.insert(node.end, " {}")
}

/** A field separator comma, which the source pass reads as a ;, written as ; (errorPayloadComma). */
function payloadComma(p: Projector, member: ts.ClassElement): boolean {
  if (!p.t.isSemicolonClassElement(member)) return false
  const start = p.tokenStart(member)
  if (!p.reading.commas.has(start)) return false
  p.plan.replace(start, member.end, ";")
  return true
}

/** `error Name { fields }`: the keyword becomes class and the body the base's type argument. */
function simpleError(p: Projector, node: ts.ClassDeclaration, fields: readonly ts.PropertyDeclaration[]): void {
  const name = node.name!
  const keywordStart = keywordBefore(p, name, "error")
  if (keywordStart < 0) { p.unprojected(node); return }
  p.plan.replace(keywordStart, name.pos, "class")
  let head = name.end
  // VIP-39 rule #12: `<` continues an error declaration only on the name's line (so `error Timeout\n<App/>` is a bodyless error followed by JSX).
  const hasSameLineTypeParams = !!node.typeParameters && !/[\r\n]/.test(p.text.slice(name.end, skipTrivia(p.text, node.typeParameters.pos)))
  if (hasSameLineTypeParams) {
    p.visitList(node.typeParameters, {})
    const closing = skipTrivia(p.text, node.typeParameters!.end)
    if (closing >= p.text.length || p.text[closing] !== ">") { p.unprojected(node); return }
    head = closing + 1
  }
  let tag = quote(name.text)
  for (const field of fields) {
    if (!p.t.isComputedPropertyName(field.name) && (field.name as ts.Identifier).text === "_tag" && field.type) {
      tag += " as " + p.text.slice(p.tokenStart(field.type), field.type.end)
    }
  }
  const base = "extends " + p.names.prelude("TaggedError") + "(" + tag + ")<"
  const open = hasSameLineTypeParams || !node.typeParameters ? bodyOpen(p, node, head) : -1
  if (open < 0) { p.plan.insert(head, " " + base + "{}> {}"); return }
  p.plan.insert(open - 1, base)
  for (const field of fields) readonlyField(p, field)
  p.plan.insert(node.end, "> {}")
}

/** The walk's error form: a class the source pass read from `error`. */
export function errorForm(p: Projector, node: ts.Node, _e: Env): boolean {
  if (!p.t.isClassDeclaration(node) || !node.name || !p.reading.errorDeclarations.has(p.tokenStart(node.name))) return false
  errorDeclaration(p, node)
  return true
}

/** readonlyMember: a type member written mutable loses the word (D134); its other children are walked. */
export function mutableMember(p: Projector, node: ts.Node, _e: Env): boolean {
  const t = p.t
  if (!t.isPropertySignature(node) && !t.isIndexSignatureDeclaration(node)) return false
  const start = p.tokenStart(node)
  const word = p.reading.mutableWords.get(start)
  if (word === undefined) return false
  p.plan.replace(word, skipTrivia(p.text, word + "mutable".length), "")
  t.forEachChild(node, child => { if (!t.isModifier(child)) p.visit(child, _e) })
  return true
}
