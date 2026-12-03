// The match pack's checkFile hook: exhaustiveness (VIP-7, chapter 004). A match without a default arm lowers to
// arms that narrow the subject and a final `return $noMatch(subject)`, so the subject's type there, as tsgo
// narrowed it, is what no arm matched. When that type is a finite union (literals, booleans, tagged variants,
// named members of a union) and not `never`, the match misses a case: MT4701 at the `match` keyword, in place of
// the Go checker's flow-hook pass (typescript/tsc/internal/vibelang/match.go). Host diagnostics the lowering's
// synthesized `$noMatch` call draws (an argument not assignable to `never`) are replaced by the same diagnostic.
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult } from "vibelang-lang-mapper"

const EK4701 = "This match does not handle every case of {0}: {1} is left."
const NOTE = "Add an arm for each case that is left, or a default arm."
const BROAD = new Set(["string", "number", "bigint", "symbol", "object", "unknown", "any", "{}", "Function", "never"])

/** Top-level members of a printed union type: `"a" | { _tag: "B" } | C<D | E>` -> three members. */
export function unionMembers(type: string): string[] {
  const members: string[] = []
  let depth = 0, from = 0, quote = ""
  for (let i = 0; i < type.length; i++) {
    const ch = type[i]
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue }
    if (ch === "\"" || ch === "'" || ch === "`") quote = ch
    else if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (ch === "|" && depth === 0) { members.push(type.slice(from, i).trim()); from = i + 1 }
  }
  members.push(type.slice(from).trim())
  return members.filter(Boolean)
}

const tagOf = (member: string): string | undefined => /^\{\s*(?:readonly\s+)?_tag:\s*"([^"]+)";/.exec(member)?.[1]
/** An object type with a property of one literal type (`kind: "square"`): a case of a literal-discriminant domain. */
const discriminated = (member: string): boolean => /[{;]\s*(?:readonly\s+)?[\w$]+\??:\s*("[^"]*"|-?\d[\d.]*|true|false|null|undefined);/.test(member)
const isLiteral = (member: string): boolean => /^(".*"|'.*'|-?\d[\d_.e+-]*n?|true|false|null|undefined)$/.test(member)
const isName = (member: string): boolean => /^[A-Za-z_$][\w$.]*(<.*>)?$/.test(member)

/** What is left, as the diagnostic names it, or undefined when the remainder is not a finite set of cases. */
export function remainder(declared: string, left: string): string | undefined {
  const members = unionMembers(left).map(m => m === "boolean" ? ["false", "true"] : [m]).flat()
  if (!members.length || members.some(m => BROAD.has(m))) return undefined
  const declaredMembers = unionMembers(declared)
  // A remainder narrower than the declared type comes from a union the declared name (an alias) stands for.
  // A lone plain name narrowed from another (a brand of a brand) is not a case; Option<A> -> None<A> is.
  const union = members.length > 1 || declaredMembers.length > 1 || declared !== left && !left.includes("&") && (left.includes("<") || !isName(left))
  const finite = members.every(m => isLiteral(m) || tagOf(m) !== undefined || (isName(m) || discriminated(m)) && union)
  if (!finite) return undefined
  const dataName = declaredMembers.length === 1 && isName(declared) && !declared.includes("<") ? declared : undefined
  return members.map(m => { const tag = tagOf(m); return tag !== undefined && dataName ? `${dataName}.${tag}` : tag !== undefined ? `{ _tag: "${tag}" }` : m }).join(" | ")
}

interface Pending { readonly call: ts.CallExpression; readonly subject: ts.Expression; readonly declaredAt?: ts.Node }

/**
 * What an arm's test covers by chapter 004's rules, when the test is made of literal comparisons: `and` (both sides
 * parenthesized), `not` and guards cover nothing, `or` covers what either side covers. "host" when the test is
 * anything else, whose narrowing the host's type stands for.
 */
export function covers(t: typeof ts, e: ts.Expression, subject: string, predicates: ReadonlySet<ts.Node> = new Set()): Set<string> | "host" {
  if (t.isParenthesizedExpression(e)) return covers(t, e.expression, subject, predicates)
  // `$is(isOne, s)` with a user predicate (a function, not a class or matcher object) covers nothing.
  if (t.isCallExpression(e) && predicates.has(e)) return new Set()
  if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.ExclamationToken) return new Set()
  if (t.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === t.SyntaxKind.AmpersandAmpersandToken && t.isParenthesizedExpression(e.left) && t.isParenthesizedExpression(e.right)) return new Set()
    if (op === t.SyntaxKind.BarBarToken) {
      const a = covers(t, e.left, subject, predicates), b = covers(t, e.right, subject, predicates)
      return a === "host" || b === "host" ? "host" : new Set([...a, ...b])
    }
    if (op === t.SyntaxKind.EqualsEqualsEqualsToken && e.left.getText() === subject && isLiteralNode(t, e.right)) return new Set([e.right.getText()])
  }
  return "host"
}

const isLiteralNode = (t: typeof ts, e: ts.Expression): boolean => t.isStringLiteral(e) || t.isNumericLiteral(e) || t.isBigIntLiteral(e) ||
  e.kind === t.SyntaxKind.TrueKeyword || e.kind === t.SyntaxKind.FalseKeyword || e.kind === t.SyntaxKind.NullKeyword ||
  t.isIdentifier(e) && e.text === "undefined" || t.isPrefixUnaryExpression(e) && t.isNumericLiteral(e.operand)

const expand = (type: string): string[] => unionMembers(type).flatMap(m => m === "boolean" ? ["false", "true"] : [m]).filter(m => m !== "never")

/** The arms of the lowered match that ends in call: the `if` of each `{ if (test) { … } }` before it. */
function arms(t: typeof ts, call: ts.CallExpression): ts.IfStatement[] {
  const ret = call.parent
  if (!ret || !t.isReturnStatement(ret) || !t.isBlock(ret.parent)) return []
  const found: ts.IfStatement[] = []
  for (const s of ret.parent.statements) {
    if (s === ret) break
    const test = t.isBlock(s) ? s.statements.find(x => t.isIfStatement(x)) : undefined
    if (test) found.push(test as ts.IfStatement)
  }
  return found
}

/**
 * The host does not narrow a generic subject or a union whose members do not share the tested key; an arm whose only
 * value test is `subject.key === literal` (or the lowering's `$TagMatch` tag test) covers every member with that key.
 */
function dropCovered(t: typeof ts, call: ts.CallExpression, subject: string, left: string): string {
  const covered = new Set<string>(), generic = isGenericSubject(t, call, subject)
  for (const arm of arms(t, call)) {
    if (hasUncovered(t, arm.expression, new Set())) continue
    const pairs: string[] = []
    const visit = (n: ts.Node): void => {
      if (t.isBinaryExpression(n) && n.operatorToken.kind === t.SyntaxKind.EqualsEqualsEqualsToken && isLiteralNode(t, n.right)) {
        const key = t.isPropertyAccessExpression(n.left) ? n.left.name.text : t.isElementAccessExpression(n.left) && t.isStringLiteral(n.left.argumentExpression) ? n.left.argumentExpression.text : ""
        if (key && (n.left as ts.PropertyAccessExpression).expression.getText() === subject) pairs.push(`${key}:${n.right.getText()}`)
      }
      // A tag case (`when { _tag: "A" }`) covers one member at a time; the host narrows it, except on a type parameter.
      const tag = /^\$TagMatch<typeof (.+), (".*")>$/.exec(t.isTypePredicateNode(n) && n.type ? n.type.getText() : "")
      if (tag && tag[1] === subject && generic) pairs.push(`_tag:${tag[2]}`)
      t.forEachChild(n, visit)
    }
    visit(arm.expression)
    if (pairs.length === 1) covered.add(pairs[0])
  }
  if (!covered.size) return left
  const kept = unionMembers(left).filter(m => ![...covered].some(pair => {
    const [key, value] = [pair.slice(0, pair.indexOf(":")), pair.slice(pair.indexOf(":") + 1)]
    return new RegExp(`[{;]\\s*(?:readonly\\s+)?${key}\\??:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")};`).test(m)
  }))
  return kept.length ? kept.join(" | ") : "never"
}

/** Whether the subject is a parameter typed by a type parameter of its function (the host does not narrow it). */
function isGenericSubject(t: typeof ts, call: ts.CallExpression, subject: string): boolean {
  for (let n: ts.Node | undefined = call.parent; n; n = n.parent) {
    if (!t.isFunctionLike(n)) continue
    const param = n.parameters.find(p => t.isIdentifier(p.name) && p.name.text === subject)
    if (!param) continue
    const type = param.type
    return !!type && t.isTypeReferenceNode(type) && t.isIdentifier(type.typeName) && !!n.typeParameters?.some(p => p.name.text === (type.typeName as ts.Identifier).text)
  }
  return false
}

/** An arm with no test (`when let x`) matches everything, so nothing reaches $noMatch. */
function afterIrrefutableArm(t: typeof ts, call: ts.CallExpression): boolean {
  const ret = call.parent
  if (!ret || !t.isReturnStatement(ret) || !t.isBlock(ret.parent)) return false
  const list = ret.parent.statements
  return list.slice(0, list.indexOf(ret)).some(s => t.isBlock(s) && s.statements.length > 0 && !s.statements.some(x => t.isIfStatement(x)))
}

/** The host narrows nothing in unreachable code: a statement before the match always leaves the function. */
function unreachable(t: typeof ts, call: ts.CallExpression): boolean {
  const exits = (s: ts.Statement): boolean => t.isReturnStatement(s) || t.isThrowStatement(s) ||
    t.isBlock(s) && s.statements.length > 0 && exits(s.statements[s.statements.length - 1]) || t.isLabeledStatement(s) && exits(s.statement)
  for (let n: ts.Node = call; n.parent && !t.isFunctionLike(n.parent); n = n.parent) {
    const p = n.parent
    if (!t.isBlock(p) && !t.isSourceFile(p)) continue
    const list = p.statements as ts.NodeArray<ts.Statement>
    if (list.slice(0, list.indexOf(n as ts.Statement)).some(exits)) return true
  }
  return false
}

/** Whether a test holds a part that covers nothing: `(a) && (b)`, `!a`, or a user predicate. */
function hasUncovered(t: typeof ts, e: ts.Node, predicates: ReadonlySet<ts.Node>): boolean {
  if (predicates.has(e)) return true
  if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.ExclamationToken) return true
  if (t.isBinaryExpression(e) && e.operatorToken.kind === t.SyntaxKind.AmpersandAmpersandToken && t.isParenthesizedExpression(e.left) && t.isParenthesizedExpression(e.right)) return true
  return !!t.forEachChild(e, c => hasUncovered(t, c, predicates) || undefined)
}

/** The `$is(matcher, subject)` calls of an arm's test. */
function isCalls(t: typeof ts, node: ts.Node): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  const visit = (n: ts.Node): void => {
    if (t.isCallExpression(n) && t.isIdentifier(n.expression) && /^\$is(_\d+)?$/.test(n.expression.text) && n.arguments.length === 2) found.push(n)
    t.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function firstReference(t: typeof ts, node: ts.Node, subject: string): ts.Node | undefined {
  let found: ts.Node | undefined
  const visit = (n: ts.Node): void => {
    if (found) return
    if ((t.isIdentifier(n) || t.isPropertyAccessExpression(n)) && n.getText() === subject) { found = n; return }
    t.forEachChild(n, visit)
  }
  visit(node)
  return found
}

export async function check(ctx: CheckContext): Promise<CheckFileResult | undefined> {
  const text = ctx.virtual.text
  if (!/\$noMatch/.test(text)) return undefined
  const t = ctx.ts, file = ctx.virtual.ast
  const calls: Pending[] = []
  const visit = (node: ts.Node): void => {
    if (t.isCallExpression(node) && t.isIdentifier(node.expression) && /^\$noMatch(_\d+)?$/.test(node.expression.text) && node.arguments.length === 1) {
      calls.push({ call: node, subject: node.arguments[0], declaredAt: declaredSubject(t, node) })
    }
    t.forEachChild(node, visit)
  }
  visit(file)
  const typeAt = async (node: ts.Node): Promise<string | undefined> => {
    // A member's type is asked at its name: at `value.s`'s first token the host answers for `value`.
    const at = t.isPropertyAccessExpression(node) ? node.name : node
    const r = await ctx.queryType({ kind: "typeAtOffset", offset: at.getStart(file), originalOffset: false }).catch(() => ({ found: false, typeString: undefined }))
    return r.found ? r.typeString : undefined
  }
  const diagnostics: CheckFileDiagnostic[] = []
  const reported: { start: number; end: number; d: CheckFileDiagnostic }[] = []
  for (const { call, subject, declaredAt } of calls) {
    const [hostLeft, declared] = await Promise.all([typeAt(subject), declaredAt ? typeAt(declaredAt) : undefined])
    if (!hostLeft) continue
    if (afterIrrefutableArm(t, call) || unreachable(t, call)) continue
    const extractors = arms(t, call).some(arm => /\$extracted/.test(arm.parent.getText()))
    let left = await addBack(t, call, subject.getText(), hostLeft, declared, typeAt)
    if (extractors && unionMembers(left).some(isName)) continue
    left = dropCovered(t, call, subject.getText(), left)
    // An error declaration's arm (`when Missing`) covers its tag: structural copies with `_tag: "Missing"` too.
    if (declared) {
      const gone = unionMembers(declared).filter(m => isName(m) && !unionMembers(left).includes(m))
      const kept = unionMembers(left).filter(m => !gone.includes(tagOf(m) ?? "\u0000"))
      left = kept.length ? kept.join(" | ") : "never"
    }
    const leftText = remainder(declared ?? left, left)
    if (!leftText) continue
    const at = matchKeyword(ctx, t, file, call)
    const d: CheckFileDiagnostic = { start: at.start, length: at.length, code: 4701,
      messageText: `${EK4701.replace("{0}", declared ?? left).replace("{1}", leftText)} ${NOTE}` }
    diagnostics.push(d)
    const span = ctx.virtual.toOriginal(call.getStart(file), call.end)
    reported.push({ start: span.start, end: span.end, d })
  }
  // A host error the synthesized $noMatch draws (TS2345/TS2322 into never) is the same missing case.
  const replaceDiagnostics = ctx.diagnostics.filter(h => (h.code === 2345 || h.code === 2322) && /\bnever\b/.test(h.messageText) &&
    calls.some(({ call }) => h.virtualStart !== undefined && h.virtualStart >= call.getStart(file) && h.virtualStart < call.end))
    .map(h => ({ index: h.index, replacement: null }))
  return { diagnostics, replaceDiagnostics }
}

/**
 * The host narrows the subject on every arm's failure; chapter 004 does not for `and`, `not` and guards. Adds back
 * what such an arm's failure took away, unless a later arm's literal test covers it.
 */
async function addBack(t: typeof ts, call: ts.CallExpression, subject: string, left: string, declared: string | undefined,
  typeAt: (node: ts.Node) => Promise<string | undefined>): Promise<string> {
  const list = arms(t, call)
  if (!list.length || !declared) return left
  const before = await Promise.all(list.map((arm, i) => i === 0 ? declared : (async () => { const r = firstReference(t, arm.expression, subject); return r ? typeAt(r) : undefined })()))
  const predicates = new Set<ts.Node>()
  await Promise.all(list.flatMap(arm => isCalls(t, arm.expression)).map(async call => {
    const type = await typeAt(call.arguments[0])
    if (type && /^(<[^>]*>)?\(/.test(type) && /\bis\b/.test(type)) predicates.add(call)
  }))
  const tests = list.map(arm => covers(t, arm.expression, subject, predicates))
  const result = expand(left)
  for (let i = 0; i < list.length; i++) {
    const cov = tests[i], now = before[i], next = i + 1 < list.length ? before[i + 1] : left
    // Only an arm with an and, not, guard or predicate narrows where chapter 004 does not.
    if (cov === "host" || now === undefined || next === undefined || !hasUncovered(t, list[i].expression, predicates)) continue
    const later = tests.slice(i + 1)
    if (later.includes("host")) continue
    const covered = new Set([...cov, ...later.flatMap(c => [...c as Set<string>])])
    const removed = expand(now).filter(m => !expand(next).includes(m))
    for (const m of removed) if (!covered.has(m) && !result.includes(m)) result.push(m)
  }
  return result.length ? result.join(" | ") : "never"
}

/** The subject read before the arms (`void value;` at the top of the lowered block): its declared type. */
function declaredSubject(t: typeof ts, call: ts.CallExpression): ts.Node | undefined {
  const subject = call.arguments[0]
  for (let n: ts.Node | undefined = call.parent; n; n = n.parent) {
    if (!t.isBlock(n)) continue
    for (const s of n.statements) {
      if (t.isVariableStatement(s)) continue
      if (t.isExpressionStatement(s) && t.isVoidExpression(s.expression) && s.expression.expression.getText() === subject.getText()) return s.expression.expression
      break
    }
  }
  return undefined
}

/** The `match` keyword of the source match that call ends (the Go checker's report position). */
function matchKeyword(ctx: CheckContext, t: typeof ts, file: ts.SourceFile, call: ts.CallExpression): { start: number; length: number } {
  let block: ts.Node = call
  while (block.parent && !t.isSourceFile(block.parent) && !(t.isBlock(block) && block.statements.some(s => t.isExpressionStatement(s) && t.isVoidExpression(s.expression)))) block = block.parent
  const { start, end } = ctx.virtual.toOriginal(block.getStart(file), block.end)
  const keyword = /\bmatch\s*\(/.exec(ctx.originalText.slice(start, end))
  if (keyword) return { start: start + keyword.index, length: 5 }
  const at = ctx.virtual.toOriginal(call.getStart(file), call.end)
  return { start: at.start, length: Math.max(0, at.end - at.start) }
}
