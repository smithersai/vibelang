// Effect lint rules over the lowered file. EK38xx are Effect's language-service rules VibeLang imports (VIP-38),
// under their EK38 codes. They are off until a project turns them on through the `rules` option, as the
// @effect/language-service plugin did ({ "EK3801": "error", "EK3833": "suggestion" }). EK4901-EK4906 are the
// Layer 1 Effect 4 static checks (feat/effect-static-checks, effect_checks.go), each with its deterministic fix in
// source coordinates; a fix is offered only where the source maps verbatim. EK4901, EK4905 and EK4906 on a
// directive other than vibelang-ignore are opt-in, as there.
import type ts from "typescript"
import type { DiagnosticFix } from "vibelang-lang-mapper"
import { bodyGenerator, File, format, isGenerator, isHelper, pathOf, short, skipParens } from "./code.ts"

const FLOATING = "floatingEffect: This Effect value is neither yielded nor used in an assignment."
const SLEEP_ZERO = "Consider `Effect.yieldNow` for cooperative yielding instead of sleeping for zero duration. effect(effectSleepZeroToYieldNow)"
const NATIVE_ERROR = "This class extends the native `Error` type directly. Untagged native errors lose distinction in the Effect failure channel. effect(extendsNativeError)"
const NON_FINITE = "Schema literal values must be finite numbers; `{0}` throws during schema construction. Use a finite literal or model non-finite values with a refined Schema.Number. effect(schemaLiteralNonFinite)"
const ARROW_BLOCK = "This arrow function block only returns an expression and can use a concise body. effect(unnecessaryArrowBlock)"
const EK4901 = "{0} compiles a Schema inside a function body; hoist it to module top level as a constant."
const EK4903 = "Layer.effect with Effect.succeed builds a pure service; write {0} instead."
const EK4904 = "This wrapper lambda forwards directly to {0}; pass {0} directly."
const EK4905 = "Barrel import from \"effect\" loads the whole package; import each module from its \"effect/<Module>\" subpath instead."
const EK4906 = "Diagnostic suppression directive {0} must include a reason after \"--\"."

const SCHEMA_COMPILERS = /^(decode|encode)(Unknown)?(Sync|Effect|Option|Exit|Promise|Result)$|^is$|^asserts$/

/** A single-edit fix replacing a verbatim-mapped node's source with text. */
function replaceFix(f: File, node: ts.Node, text: string, description: string): DiagnosticFix[] {
  const span = f.span(node)
  return span.exact ? [{ description, edits: [{ start: span.start, length: span.end - span.start, newText: text }] }] : []
}

const EFFECT_CONSTRUCTORS = new Set(["succeed", "fail", "die", "sync", "suspend", "try", "tryPromise", "promise", "sleep", "log", "logDebug", "logError", "logInfo", "logWarning", "all", "forEach", "race", "raceAll", "yieldNow", "interrupt", "never", "void"])

function inModuleDeclWithEffectImport(t: typeof ts, node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (t.isModuleBlock(n)) {
      return n.statements.some(s => t.isImportDeclaration(s) && t.isStringLiteral(s.moduleSpecifier) && /^effect(\/Effect)?$/.test(s.moduleSpecifier.text))
    }
  }
  return false
}

async function floating(f: File, statement: ts.ExpressionStatement): Promise<void> {
  const t = f.t, e = skipParens(t, statement.expression)
  if (!(t.isIdentifier(e) || t.isPropertyAccessExpression(e) || t.isCallExpression(e) && !isHelper(t, e.expression, "$run") && !isHelper(t, e.expression, "$noMatch"))) return
  const type = await f.expressionType(e)
  if (type && /^(Effect\.)?Effect</.test(type)) { f.report(e, 3801, FLOATING, { category: "off" }); return }
  // Inside an unlowered `module` block, tsgo cannot resolve `import { Effect } from "effect"`; recognize direct Effect.<fn>(...) calls.
  if ((!type || type === "any") && t.isCallExpression(e) && t.isPropertyAccessExpression(e.expression) && t.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === "Effect" && EFFECT_CONSTRUCTORS.has(e.expression.name.text) && inModuleDeclWithEffectImport(t, statement)) {
    f.report(e, 3801, FLOATING, { category: "off" })
  }
}

function sleepZero(f: File, call: ts.CallExpression): void {
  const t = f.t
  if (pathOf(t, call.expression) !== "Effect.sleep" || call.arguments.length !== 1) return
  const arg = skipParens(t, call.arguments[0])
  const zero = t.isNumericLiteral(arg) && Number(arg.text) === 0 || t.isStringLiteral(arg) && /^0+(\.0+)?\s*\w*$/.test(arg.text) || pathOf(t, arg) === "Duration.zero"
  if (zero) f.report(call, 3833, SLEEP_ZERO, { category: "off" })
}

function nonFinite(f: File, call: ts.CallExpression): void {
  const t = f.t, callee = pathOf(t, call.expression)
  if (callee !== "Schema.Literal" && callee !== "Schema.Literals") return
  const values = call.arguments.flatMap(a => t.isArrayLiteralExpression(a) ? [...a.elements] : [a])
  for (const v of values) {
    const e = skipParens(t, v), inner = t.isPrefixUnaryExpression(e) ? e.operand : e
    if (t.isIdentifier(inner) && (inner.text === "Infinity" || inner.text === "NaN") || /^(Number\.)(POSITIVE_INFINITY|NEGATIVE_INFINITY|NaN)$/.test(pathOf(t, inner as ts.Expression))) {
      f.report(v, 38108, format(NON_FINITE, f.text(v)), { category: "off" })
    }
  }
}

function arrowBlock(f: File, fn: ts.ArrowFunction | ts.FunctionExpression): void {
  const t = f.t
  // An effect arrow's block is its generator's body; an effect block (a bare $gen) has braces as its syntax.
  const own = t.isArrowFunction(fn) && t.isBlock(fn.body) ? fn.body : isGenerator(t, fn) && bodyGenerator(t, fn) && t.isArrowFunction(bodyGenerator(t, fn)!) ? fn.body : undefined
  if (!own || own.statements.length !== 1) return
  const only = own.statements[0]
  if (!t.isReturnStatement(only) || !only.expression || t.isObjectLiteralExpression(skipParens(t, only.expression))) return
  // Reported at the block's `{` in the source (an effect arrow's generator body starts in synthesized text).
  const span = f.span(own), text = f.ctx.originalText
  let start = span.start
  while (start > 0 && text[start] !== "{" && /\s/.test(text[start - 1] ?? "")) start--
  if (text[start] !== "{" && text[start - 1] === "{") start--
  f.report({ start, end: span.end }, 38123, ARROW_BLOCK, { category: "off" })
}

function layerSucceed(f: File, call: ts.CallExpression): void {
  const t = f.t
  if (!t.isPropertyAccessExpression(call.expression) || pathOf(t, call.expression) !== "Layer.effect" || call.arguments.length !== 2) return
  const inner = skipParens(t, call.arguments[1])
  if (!t.isCallExpression(inner) || pathOf(t, inner.expression) !== "Effect.succeed" || inner.arguments.length !== 1 || call.arguments.some(t.isSpreadElement)) return
  const value = f.text(inner.arguments[0]), tag = f.text(call.arguments[0])
  const suggestion = `Layer.succeed(${short(tag, "…")}, ${short(value, "…")})`
  const name = f.span(call.expression.name), arg = f.span(call.arguments[1])
  const fixes = name.exact && arg.exact ? [{ description: `Replace with ${suggestion}`, edits: [
    { start: name.start, length: name.end - name.start, newText: "succeed" }, { start: arg.start, length: arg.end - arg.start, newText: value }] }] : []
  f.report(call, 4903, format(EK4903, suggestion), { fixes })
}

function schemaIsWrapper(f: File, fn: ts.ArrowFunction | ts.FunctionExpression): void {
  const t = f.t
  if (fn.type || fn.asteriskToken || fn.modifiers?.length || fn.parameters.length !== 1 || isGenerator(t, fn)) return
  const param = fn.parameters[0]
  if (param.dotDotDotToken || param.initializer || !t.isIdentifier(param.name)) return
  const name = param.name.text
  const body = t.isBlock(fn.body) ? fn.body.statements.length === 1 && t.isReturnStatement(fn.body.statements[0]) ? fn.body.statements[0].expression : undefined : fn.body
  const outer = body && skipParens(t, body)
  if (!outer || !t.isCallExpression(outer) || outer.arguments.length !== 1) return
  const forwarded = skipParens(t, outer.arguments[0])
  if (!t.isIdentifier(forwarded) || forwarded.text !== name) return
  const inner = skipParens(t, outer.expression)
  if (!t.isCallExpression(inner) || !inner.arguments.length || !/^(Schema|SchemaParser)\.is$/.test(pathOf(t, inner.expression))) return
  if (new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`).test(inner.getText(f.ast))) return
  const text = f.text(inner)
  f.report(fn, 4904, format(EK4904, short(text, "Schema.is(…)")), { fixes: replaceFix(f, fn, text, `Replace wrapper lambda with ${short(text, "Schema.is(…)")}`) })
}

/** EK4901: `Schema.decodeUnknownSync(Foo)` in a function body, hoistable when it reads only module-level names. */
function inlineSchema(f: File, call: ts.CallExpression, words: Set<string>): void {
  const t = f.t, path = pathOf(t, call.expression)
  const m = /^(Schema|SchemaParser)\.(\w+)$/.exec(path)
  if (!m || !SCHEMA_COMPILERS.test(m[2]) || !call.arguments.length || call.arguments.length > 2 || m[2] === "asserts" && call.arguments.length !== 1) return
  let top: ts.Node = call, inBody = false
  for (; top.parent && !t.isSourceFile(top.parent); top = top.parent) if (t.isFunctionLike(top.parent) && (top.parent as ts.FunctionLikeDeclaration).body === top) inBody = true
  if (!inBody || isHelperGen(t, call)) return
  const moduleNames = new Set(f.ast.statements.flatMap(s => t.isVariableStatement(s) ? s.declarationList.declarations.flatMap(d => t.isIdentifier(d.name) ? [d.name.text] : [])
    : t.isImportDeclaration(s) ? importedNames(t, s) : (t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name ? [s.name.text] : []))
  const hoistable = call.arguments.every(a => { let r: ts.Expression = skipParens(t, a); while (t.isPropertyAccessExpression(r)) r = r.expression; return t.isIdentifier(r) && (moduleNames.has(r.text) || r.text === "Schema") })
  if (!hoistable) return
  const text = f.text(call), arg = pathOf(t, call.arguments[0]).split(".").pop() ?? "schema"
  const prefix = m[2].startsWith("decode") ? "decode" : m[2].startsWith("encode") ? "encode" : m[2]
  let name = prefix + arg.charAt(0).toUpperCase() + arg.slice(1)
  for (let i = 2; words.has(name); i++) name = name.replace(/\d*$/, String(i))
  words.add(name)
  const where = f.span(top), at = f.span(call)
  const lineStart = f.ctx.originalText.lastIndexOf("\n", where.start - 1) + 1
  const fixes = where.exact && at.exact ? [{ description: `Hoist ${short(text, `Schema.${m[2]}(…)`)} to top-level const ${name}`, edits: [
    { start: lineStart, length: 0, newText: `const ${name} = ${text}\n` }, { start: at.start, length: at.end - at.start, newText: name }] }] : []
  f.report(call, 4901, format(EK4901, short(text, `Schema.${m[2]}(…)`)), { category: "off", fixes })
}

const isHelperGen = (t: typeof ts, node: ts.Node): boolean => !!node.parent && t.isCallExpression(node.parent) && isHelper(t, node.parent.expression, "$gen")

function importedNames(t: typeof ts, s: ts.ImportDeclaration): string[] {
  const c = s.importClause, b = c?.namedBindings
  return [...c?.name ? [c.name.text] : [], ...b && t.isNamedImports(b) ? b.elements.map(e => e.name.text) : b ? [b.name.text] : []]
}

/** EK4905: `import { Effect, pipe } from "effect"` -> `import * as Effect from "effect/Effect"`, the rest kept on "effect". */
function barrelImport(f: File, s: ts.ImportDeclaration): void {
  const t = f.t
  const b = s.importClause?.namedBindings
  if (!t.isStringLiteral(s.moduleSpecifier) || s.moduleSpecifier.text !== "effect" || !b || !t.isNamedImports(b) || !b.elements.length) return
  const quote = s.moduleSpecifier.getText(f.ast)[0], typeOnly = !!s.importClause?.isTypeOnly
  const lines: string[] = [], kept: string[] = []
  for (const e of b.elements) {
    const imported = (e.propertyName ?? e.name).text
    const kw = typeOnly || e.isTypeOnly ? "import type " : "import "
    if (/^[A-Z]/.test(imported) && !e.propertyName) lines.push(`${kw}* as ${e.name.text} from ${quote}effect/${imported}${quote}`)
    else kept.push(e.getText(f.ast))
  }
  if (kept.length) lines.push(`${typeOnly ? "import type " : "import "}{ ${kept.join(", ")} } from ${quote}effect${quote}`)
  const semi = /;\s*$/.test(s.getText(f.ast)) ? ";" : ""
  const fixes = s.importClause?.name ? [] : replaceFix(f, s, lines.map(l => l + semi).join("\n"), "Convert barrel \"effect\" import to subpath imports")
  f.report(s, 4905, EK4905, { category: "off", fixes })
}

const DIRECTIVES: [string, boolean, "always" | "off-rule" | "skip" | "plain"][] = [
  ["@vibelang-ignore", true, "always"], ["vibelang-ignore", true, "always"],
  ["@vibelang-diagnostics-next-line", false, "off-rule"], ["@vibelang-diagnostics", false, "off-rule"],
  ["@effect-diagnostics-next-line", false, "skip"], ["@effect-diagnostics", false, "skip"],
  ["@ts-expect-error", false, "plain"], ["@ts-ignore", false, "plain"], ["@ts-nocheck", false, "plain"],
]

const hasReason = (rest: string): boolean => /(^|[ \t])--[ \t]+\S/.test(rest.trim())
const suppresses = (rest: string, skipFile: boolean): boolean => {
  for (const field of rest.trim().split(/\s+/)) {
    if (field === "--") break
    const value = field.split(":")[1]?.replace(/[:;,.]+$/, "")
    if (value === "off" || skipFile && value === "skip-file") return true
  }
  return false
}

/** EK4906: a suppression comment without `-- <reason>`; always for vibelang-ignore, opt-in for the others. */
function suppressions(f: File): void {
  const text = f.ctx.originalText
  if (!/vibelang-ignore|@vibelang-diagnostics|@effect-diagnostics|@ts-(expect-error|ignore|nocheck)/.test(text)) return
  for (const comment of text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)) {
    let offset = comment.index
    for (const raw of comment[0].split("\n")) {
      const body = raw.trim().replace(/\*\/$/, "").trim().replace(/^\/\/+|^\/\*+|^\*+/, "").trim()
      for (const [prefix, always, kind] of DIRECTIVES) {
        if (!body.startsWith(prefix)) continue
        const rest = body.slice(prefix.length)
        if (rest && !/^[ \t:-]/.test(rest)) continue
        const missing = !hasReason(rest) && (kind === "always" || kind === "plain" || suppresses(rest, kind === "skip"))
        if (missing) {
          const lead = raw.length - raw.trimStart().length
          f.report({ start: offset + lead, end: offset + raw.trimEnd().length }, 4906, format(EK4906, prefix), always ? {} : { category: "off" })
        }
        break
      }
      offset += raw.length + 1
    }
  }
}

export async function lint(f: File): Promise<void> {
  const t = f.t
  const pending: Promise<void>[] = []
  const words = new Set(f.ctx.virtual.text.match(/[\w$]+/g) ?? [])
  const visit = (node: ts.Node): void => {
    if (t.isExpressionStatement(node)) pending.push(floating(f, node))
    else if (t.isCallExpression(node)) { sleepZero(f, node); nonFinite(f, node); layerSucceed(f, node); inlineSchema(f, node, words) }
    else if (t.isArrowFunction(node) || t.isFunctionExpression(node)) { arrowBlock(f, node); schemaIsWrapper(f, node) }
    else if (t.isClassLike(node) && node.heritageClauses?.some(h => h.token === t.SyntaxKind.ExtendsKeyword && h.types.some(e => t.isIdentifier(e.expression) && e.expression.text === "Error"))) {
      f.report(node.name ?? node, 3837, NATIVE_ERROR, { category: "off" })
    } else if (t.isImportDeclaration(node)) barrelImport(f, node)
    t.forEachChild(node, visit)
  }
  t.forEachChild(f.ast, visit)
  suppressions(f)
  await Promise.all(pending)
}
