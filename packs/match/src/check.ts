// The match pack's checkFile hook: exhaustiveness (VIP-7, chapter 004). A match without a default arm lowers to
// arms that narrow the subject and a final `return $noMatch(subject)`, so the subject's type there, as tsgo
// narrowed it, is what no arm matched. When that type is a finite union (literals, booleans, tagged variants,
// named members of a union) and not `never`, the match misses a case: MT4701 at the `match` keyword, in place of
// the Go checker's flow-hook pass (typescript/tsc/internal/vibelang/match.go, match_closed.go).
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult, QueryDeclaration, QueryTypeResult } from "vibelang-lang-mapper"

const EK4701 = "This match does not handle every case of {0}: {1} is left."
const NOTE = "Add an arm for each case that is left, or a default arm."
const BROAD = new Set(["string", "number", "bigint", "symbol", "object", "unknown", "any", "{}", "Function", "never"])

/** Effect's fixed tagged-error guards (match_builtins.go fixedErrorGuards): these classes count as closed matchers. */
const FIXED_ERROR_GUARDS = new Set([
  "NoSuchElementError", "TimeoutError", "IllegalArgumentError", "ExceededCapacityError", "AsyncFiberError", "UnknownError",
  "SchemaError", "CronParseError", "PlatformError", "SemVerError", "QuitError", "TextDiffError", "AiError", "McpClientError",
  "CryptoError", "CsvError", "EncodingError", "JsonArrayError", "NdjsonError", "TarError", "XmlError", "ZipError",
  "GraphQLClientError", "JoseError", "CookiesError", "HeaderParseError", "HttpBodyError", "HttpClientError",
  "HttpServerError", "MultipartError", "DatagramSocketError", "SocketError", "SqlError", "WorkerError",
])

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

function splitTopLevel(type: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0, from = 0, quote = ""
  for (let i = 0; i < type.length; i++) {
    const ch = type[i]
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue }
    if (ch === "\"" || ch === "'" || ch === "`") quote = ch
    else if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (ch === sep && depth === 0) { parts.push(type.slice(from, i).trim()); from = i + 1 }
  }
  parts.push(type.slice(from).trim())
  return parts.filter(Boolean)
}

const tagOf = (member: string): string | undefined => /^\{\s*(?:readonly\s+)?_tag:\s*"([^"]+)";/.exec(member)?.[1]
/** An object type with a property of one literal type (`kind: "square"`): a case of a literal-discriminant domain. */
const discriminated = (member: string): boolean => /[{;]\s*(?:readonly\s+)?[\w$]+\??:\s*("[^"]*"|-?\d[\d.]*|true|false|null|undefined);/.test(member)
const isLiteral = (member: string): boolean => /^(".*"|'.*'|-?\d[\d_.e+-]*n?|true|false|null|undefined)$/.test(member)
const isName = (member: string): boolean => /^[A-Za-z_$][\w$.]*(<.*>)?$/.test(member)

/** Whether a type string is a literal tag type (chapter 4): string/number/bigint/boolean/null/undefined literal or union of those. */
function isLiteralTagType(type: string): boolean {
  const parts = unionMembers(type.trim())
  return parts.length > 0 && parts.every(p => p === "boolean" || isLiteral(p))
}

/** Whether an object type (or intersection containing an object type without primitives) has a finite `_tag` property. */
function hasFiniteTag(member: string): boolean {
  const parts = splitTopLevel(member, "&")
  if (parts.length > 1) {
    if (parts.some(p => BROAD.has(p) || p === "boolean")) return false
    return parts.some(hasFiniteTag)
  }
  const m = /[{;]\s*(?:readonly\s+)?_tag(\?)?:\s*([^;}\n]+)/.exec(member)
  if (!m) return false
  return isLiteralTagType(m[2].trim())
}

/** What is left, as the diagnostic names it, or undefined when the remainder is not a finite set of cases. */
export function remainder(declared: string, left: string, knownTaggedNames: ReadonlySet<string> = new Set()): string | undefined {
  const members = unionMembers(left).map(m => m === "boolean" ? ["false", "true"] : [m]).flat()
  if (!members.length || members.some(m => BROAD.has(m))) return undefined
  const declaredMembers = unionMembers(declared)
  // A remainder narrower than the declared type comes from a union the declared name (an alias) stands for.
  // A lone plain name narrowed from another (a brand of a brand) is not a case; Option<A> -> None<A> is.
  const union = members.length > 1 || declaredMembers.length > 1 || declared !== left && !left.includes("&") && (left.includes("<") || !isName(left))
  const finite = members.every(m => isLiteral(m) || tagOf(m) !== undefined || hasFiniteTag(m) ||
    knownTaggedNames.has(m.replace(/<.*$/, "")) || (isName(m) || discriminated(m)) && union)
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
export function covers(t: typeof ts, e: ts.Expression, subject: string, uncounted: ReadonlySet<ts.Node> = new Set()): Set<string> | "host" {
  if (t.isParenthesizedExpression(e)) return covers(t, e.expression, subject, uncounted)
  if (uncounted.has(e)) return new Set()
  if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.ExclamationToken) return new Set()
  if (t.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === t.SyntaxKind.AmpersandAmpersandToken && t.isParenthesizedExpression(e.left) && t.isParenthesizedExpression(e.right)) return new Set()
    if (op === t.SyntaxKind.BarBarToken) {
      const a = covers(t, e.left, subject, uncounted), b = covers(t, e.right, subject, uncounted)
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

/** Whether a lowered `if` condition combines two object-pattern tests with `and` (e.g. `when { _tag: "A" } and { let id }`). */
function hasCombinedObjectAnd(condText: string): boolean {
  const hits = condText.match(/typeof\s+[\w$.]+\s*===\s*"function"\s*\|\|\s*typeof\s+[\w$.]+\s*===\s*"object"/g)
  return (hits?.length ?? 0) >= 2
}

/** Top-level `||` branches of an expression (unwrapping outer parens). */
function orBranches(t: typeof ts, e: ts.Expression): ts.Expression[] {
  while (t.isParenthesizedExpression(e)) e = e.expression
  if (t.isBinaryExpression(e) && e.operatorToken.kind === t.SyntaxKind.BarBarToken) {
    return [...orBranches(t, e.left), ...orBranches(t, e.right)]
  }
  return [e]
}

/** Expands a finite `_tag` type string (`"A" | "B"`, `boolean`, `1 | 2`) into its atomic literal strings. */
function atomicTagLiterals(tagType: string): string[] | undefined {
  const parts = unionMembers(tagType.trim()).flatMap(p => p === "boolean" ? ["false", "true"] : [p])
  if (!parts.length || !parts.every(isLiteral)) return undefined
  return parts
}

/**
 * The host does not narrow a generic subject, a uniform-tag union, or a union whose members do not share the tested
 * key; an arm whose only value test is `subject.key === literal` (or `$TagMatch` / computed `_tag` key / closed error
 * class) covers every member whose key/tag matches. Also handles irrefutable fixed/closed-error extractor arms.
 */
async function dropCovered(t: typeof ts, call: ts.CallExpression, subject: string, left: string,
  generic: boolean, uncounted: ReadonlySet<ts.Node>, closedExtractors: ReadonlySet<ts.IfStatement>,
  closedErrorTags: ReadonlySet<string>, typeAt: (node: ts.Node) => Promise<string | undefined>): Promise<string> {
  const coveredPairs: { key: string; value: string; requiredKeys: string[] }[] = [...closedErrorTags].map(p => ({
    key: p.slice(0, p.indexOf(":")), value: p.slice(p.indexOf(":") + 1), requiredKeys: [],
  }))
  const coveredVariantNames = new Set<string>()
  const coveredFixed = new Set<string>()
  const coveredLiterals = new Set<string>()
  for (const arm of arms(t, call)) {
    const condText = arm.expression.getText()
    if (hasUncovered(t, arm.expression, uncounted)) continue
    // Irrefutable fixed extractor arm (e.g. Option.Some(let v), Result.Success(let v), Exit.Failure(let c))?
    const block = arm.parent
    if (t.isBlock(block)) {
      const blockText = block.getText()
      const fixedM = /const\s+(\$extracted\d+)\s*=\s*\((Option|Result|Exit)(?:_\d+)?\.(isSome|isNone|isSuccess|isFailure)\([^)]+\)\s*\?/.exec(blockText)
      if (fixedM) {
        const varName = fixedM[1], ns = fixedM[2], guard = fixedM[3]
        const exactArity = new RegExp(`^${varName.replace(/\$/g, "\\$")}\\s*!==\\s*false\\s*&&\\s*${varName.replace(/\$/g, "\\$")}\\.length\\s*===\\s*1$`).test(condText.trim())
        const hasInnerIf = t.isBlock(arm.thenStatement) && arm.thenStatement.statements.some(s => t.isIfStatement(s))
        if (exactArity && !hasInnerIf) {
          const variant = guard.slice(2) // Some, None, Success, Failure
          coveredVariantNames.add(variant)
          coveredFixed.add(`${ns}:${variant}`)
        }
        continue
      }
      if (closedExtractors.has(arm)) {
        const clsM = /\$extract\(\s*([\w$.]+)\s*,/.exec(blockText)
        if (clsM) {
          coveredVariantNames.add(clsM[1])
          coveredVariantNames.add(clsM[1].split(".").pop()!)
        }
        continue
      }
    }
    for (const branch of orBranches(t, arm.expression)) {
      if (hasCombinedObjectAnd(branch.getText())) continue
      // A guarded arm (`when { _tag: "A" } if cond`) has an inner `if` (except computed-key `$matchKey` blocks).
      let innerComputedCond: ts.Expression | undefined
      if (t.isBlock(arm.thenStatement)) {
        const innerIf = arm.thenStatement.statements.find(s => t.isIfStatement(s))
        if (innerIf) {
          const isMatchKeyBlock = arm.thenStatement.statements.some(s => t.isVariableStatement(s) && /\$matchKey\d+/.test(s.getText()))
          if (isMatchKeyBlock && t.isIfStatement(innerIf) && !(t.isBlock(innerIf.thenStatement) && innerIf.thenStatement.statements.some(s => t.isIfStatement(s)))) {
            innerComputedCond = innerIf.expression
          } else {
            continue
          }
        }
      }
      const pairs: string[] = []
      const requiredKeys: string[] = []
      let extraCheck = false
      const computedChecks: { keyExpr: ts.Expression; value: string }[] = []
      const visit = (n: ts.Node): void => {
        if (t.isBinaryExpression(n) && n.operatorToken.kind === t.SyntaxKind.InKeyword &&
          t.isStringLiteral(n.left) && n.right.getText() === subject && n.left.text !== "_tag") {
          requiredKeys.push(n.left.text)
        }
        if (t.isBinaryExpression(n) && n.operatorToken.kind === t.SyntaxKind.EqualsEqualsEqualsToken) {
          if (isLiteralNode(t, n.right)) {
            if (t.isPropertyAccessExpression(n.left) && n.left.expression.getText() === subject) {
              pairs.push(`${n.left.name.text}:${n.right.getText()}`)
            } else if (t.isElementAccessExpression(n.left) && n.left.expression.getText() === subject) {
              const arg = n.left.argumentExpression
              if (t.isStringLiteral(arg) || t.isNoSubstitutionTemplateLiteral(arg)) pairs.push(`${arg.text}:${n.right.getText()}`)
              else computedChecks.push({ keyExpr: arg, value: n.right.getText() })
            } else if (!t.isTypeOfExpression(n.left) && n.left.getText() !== subject && !/^\$tag\._tag$/.test(n.left.getText())) {
              extraCheck = true
            }
          } else if (!t.isTypeOfExpression(n.left)) {
            extraCheck = true
          }
        }
        const tag = /^\$TagMatch<typeof (.+),\s*([^>]+)>$/.exec(t.isTypePredicateNode(n) && n.type ? n.type.getText() : "")
        if (tag && tag[1] === subject) pairs.push(`_tag:${tag[2].trim()}`)
        if (generic && t.isBinaryExpression(n) && n.operatorToken.kind === t.SyntaxKind.EqualsEqualsEqualsToken &&
          n.left.getText() === subject && isLiteralNode(t, n.right)) {
          coveredLiterals.add(n.right.getText())
        }
        t.forEachChild(n, visit)
      }
      visit(innerComputedCond ?? branch)
      for (const cc of computedChecks) {
        const keyTy = await typeAt(cc.keyExpr)
        if (keyTy && /^"[\w$]+"$/.test(keyTy)) pairs.push(`${keyTy.slice(1, -1)}:${cc.value}`)
      }
      if (!extraCheck && pairs.length === 1) {
        const p = pairs[0]
        coveredPairs.push({ key: p.slice(0, p.indexOf(":")), value: p.slice(p.indexOf(":") + 1), requiredKeys })
      }
    }
  }
  if (!coveredPairs.length && !coveredVariantNames.size && !coveredLiterals.size && !coveredFixed.size) return left
  const fullExit = coveredFixed.has("Exit:Success") && coveredFixed.has("Exit:Failure")
  const fullResult = coveredFixed.has("Result:Success") && coveredFixed.has("Result:Failure")
  const fullOption = coveredFixed.has("Option:Some") && coveredFixed.has("Option:None")
  const memberHasRequiredKeys = (m: string, reqs: string[]): boolean =>
    reqs.every(k => new RegExp(`[{;]\\s*(?:readonly\\s+)?${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`).test(m))
  const kept = expand(left).filter(m => {
    if (coveredLiterals.has(m)) return false
    const baseName = m.replace(/<.*$/, "").trim()
    if (coveredVariantNames.has(baseName)) return false
    if (fullExit && baseName === "Exit" || fullResult && baseName === "Result" || fullOption && baseName === "Option") return false
    // Check if every atomic literal of `m`'s REQUIRED `_tag` union (e.g. `_tag: "A" | "B"` or `_tag: boolean`, NOT `_tag?:`) is covered.
    const tagMatch = /[{;]\s*(?:readonly\s+)?_tag:\s*([^;}\n]+)/.exec(m)
    if (tagMatch) {
      const atoms = atomicTagLiterals(tagMatch[1])
      if (atoms && atoms.every(v => coveredPairs.some(c => c.key === "_tag" && c.value === v && memberHasRequiredKeys(m, c.requiredKeys)))) return false
    }
    return !coveredPairs.some(({ key, value, requiredKeys }) => {
      if (!memberHasRequiredKeys(m, requiredKeys)) return false
      const re = new RegExp(`[{;]\\s*(?:readonly\\s+)?${key}:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[;}]`)
      return re.test(m)
    })
  })
  return kept.length ? kept.join(" | ") : "never"
}

/** Returns the generic type parameter and its constraint node when the subject is typed by an enclosing type parameter. */
function genericConstraintOf(t: typeof ts, call: ts.CallExpression, subject: string): { paramName: string; constraint: ts.TypeNode } | undefined {
  for (let n: ts.Node | undefined = call.parent; n; n = n.parent) {
    if (!t.isFunctionLike(n)) continue
    const param = n.parameters.find(p => t.isIdentifier(p.name) && p.name.text === subject)
    if (!param) continue
    const type = param.type
    if (type && t.isTypeReferenceNode(type) && t.isIdentifier(type.typeName)) {
      const tp = n.typeParameters?.find(p => p.name.text === (type.typeName as ts.Identifier).text)
      if (tp?.constraint) return { paramName: tp.name.text, constraint: tp.constraint }
    }
    return undefined
  }
  return undefined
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

/** Whether a test holds a part that covers nothing: `(a) && (b)`, `!a`, combined object `and`, or an uncounted matcher. */
function hasUncovered(t: typeof ts, e: ts.Node, uncounted: ReadonlySet<ts.Node>): boolean {
  if (uncounted.has(e)) return true
  if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.ExclamationToken) return true
  if (t.isBinaryExpression(e) && e.operatorToken.kind === t.SyntaxKind.AmpersandAmpersandToken && t.isParenthesizedExpression(e.left) && t.isParenthesizedExpression(e.right)) return true
  return !!t.forEachChild(e, c => hasUncovered(t, c, uncounted) || undefined)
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

/** Whether a class declaration is a VibeLang `error` declaration without custom [Symbol.hasInstance]/[customMatcher]. */
function isVibeErrorDecl(d: QueryDeclaration): boolean {
  if (!/\.vibex?$/.test(d.fileName) || d.kind !== "ClassDeclaration") return false
  if (/static\s*\[\s*(?:Symbol\.hasInstance|customMatcher|Symbol\.customMatcher)\s*\]/.test(d.text)) return false
  // Lowered `error Foo { ... }` extends TaggedError(...) / $errorSubclass(...) / Schema.TaggedError... / Base.extend<...>.
  // Handwritten `class AppError extends $ErrorTaggedError(...)` or `Data.TaggedError(...)` is NOT an `error` declaration.
  return /\bextends\s+(?:TaggedError\s*\(|\$errorSubclass\s*\(|Schema\.TaggedError(?:Class)?\s*<|[\w$]+\.extend\s*<)/.test(d.text)
}

/** Whether a matcher symbol is an Effect fixed error guard (match_builtins.go fixedErrorGuards). */
function isFixedErrorGuard(sym: QueryTypeResult): boolean {
  if (!sym.found || !sym.symbolName || !FIXED_ERROR_GUARDS.has(sym.symbolName)) return false
  return !!sym.declarations?.some(d => /\/effect\//.test(d.fileName) || d.externalLibrary && /effect/.test(d.fileName))
}

/** Whether a declaration describes a class/type with a finite `_tag` (tagged error, Data.TaggedError, Schema.TaggedError, object with _tag). */
function declHasFiniteTag(d: QueryDeclaration): boolean {
  if (/\bTaggedError(?:Class)?\s*(?:<[^>]*>)?\s*\(\s*"[^"]+"/.test(d.text)) return true
  if (/\$errorSubclass\s*\([^,]+,\s*"[^"]+"/.test(d.text)) return true
  if (/\b_tag\??\s*:\s*("[^"]+"|-?\d[\d.]*|true|false|null|undefined|boolean)/.test(d.text)) return true
  return false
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
    const at = t.isPropertyAccessExpression(node) ? node.name : node
    const r = await ctx.queryType({ kind: "typeAtOffset", offset: at.getStart(file), originalOffset: false }).catch(() => ({ found: false, typeString: undefined }))
    return r.found ? r.typeString : undefined
  }
  const symAt = async (node: ts.Node): Promise<QueryTypeResult> => {
    const at = t.isPropertyAccessExpression(node) ? node.name : node
    return ctx.queryType({ kind: "symbolAtOffset", offset: at.getStart(file), originalOffset: false }).catch(() => ({ found: false }))
  }

  // Resolve a type alias (recursively up to depth 4) anywhere in this file (top-level or local block).
  const expandAliasText = async (typeStr: string, depth = 0): Promise<string> => {
    if (depth > 4) return typeStr
    const trimmed = typeStr.trim()
    if (!/^[A-Za-z_$][\w$]*$/.test(trimmed)) return typeStr
    let found: ts.TypeAliasDeclaration | undefined
    const findAlias = (n: ts.Node): void => {
      if (found) return
      if (t.isTypeAliasDeclaration(n) && n.name.text === trimmed) { found = n; return }
      t.forEachChild(n, findAlias)
    }
    t.forEachChild(file, findAlias)
    if (found) {
      const rhs = found.type.getText(file).trim()
      const parts = unionMembers(rhs)
      if (parts.length > 1) return (await Promise.all(parts.map(p => expandAliasText(p, depth + 1)))).join(" | ")
      return expandAliasText(rhs, depth + 1)
    }
    return typeStr
  }

  // Collect known tagged type names (classes/type aliases in the file or referenced in subject annotations).
  const knownTaggedNames = new Set<string>()
  for (const s of file.statements) {
    if (t.isClassDeclaration(s) && s.name) {
      const txt = s.getText(file)
      if (/\bTaggedError(?:Class)?\s*(?:<[^>]*>)?\s*\(\s*"[^"]+"|\$errorSubclass\s*\([^,]+,\s*"[^"]+"|\b_tag\??\s*:\s*("[^"]+"|true|false|boolean)/.test(txt)) {
        knownTaggedNames.add(s.name.text)
      }
    } else if (t.isTypeAliasDeclaration(s)) {
      if (hasFiniteTag(s.type.getText(file))) knownTaggedNames.add(s.name.text)
    }
  }

  const diagnostics: CheckFileDiagnostic[] = []
  for (const { call, subject, declaredAt } of calls) {
    const [hostLeft, hostDeclared] = await Promise.all([typeAt(subject), declaredAt ? typeAt(declaredAt) : undefined])
    if (!hostLeft) continue
    if (afterIrrefutableArm(t, call) || unreachable(t, call)) continue

    // Check if the subject is typed by an enclosing generic type parameter `<T extends Constraint>`.
    let declared = hostDeclared
    let left = hostLeft
    const generic = genericConstraintOf(t, call, subject.getText())
    if (generic) {
      const expanded = await expandAliasText(generic.constraint.getText(file))
      const constraintMembers = unionMembers(expanded)
      if (hostDeclared === generic.paramName) {
        declared = expanded
        left = expanded
      } else if (hostDeclared?.startsWith(`${generic.paramName} & `)) {
        const extra = hostDeclared.slice(generic.paramName.length + 3).trim()
        const tag = tagOf(extra)
        if (tag !== undefined) {
          const matching = constraintMembers.filter(m => new RegExp(`[{;]\\s*(?:readonly\\s+)?_tag\\??:\\s*"${tag}"[;\\s}]`).test(m))
          if (matching.length) { declared = matching.join(" | "); left = declared }
        }
      }
    }

    // Check if any member of declared is an imported tagged class (e.g., `Wanted` from classes.ts).
    if (declaredAt && hostDeclared) {
      const subjName = subject.getText()
      for (let n: ts.Node | undefined = call.parent; n; n = n.parent) {
        if (!t.isFunctionLike(n)) continue
        const p = n.parameters.find(x => t.isIdentifier(x.name) && x.name.text === subjName)
        if (p?.type && t.isTypeReferenceNode(p.type)) {
          const sym = await symAt(p.type.typeName)
          if (sym.found && sym.declarations?.some(declHasFiniteTag)) knownTaggedNames.add(p.type.typeName.getText(file))
        }
        break
      }
    }

    // Classify `$is(matcher, subject)` calls and `$extract(Cls, subject)` arms.
    const armList = arms(t, call)
    const uncounted = new Set<ts.Node>()
    const closedExtractors = new Set<ts.IfStatement>()
    const closedErrorTags = new Set<string>()
    let subjectHasOpenClass = false
    const declaredNames = new Set(unionMembers(declared ?? left).map(m => m.replace(/<.*$/, "").trim()))
    const tagFromErrorDecl = (d: QueryDeclaration): string | undefined => {
      const m = /\bTaggedError(?:Class)?\s*(?:<[^>]*>)?\s*(?:\(\s*\)\s*)?\(\s*"([^"]+)"|\$errorSubclass\s*\([^,]+,\s*"([^"]+)"/.exec(d.text)
      return m?.[1] ?? m?.[2]
    }
    await Promise.all(armList.map(async arm => {
      // Check `$extract(Cls, s)` arms for irrefutable closed-error extraction (bare binding, irrefutable object/typed fields).
      if (t.isBlock(arm.parent)) {
        const ex = arm.parent.statements.find(s => t.isVariableStatement(s) && /\$extract\(/.test(s.getText()))
        if (ex && t.isVariableStatement(ex)) {
          const decl = ex.declarationList.declarations[0]
          const init = decl?.initializer
          if (init && t.isCallExpression(init) && init.arguments.length === 2) {
            const condText = arm.expression.getText().trim()
            const hasInnerIf = t.isBlock(arm.thenStatement) && arm.thenStatement.statements.some(s => t.isIfStatement(s))
            const varName = decl && t.isIdentifier(decl.name) ? decl.name.text : ""
            const simpleTrue = /^\(?\s*\(?[\w$.]+\s+instanceof\s+[\w$.]+\)?\s*&&\s*true\s*\)?$/.test(condText) ||
              (!!varName && new RegExp(`^${varName.replace(/\$/g, "\\$")}\\s*!==\\s*false\\s*&&\\s*${varName.replace(/\$/g, "\\$")}\\.length\\s*===\\s*1$`).test(condText))
            // Irrefutable structural sub-pattern on a closed error: `B({ let code })` or `B({ code: String })`
            // (instanceof B && typeof/in/primitive-guard checks with no literal value equality or `false`).
            const irrefutableSub = !simpleTrue && /^\(?\s*\(?[\w$.]+\s+instanceof\s+[\w$.]+\)?\s*&&/.test(condText) &&
              !/\bfalse\b|length\s*===/.test(condText) &&
              !/===/.test(condText.replace(/typeof\s+[^&|)]+\s*===\s*"(?:function|object|string|number|boolean|bigint|symbol|undefined)"/g, ""))
            if ((simpleTrue || irrefutableSub) && !hasInnerIf) {
              const sym = await symAt(init.arguments[0])
              if (sym.found && (sym.declarations?.some(isVibeErrorDecl) || isFixedErrorGuard(sym))) {
                closedExtractors.add(arm)
                for (const d of sym.declarations ?? []) {
                  const tag = tagFromErrorDecl(d)
                  if (tag) closedErrorTags.add(`_tag:"${tag}"`)
                }
              }
            }
          }
        }
      }
      // Check every `$is(matcher, target)` call in the arm condition.
      await Promise.all(isCalls(t, arm.expression).map(async isCall => {
        const matcher = isCall.arguments[0]
        const [mType, mSym] = await Promise.all([typeAt(matcher), symAt(matcher)])
        if (!mType) return
        // User predicate function: `(x: ...) => x is ...` covers nothing.
        if (/^(<[^>]*>)?\(/.test(mType) && /\bis\b/.test(mType)) { uncounted.add(isCall); return }
        // Constructible class matcher: counts ONLY if it's a VibeLang `error` decl or Effect fixed error guard (match_closed.go).
        const isCtor = /^typeof\s+/.test(mType) || /\bnew\s*\(/.test(mType) || /Constructor\b/.test(mType) ||
          !!mSym.declarations?.some(d => d.kind === "ClassDeclaration")
        if (isCtor) {
          const isPrimitive = /^(String|Number|Boolean|BigInt|Symbol)$/.test(mSym.symbolName ?? "") && !!mSym.declarations?.some(d => d.defaultLibrary)
          const isVibeErr = !!mSym.declarations?.some(isVibeErrorDecl)
          const isClosed = isPrimitive || isVibeErr || isFixedErrorGuard(mSym)
          if (isVibeErr) {
            for (const d of mSym.declarations ?? []) {
              const tag = tagFromErrorDecl(d)
              if (tag) closedErrorTags.add(`_tag:"${tag}"`)
            }
          }
          if (!isClosed) {
            uncounted.add(isCall)
            // If this ordinary untagged class is itself a member of `declared`, the subject is open (skip MT4701).
            const clsName = /^typeof\s+([\w$.]+)$/.exec(mType)?.[1] ?? mSym.symbolName ?? ""
            const hasTagOrErrorBase = !!mSym.declarations?.some(d => declHasFiniteTag(d) || /\bextends\s+[\w$]+_base\b|YieldableError/.test(d.text))
            if (!hasTagOrErrorBase && clsName && declaredNames.has(clsName)) subjectHasOpenClass = true
          }
        }
      }))
    }))

    if (subjectHasOpenClass) continue

    left = await addBack(t, call, subject.getText(), left, declared, typeAt, uncounted)
    left = await dropCovered(t, call, subject.getText(), left, !!generic, uncounted, closedExtractors, closedErrorTags, typeAt)

    // Expand type alias members inside `left` when checking if a union member like `P` or `Subject` is covered!
    const expandedLeft = (await Promise.all(unionMembers(left).map(m => expandAliasText(m)))).join(" | ")
    const afterAliasDrop = expandedLeft !== left
      ? await dropCovered(t, call, subject.getText(), expandedLeft, !!generic, uncounted, closedExtractors, closedErrorTags, typeAt)
      : expandedLeft
    left = afterAliasDrop

    // An error declaration's arm (`when Missing`) covers its tag: structural copies with `_tag: "Missing"` too.
    if (declared) {
      const gone = unionMembers(declared).filter(m => isName(m) && !unionMembers(left).includes(m))
      const kept = unionMembers(left).filter(m => !gone.includes(tagOf(m) ?? "\u0000"))
      left = kept.length ? kept.join(" | ") : "never"
    }

    const leftText = remainder(declared ?? left, left, knownTaggedNames)
    if (!leftText) continue
    const at = matchKeyword(ctx, t, file, call)
    const d: CheckFileDiagnostic = { start: at.start, length: at.length, code: 4701,
      messageText: `${EK4701.replace("{0}", declared ?? left).replace("{1}", leftText)} ${NOTE}` }
    diagnostics.push(d)
  }

  // A host error the synthesized $noMatch draws (TS2345/TS2322 into never) is the same missing case.
  const replaceDiagnostics = ctx.diagnostics.filter(h => (h.code === 2345 || h.code === 2322) && /\bnever\b/.test(h.messageText) &&
    calls.some(({ call }) => h.virtualStart !== undefined && h.virtualStart >= call.getStart(file) && h.virtualStart < call.end))
    .map(h => ({ index: h.index, replacement: null }))
  return { diagnostics, replaceDiagnostics }
}

/**
 * The host narrows the subject on every arm's failure; chapter 004 does not for `and`, `not`, guards, user predicates,
 * and open/ordinary classes. Adds back what such an arm's failure took away, unless a later arm covers it.
 */
async function addBack(t: typeof ts, call: ts.CallExpression, subject: string, left: string, declared: string | undefined,
  typeAt: (node: ts.Node) => Promise<string | undefined>, uncounted: ReadonlySet<ts.Node>): Promise<string> {
  const list = arms(t, call)
  if (!list.length || !declared) return left
  const before = await Promise.all(list.map((arm, i) => i === 0 ? declared : (async () => { const r = firstReference(t, arm.expression, subject); return r ? typeAt(r) : undefined })()))
  const tests = list.map(arm => covers(t, arm.expression, subject, uncounted))
  const result = expand(left)
  for (let i = 0; i < list.length; i++) {
    const cond = list[i].expression
    const combinedAnd = hasCombinedObjectAnd(cond.getText())
    const hasUncov = hasUncovered(t, cond, uncounted) || combinedAnd
    if (!hasUncov) continue
    const cov = combinedAnd ? new Set<string>() : tests[i]
    const now = before[i], next = i + 1 < list.length ? before[i + 1] : left
    if (cov === "host" || now === undefined || next === undefined) continue
    const later = tests.slice(i + 1)
    if (later.includes("host")) {
      // Later arm uses host narrowing (e.g. a closed error class `when Gone:` after an open class `when Missing:`):
      // restore only the members removed by THIS uncounted arm that aren't removed by a later counted arm.
      const removedHere = expand(now).filter(m => !expand(next).includes(m))
      const removedLater = new Set<string>()
      for (let j = i + 1; j < list.length; j++) {
        if (hasUncovered(t, list[j].expression, uncounted) || hasCombinedObjectAnd(list[j].expression.getText())) continue
        const jNow = before[j], jNext = j + 1 < list.length ? before[j + 1] : left
        if (jNow !== undefined && jNext !== undefined) {
          for (const m of expand(jNow)) if (!expand(jNext).includes(m)) removedLater.add(m)
        }
      }
      for (const m of removedHere) if (!cov.has(m) && !removedLater.has(m) && !result.includes(m)) result.push(m)
      continue
    }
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
  // The lowering replaces `return match (s) {` with `{ const $matchCache = ...; void s;`, so `block` can start just
  // after the `match (` token in original coordinates. Find the last `match (` on the same statement just before `start`.
  const lookback = Math.max(0, start - 64)
  const before = ctx.originalText.slice(lookback, Math.min(ctx.originalText.length, start + 16))
  let last: RegExpExecArray | null = null
  for (const m of before.matchAll(/\bmatch\s*\(/g)) last = m
  if (last && last.index !== undefined) return { start: lookback + last.index, length: 5 }
  const at = ctx.virtual.toOriginal(call.getStart(file), call.end)
  return { start: at.start, length: Math.max(0, at.end - at.start) }
}
