// Throw tracking (VIP-4, chapter 3) over the lowered file (trust.go, nothrow.go, foreign_throws.go,
// effect_throws.go, globalthrows.go, rethrows_known.go).
// - Synchronous VibeLang code never throws: a `throw` in plain code is always EK0401 (caught or not), and a call
//   known to throw is EK0401 unless caught by a `try/catch` in the same function or admitted by an enclosing call
//   (`Effect.try`, `Effect.tryPromise`, `new Promise`, `@rethrows`, or a `@throws` callback parameter).
// - A plain function whose return type is wholly Effect/Stream/Layer, or an effect function's parameter defaults,
//   also forbids unknown-throwing calls (EK0401).
// - In effect code (outside Effect boundaries), a foreign call without `@throws {never}`, a throwing built-in or
//   curated Effect helper, an `any`/`Function` call, or a `@rethrows` callback that may throw is EK0403.
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import type ts from "typescript"
import type { QueryDeclaration, QueryTypeResult } from "vibelang-lang-mapper"
import { bodyGenerator, File, format, isGenerator, isHelper, nearestFunction, pathOf, skipParens } from "./code.ts"

const THROW_PLAIN = "A 'throw' is not allowed outside effect code: synchronous VibeLang code never throws. Make the function 'effect' (its 'throw' becomes 'Effect.fail'), or keep JavaScript's throw in a 'module' block with '@throws' on the function."
const THROW_TOP = "A 'throw' is not allowed at the top level of a VibeLang module. Run it in an 'effect' function, or move the code to a 'module' block, whose throw is JavaScript's."
const CALL_PLAIN = "'{0}' may throw '{1}', and synchronous VibeLang code never throws. Make the function 'effect' and run the call with 'try Effect.try(() => …)', or move the code to a 'module' block with '@throws' on the function."
const CALL_EFFECT_PARAM = "'{0}' may throw, and an effect function's parameter list runs at the call, before its Effect exists, so nothing there may throw. Compute the value in the body, or move the code to a 'module' block with '@throws' on the function."
const CALL_EFFECT = "'{0}' may throw '{1}'. Wrap the call with 'try Effect.try(() => …)'."
const CALL_EFFECT_UNKNOWN = "Foreign call may throw unknown. Wrap the call with 'try Effect.try(() => …)'."

const PINNED_EFFECT = new Set(["effect", "@effect/platform-browser", "@effect/platform-bun", "@effect/platform-node", "@effect/platform-node-shared"])
const TRUSTED_RUNTIME = new Set(["vibelang-runtime", "vibelang-ts-mapper"])
const EFFECT_UI = new Set(["@effect/ui", "@effect/ui-kit", "@effect/ui-devtools", "@effect/ui-opentui"])
const PLATFORM_PKGS = new Set(["@types/node", "@types/bun", "bun-types", "@types/deno", "undici-types"])
const PLATFORM_GLOBALS = new Set(("fetch XMLHttpRequest EventSource WebSocket setTimeout setInterval setImmediate clearTimeout clearInterval clearImmediate " +
  "queueMicrotask requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback process console crypto performance " +
  "localStorage sessionStorage indexedDB Worker SharedWorker importScripts postMessage document window self navigator location history " +
  "alert confirm prompt matchMedia FileReader AudioContext HTMLElement CSS getComputedStyle ResizeObserver crossOriginIsolated " +
  "addEventListener removeEventListener dispatchEvent require module exports __dirname __filename Buffer Bun Deno global caches BroadcastChannel").split(" "))
const LOWERING_HELPERS = new Set(["$run", "$try", "$gen", "$produce", "$fail", "$catch", "$is", "$extract", "$noMatch", "$matchCache", "$task", "$workflow", "$handoff", "$service", "$errorSubclass", "$scoped", "$emit", "$provide", "$each", "$await", "$relates", "$relation"])
const BOUNDARY_EFFECT_APIS = new Set(["try_", "try", "tryPromise", "sync", "promise", "callback"])
const ADMITTING_TRY_APIS = new Set(["try_", "try", "tryPromise"])

/** JavaScript's globals that may throw (globalthrows.go globalThrowsCurated). */
const GLOBAL_THROWS: Record<string, string> = {
  "AbortSignal.throwIfAborted": "unknown", "BigIntConstructor()": "SyntaxError | RangeError", "FunctionConstructor()": "SyntaxError",
  "Headers.append": "TypeError", "Headers.set": "TypeError", "Intl.getCanonicalLocales": "RangeError", "Intl.supportedValuesOf": "RangeError",
  "JSON.parse": "SyntaxError", "JSON.stringify": "TypeError", "Number.toFixed": "RangeError", "RegExpConstructor()": "SyntaxError",
  "String.repeat": "RangeError", "TextDecoder.decode": "TypeError", "Uint8Array.setFromBase64": "SyntaxError", "Uint8Array.setFromHex": "SyntaxError",
  "Uint8ArrayConstructor.fromBase64": "SyntaxError", "Uint8ArrayConstructor.fromHex": "SyntaxError", "atob": "DOMException", "btoa": "DOMException",
  "decodeURI": "URIError", "decodeURIComponent": "URIError", "encodeURI": "URIError", "encodeURIComponent": "URIError", "eval": "unknown",
  "structuredClone": "DOMException",
}
const DOM_PURE_CONTAINERS = new Set(["TextEncoder", "TextDecoder", "URL", "URLSearchParams", "Headers", "AbortController", "AbortSignal", "Request", "Response", "Blob", "FormData"])
const INTL_LOCALES = /^Intl\.(Collator|DateTimeFormat|DisplayNames|DurationFormat|ListFormat|NumberFormat|PluralRules|RelativeTimeFormat|Segmenter)\.supportedLocalesOf$/
const TEMPORAL_FROM = /^Temporal\.(Duration|Instant|PlainDate|PlainDateTime|PlainMonthDay|PlainTime|PlainYearMonth|ZonedDateTime)(Constructor)?\.from$/

/** Pinned Effect package callables whose purpose is to throw (effect_throws.go effectThrowsCurated). */
const EFFECT_CURATED: Record<string, string> = {
  "effect/dist/Effect:runSync": "unknown",
  "effect/dist/Schema:decodeUnknownSync()": "SchemaError", "effect/dist/Schema:decodeSync()": "SchemaError",
  "effect/dist/Schema:encodeUnknownSync()": "SchemaError", "effect/dist/Schema:encodeSync()": "SchemaError", "effect/dist/Schema:asserts": "Error",
  "effect/dist/SchemaParser:decodeUnknownSync()": "Error", "effect/dist/SchemaParser:decodeSync()": "Error",
  "effect/dist/SchemaParser:encodeUnknownSync()": "Error", "effect/dist/SchemaParser:encodeSync()": "Error", "effect/dist/SchemaParser:asserts": "Error",
  "effect/dist/encoding/SchemaBinary:Parser.feedSync": "SchemaError", "effect/dist/encoding/SchemaBinary:Parser.endSync": "SchemaError",
  "effect/dist/encoding/SchemaBinary:Encoder.encode": "SchemaError", "effect/dist/encoding/SchemaBinary:Encoder.encodeMany": "SchemaError",
  "effect/dist/cluster/Runner:Runner.decodeSync": "SchemaError", "effect/dist/cluster/Runner:Runner.encodeSync": "SchemaError",
  "effect/dist/Option:getOrThrow": "Error", "effect/dist/Option:getOrThrowWith()": "unknown", "effect/dist/Option:getOrThrowWith()()": "unknown",
  "effect/dist/Result:getOrThrow": "unknown", "effect/dist/Result:getOrThrowWith()": "unknown", "effect/dist/Result:getOrThrowWith()()": "unknown",
  "effect/dist/UndefinedOr:getOrThrow": "Error", "effect/dist/UndefinedOr:getOrThrowWith()": "unknown", "effect/dist/UndefinedOr:getOrThrowWith()()": "unknown",
  "effect/dist/reactivity/AsyncResult:getOrThrow": "NoSuchElementError", "effect/dist/Redacted:value": "Error",
  "effect/dist/DateTime:fromDateUnsafe": "IllegalArgumentError", "effect/dist/DateTime:makeUnsafe": "IllegalArgumentError",
  "effect/dist/DateTime:makeZonedUnsafe": "IllegalArgumentError | RangeError", "effect/dist/DateTime:setZoneNamedUnsafe()": "IllegalArgumentError",
  "effect/dist/DateTime:setZoneNamedUnsafe()()": "IllegalArgumentError", "effect/dist/DateTime:zoneMakeNamedUnsafe": "IllegalArgumentError",
  "effect/dist/Duration:fromInputUnsafe": "Error", "effect/dist/Duration:toNanosUnsafe": "Error",
  "effect/dist/ByteSize:fromInputUnsafe": "Error", "effect/dist/ByteSize:fromStringUnsafe": "Error",
  "effect/dist/ByteSize:subtractUnsafe()": "Error", "effect/dist/ByteSize:subtractUnsafe()()": "Error", "effect/dist/ByteSize:toNumberUnsafe": "Error",
  "effect/dist/BigDecimal:fromStringUnsafe": "Error", "effect/dist/BigDecimal:fromNumberUnsafe": "RangeError",
  "effect/dist/BigDecimal:divideUnsafe()": "RangeError", "effect/dist/BigDecimal:divideUnsafe()()": "RangeError",
  "effect/dist/BigDecimal:remainderUnsafe()": "RangeError", "effect/dist/BigDecimal:remainderUnsafe()()": "RangeError",
  "effect/dist/BigInt:divideUnsafe()": "RangeError", "effect/dist/BigInt:divideUnsafe()()": "RangeError",
  "effect/dist/BigInt:nthRootUnsafe()": "RangeError", "effect/dist/BigInt:nthRootUnsafe()()": "RangeError", "effect/dist/BigInt:sqrtUnsafe": "RangeError",
  "effect/dist/Rational:divideUnsafe()": "RangeError", "effect/dist/Rational:divideUnsafe()()": "RangeError",
  "effect/dist/Rational:fromNumberUnsafe": "RangeError", "effect/dist/Rational:fromStringUnsafe": "Error", "effect/dist/Rational:makeUnsafe": "RangeError",
  "effect/dist/Rational:nthRootUnsafe()": "RangeError", "effect/dist/Rational:nthRootUnsafe()()": "RangeError",
  "effect/dist/Rational:powUnsafe()": "RangeError", "effect/dist/Rational:powUnsafe()()": "RangeError",
  "effect/dist/Number:divideUnsafe()": "RangeError", "effect/dist/Number:divideUnsafe()()": "RangeError",
  "effect/dist/Array:getUnsafe()": "Error", "effect/dist/Array:getUnsafe()()": "Error",
  "effect/dist/Chunk:getUnsafe()": "Error", "effect/dist/Chunk:getUnsafe()()": "Error",
  "effect/dist/Chunk:headUnsafe": "Error", "effect/dist/Chunk:lastUnsafe": "Error",
  "effect/dist/HashMap:getUnsafe()": "Error", "effect/dist/HashMap:getUnsafe()()": "Error",
  "effect/dist/Iterable:headUnsafe": "Error", "effect/dist/Trie:getUnsafe()": "Error", "effect/dist/Trie:getUnsafe()()": "Error",
  "effect/dist/Context:getUnsafe()": "Error", "effect/dist/Context:getUnsafe()()": "Error",
  "effect/dist/Cron:parseUnsafe": "CronParseError", "effect/dist/SemVer:parseUnsafe": "SemVerError",
  "effect/dist/SemVer:fromInputUnsafe": "SemVerError", "effect/dist/SemVerRange:parseUnsafe": "SemVerError",
  "effect/dist/SemVerRange:fromInputUnsafe": "SemVerError", "effect/dist/ai/Tool:unsafeSecureJsonParse": "SyntaxError",
  "effect/dist/encoding/Yaml:parse": "SyntaxError", "effect/dist/crypto/SecureRandom:randomBytesUnsafe": "RangeError",
  "effect/dist/eventlog/EventJournal:makeEntryIdUnsafe": "RangeError",
  "effect/dist/eventlog/EventLog:decodeIdentityString": "SchemaError", "effect/dist/eventlog/EventLog:encodeIdentityString": "SchemaError | Error",
  "effect/dist/rpc/RpcSerialization:Parser.decode": "unknown", "effect/dist/rpc/RpcSerialization:Parser.encode": "unknown",
  "effect/dist/http/Cookies:makeCookieUnsafe": "CookiesError",
  "effect/dist/http/Cookies:setUnsafe()": "CookiesError", "effect/dist/http/Cookies:setUnsafe()()": "CookiesError",
  "effect/dist/http/Cookies:setAllUnsafe()": "CookiesError", "effect/dist/http/Cookies:setAllUnsafe()()": "CookiesError",
  "effect/dist/http/Cookies:expireCookieUnsafe()": "CookiesError", "effect/dist/http/Cookies:expireCookieUnsafe()()": "CookiesError",
  "effect/dist/http/HttpBody:jsonUnsafe": "TypeError",
  "effect/dist/http/HttpClientRequest:bodyJsonUnsafe()": "TypeError", "effect/dist/http/HttpClientRequest:bodyJsonUnsafe()()": "TypeError",
  "effect/dist/http/HttpServerResponse:jsonUnsafe": "TypeError",
  "effect/dist/http/HttpServerResponse:setCookieUnsafe()": "CookiesError", "effect/dist/http/HttpServerResponse:setCookieUnsafe()()": "CookiesError",
  "effect/dist/http/HttpServerResponse:setCookiesUnsafe()": "CookiesError", "effect/dist/http/HttpServerResponse:setCookiesUnsafe()()": "CookiesError",
  "effect/dist/http/HttpServerResponse:expireCookieUnsafe()": "CookiesError", "effect/dist/http/HttpServerResponse:expireCookieUnsafe()()": "CookiesError",
  "@effect/platform-node-shared/dist/NodeDns:domainNameFromResolverUnsafe": "NetAddressError",
  "effect/dist/net/Dns:makeRecordUnsafe": "NetAddressError",
  "effect/dist/net/Host:domainNameFromInputUnsafe": "NetAddressError", "effect/dist/net/Host:domainNameFromStringUnsafe": "NetAddressError",
  "effect/dist/net/Host:hostFromInputUnsafe": "NetAddressError", "effect/dist/net/Host:hostFromStringUnsafe": "NetAddressError",
  "effect/dist/net/Host:hostPortFromInputUnsafe": "NetAddressError", "effect/dist/net/Host:hostPortFromStringUnsafe": "NetAddressError",
  "effect/dist/net/Host:hostPortUnsafe": "NetAddressError",
  "effect/dist/net/IpInterface:fromInputUnsafe": "NetAddressError", "effect/dist/net/IpInterface:fromStringUnsafe": "NetAddressError",
  "effect/dist/net/IpInterface:makeUnsafe": "NetAddressError",
  "effect/dist/net/IpNetwork:fromAddressUnsafe": "NetAddressError", "effect/dist/net/IpNetwork:fromInputUnsafe": "NetAddressError",
  "effect/dist/net/IpNetwork:fromStringUnsafe": "NetAddressError", "effect/dist/net/IpNetwork:makeUnsafe": "NetAddressError",
  "effect/dist/net/NetAddress:formatUrlUnsafe": "NetAddressError", "effect/dist/net/NetAddress:inetAddressFromInputUnsafe": "NetAddressError",
  "effect/dist/net/NetAddress:inetAddressFromIpStringUnsafe": "NetAddressError", "effect/dist/net/NetAddress:inetAddressFromNativeUnsafe": "Error",
  "effect/dist/net/NetAddress:inetAddressFromStringUnsafe": "NetAddressError", "effect/dist/net/NetAddress:inetAddressUnsafe": "NetAddressError",
  "effect/dist/net/NetAddress:ipFromInputUnsafe": "NetAddressError", "effect/dist/net/NetAddress:ipFromStringUnsafe": "NetAddressError",
  "effect/dist/net/NetAddress:macAddressFromInputUnsafe": "NetAddressError", "effect/dist/net/NetAddress:macAddressFromStringUnsafe": "NetAddressError",
  "effect/dist/net/NetAddress:socketAddressFromInputUnsafe": "NetAddressError",
  "effect/dist/chat/ChatInteraction:encodeValue": "SchemaError | Error",
  "effect/dist/observability/OtlpResource:serviceNameUnsafe": "Error",
}

const SHIPPED_RETHROWS_ARRAYS = new Set(["Array", "ReadonlyArray", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"])
const SHIPPED_RETHROWS_COLLECTIONS = new Set(["Map", "ReadonlyMap", "Set", "ReadonlySet", "CSSNumericArray"])
const SHIPPED_RETHROWS: Record<string, string> = {
  map: "callbackfn", flatMap: "callback", forEach: "callbackfn", filter: "predicate",
  find: "predicate", findIndex: "predicate", findLast: "predicate", findLastIndex: "predicate",
  some: "predicate", every: "predicate", sort: "compareFn", toSorted: "compareFn",
  reduce: "callbackfn", reduceRight: "callbackfn", from: "mapfn",
}

// ---------------------------------------------------------------- cached file / package helpers

const pkgCache = new Map<string, { root: string; name: string }>()
function packageInfo(fileName: string): { root: string; name: string } {
  for (let dir = dirname(fileName); ; dir = dirname(dir)) {
    const cached = pkgCache.get(dir)
    if (cached) return cached
    const manifest = join(dir, "package.json")
    if (existsSync(manifest)) {
      let name = ""
      try { name = JSON.parse(readFileSync(manifest, "utf8")).name ?? "" } catch { name = "" }
      const info = { root: dir, name }
      pkgCache.set(dir, info)
      return info
    }
    const parent = dirname(dir)
    if (parent === dir) { const empty = { root: "", name: "" }; pkgCache.set(dir, empty); return empty }
  }
}

const fileAstCache = new Map<string, ts.SourceFile | null>()
function parseDiskFile(t: typeof ts, fileName: string): ts.SourceFile | undefined {
  let hit = fileAstCache.get(fileName)
  if (hit === undefined) {
    if (!existsSync(fileName)) { fileAstCache.set(fileName, null); return undefined }
    try { hit = t.createSourceFile(fileName, readFileSync(fileName, "utf8"), t.ScriptTarget.Latest, true) } catch { hit = null }
    fileAstCache.set(fileName, hit)
  }
  return hit ?? undefined
}

function isVibeSourceFile(fileName: string): boolean {
  if (/\.vibex?$/.test(fileName)) return true
  if (!/\.[cm]?tsx?$/.test(fileName) || /\.d\.[cm]?ts$/.test(fileName) || !existsSync(fileName)) return false
  try { return /^\s*\/\/\s*@vibe\b/m.test(readFileSync(fileName, "utf8").slice(0, 400)) } catch { return false }
}

/** Converts a UTF-8 byte offset in `text` to a UTF-16 code-unit offset. */
function utf8ToUtf16(text: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0
  let bytes = 0, i = 0
  while (i < text.length && bytes < byteOffset) {
    const cp = text.codePointAt(i)!
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
    i += cp >= 0x10000 ? 2 : 1
  }
  return i
}

/** Whether a declaration at `start` (UTF-8 byte offset) in a `.vibe` file lives inside a `module` block. */
function declInModuleBlock(t: typeof ts, decl: QueryDeclaration, currentFile?: ts.SourceFile, currentFileName?: string): boolean {
  const sf = decl.fileName === currentFileName ? currentFile : parseDiskFile(t, decl.fileName)
  if (!sf) return false
  const dStart = utf8ToUtf16(sf.text, decl.start), dEnd = utf8ToUtf16(sf.text, decl.end)
  let inside = false
  const walk = (n: ts.Node): void => {
    if (t.isModuleDeclaration(n) && n.getStart(sf) <= dStart && dEnd <= n.end) { inside = true; return }
    if (!inside && n.pos <= dStart && dEnd <= n.end) t.forEachChild(n, walk)
  }
  t.forEachChild(sf, walk)
  return inside
}

/** Locate the AST node in `sf` corresponding to a QueryDeclaration (converting UTF-8 byte offsets to UTF-16). */
function findDeclNode(t: typeof ts, sf: ts.SourceFile, decl: QueryDeclaration): ts.Node | undefined {
  const dStart = utf8ToUtf16(sf.text, decl.start), dEnd = utf8ToUtf16(sf.text, decl.end)
  let target: ts.Node | undefined
  const find = (n: ts.Node): void => {
    const s = n.getStart(sf)
    if (s === dStart && n.end === dEnd) { target = n; return }
    if (s <= dStart && dEnd <= n.end) t.forEachChild(n, find)
  }
  t.forEachChild(sf, find)
  return target
}

/** Whether `decl` is a FunctionType directly inside a TypeAliasDeclaration (whose JSDoc does NOT attach per ch. 3). */
function isTypeAliasFunctionType(t: typeof ts, decl: QueryDeclaration): boolean {
  if (decl.kind !== "FunctionType" || decl.defaultLibrary) return false
  const sf = parseDiskFile(t, decl.fileName)
  if (!sf) return false
  const node = findDeclNode(t, sf, decl)
  for (let p = node?.parent; p; p = p.parent) {
    if (t.isParenthesizedTypeNode(p)) continue
    return t.isTypeAliasDeclaration(p)
  }
  return false
}

/** Computes Go's `effectKey` for a declaration inside a pinned Effect `.d.ts` file. */
function effectTableKeyFor(t: typeof ts, decl: QueryDeclaration): { key: string; factory: boolean } | undefined {
  const { root, name } = packageInfo(decl.fileName)
  if (!root || !PINNED_EFFECT.has(name)) return undefined
  const rel = decl.fileName.slice(root.length + 1).replace(/\.(d\.[cm]?ts|[cm]?[tj]sx?)$/, "")
  const mod = `${name}/${rel}`
  const sf = parseDiskFile(t, decl.fileName)
  if (!sf) return undefined
  const target = findDeclNode(t, sf, decl)
  if (!target) return undefined

  const namedType = (fnType: ts.Node): boolean => {
    let top = fnType
    while (top.parent && (t.isParenthesizedTypeNode(top.parent) || t.isUnionTypeNode(top.parent) || t.isIntersectionTypeNode(top.parent))) top = top.parent
    const holder = top.parent
    if (!holder) return false
    return (t.isVariableDeclaration(holder) || t.isPropertySignature(holder) || t.isPropertyDeclaration(holder) ||
      t.isParameter(holder) || t.isTypeAliasDeclaration(holder)) && (holder as { type?: ts.TypeNode }).type === top
  }

  const parts: string[] = []
  for (let n: ts.Node | undefined = target; n && !t.isSourceFile(n); n = n.parent) {
    if (t.isFunctionTypeNode(n) || t.isConstructorTypeNode(n) || t.isCallSignatureDeclaration(n) || t.isConstructSignatureDeclaration(n) || t.isConstructorDeclaration(n)) {
      if (!t.isFunctionTypeNode(n) || !namedType(n)) parts.push("()")
    } else if (t.isModuleDeclaration(n)) {
      if (!(n.flags & t.NodeFlags.GlobalAugmentation)) parts.push(n.name.text)
    } else if (t.isFunctionDeclaration(n) || t.isMethodSignature(n) || t.isMethodDeclaration(n) || t.isPropertySignature(n) ||
      t.isPropertyDeclaration(n) || t.isVariableDeclaration(n) || t.isInterfaceDeclaration(n) || t.isClassDeclaration(n) ||
      t.isTypeAliasDeclaration(n) || t.isEnumDeclaration(n) || t.isParameter(n) || t.isGetAccessorDeclaration(n)) {
      const nm = n.name
      if (nm && (t.isIdentifier(nm) || t.isStringLiteral(nm) || t.isPrivateIdentifier(nm) || t.isNumericLiteral(nm))) parts.push(nm.text)
      else if (nm && t.isComputedPropertyName(nm)) parts.push(`[${nm.expression.getText(sf).trim()}]`)
    }
  }
  let keyPart = ""
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i] !== "()" && keyPart) keyPart += "."
    keyPart += parts[i]
  }
  const full = `${mod}:${keyPart}`
  const factory = t.isCallSignatureDeclaration(target) && !!target.type && t.isFunctionTypeNode(target.type) && `${full}()` in EFFECT_CURATED
  return { key: full, factory }
}

function effectUIThrowsName(name: string): boolean {
  const clean = name.replace(/(\(\))+$/, "")
  if (!clean) return false
  if (clean.endsWith("Unsafe") || clean.includes("OrThrow")) return true
  if ((clean.startsWith("decode") || clean.startsWith("encode")) && clean.endsWith("Sync")) return true
  return clean === "asserts" || clean.length > 7 && clean.startsWith("asserts") && clean[7] >= "A" && clean[7] <= "Z"
}

// ---------------------------------------------------------------- JSDoc parsing

interface ThrowsContract {
  readonly written: boolean
  readonly bound: string // "" for @throws {never}, "unknown" for unknown/any, else written type(s)
  readonly unknown: boolean
}

function parseThrowsJSDoc(jsDocs: readonly string[] | undefined): ThrowsContract {
  if (!jsDocs?.length) return { written: false, bound: "", unknown: false }
  let hasTypedThrows = false, hasTrusted = false, unknown = false
  const bounds: string[] = []
  const untypedThrows: boolean[] = []
  for (const doc of jsDocs) {
    if (/@vibelang[ \t]+trusted\b/.test(doc)) hasTrusted = true
    for (const m of doc.matchAll(/@(?:throws|exception)\b(?:\s*\{([^}]*)\})?/g)) {
      const raw = m[1]?.trim()
      if (!raw) { untypedThrows.push(true); continue }
      hasTypedThrows = true
      if (raw === "unknown" || raw === "any") { unknown = true; continue }
      if (raw === "never") continue
      bounds.push(raw)
    }
  }
  if (!hasTypedThrows) {
    if (hasTrusted) return { written: true, bound: "", unknown: false }
    return { written: false, bound: "", unknown: false }
  }
  if (unknown || untypedThrows.length > 0) return { written: true, bound: "unknown", unknown: true }
  return { written: true, bound: bounds.join(" | "), unknown: false }
}

/** Parses `@rethrows <ident>` tags from JSDoc, decoding unicode escapes via TypeScript's scanner. */
function parseRethrowsJSDoc(t: typeof ts, jsDocs: readonly string[] | undefined): Set<string> {
  const names = new Set<string>()
  if (!jsDocs?.length) return names
  for (const doc of jsDocs) {
    for (const m of doc.matchAll(/@rethrows[ \t]+/g)) {
      const rest = doc.slice(m.index + m[0].length)
      const scanner = t.createScanner(t.ScriptTarget.Latest, false, t.LanguageVariant.Standard, rest)
      let hadError = false
      scanner.setOnError(() => { hadError = true })
      const tok = scanner.scan()
      const isIdent = tok === t.SyntaxKind.Identifier || tok >= t.SyntaxKind.FirstKeyword && tok <= t.SyntaxKind.LastKeyword
      if (!hadError && scanner.getTokenStart() === 0 && isIdent) names.add(scanner.getTokenValue())
    }
  }
  return names
}

/** Extracts runtime parameter names from a signature declaration's text (stripping any leading `this:` parameter). */
function declRuntimeParams(t: typeof ts, declText: string): { name: string; rest: boolean }[] {
  const wrapped = /^(?:function|async\s+function|declare\s+function|export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?function)/.test(declText)
    ? declText : `type _X = { ${declText} }`
  let sf = t.createSourceFile("sig.ts", wrapped, t.ScriptTarget.Latest, true)
  let sig: ts.SignatureDeclarationBase | undefined
  const findSig = (n: ts.Node): void => {
    if (sig) return
    if (t.isFunctionDeclaration(n) || t.isFunctionExpression(n) || t.isArrowFunction(n) || t.isMethodDeclaration(n) ||
      t.isMethodSignature(n) || t.isCallSignatureDeclaration(n) || t.isConstructSignatureDeclaration(n) ||
      t.isFunctionTypeNode(n) || t.isConstructorTypeNode(n) || t.isConstructorDeclaration(n)) {
      sig = n; return
    }
    t.forEachChild(n, findSig)
  }
  t.forEachChild(sf, findSig)
  if (!sig) {
    // Try parsing as expression (e.g. arrow function `(a: number) => void` or `foo = (a) => b`).
    sf = t.createSourceFile("sig.ts", `const _x = ${declText}`, t.ScriptTarget.Latest, true)
    t.forEachChild(sf, findSig)
  }
  if (!sig) {
    // Try parsing as type (`(a: number) => void`).
    sf = t.createSourceFile("sig.ts", `type _x = ${declText}`, t.ScriptTarget.Latest, true)
    t.forEachChild(sf, findSig)
  }
  if (!sig) return []
  const params = [...sig.parameters]
  if (params.length && t.isIdentifier(params[0].name) && params[0].name.text === "this") params.shift()
  return params.map(p => ({ name: t.isIdentifier(p.name) ? p.name.text : "", rest: !!p.dotDotDotToken }))
}

// ---------------------------------------------------------------- built-in lib key & TextDecoder check

function libDeclName(decl: QueryDeclaration): string {
  if (decl.kind === "CallSignature") return "()"
  if (decl.kind === "ConstructSignature") return ""
  const m = /^(?:declare\s+)?(?:function\s+|var\s+|const\s+|let\s+)?([\w$]+)/.exec(decl.text.trim())
  return m?.[1] ?? ""
}

function libKey(decl: QueryDeclaration): string {
  const name = libDeclName(decl)
  if (!name) return ""
  if (!decl.containerName) return name
  return name === "()" ? `${decl.containerName}()` : `${decl.containerName}.${name}`
}

function libMethodThrows(key: string, decl: QueryDeclaration): { known: boolean; bound: string } {
  if (key in GLOBAL_THROWS) {
    const bound = GLOBAL_THROWS[key]
    return bound === "unknown" ? { known: false, bound: "unknown" } : { known: true, bound }
  }
  if (INTL_LOCALES.test(key) || TEMPORAL_FROM.test(key)) return { known: true, bound: "RangeError" }
  const base = basename(decl.fileName)
  if (base.startsWith("lib.es") || base.startsWith("lib.decorators")) return { known: true, bound: "" }
  if (decl.containerName && DOM_PURE_CONTAINERS.has(decl.containerName.replace(/Constructor$/, ""))) return { known: true, bound: "" }
  return { known: false, bound: "unknown" }
}

/** globalthrows.go replacingDecoderDecode: `new TextDecoder()` / `new TextDecoder("utf-8", { fatal: false })` throws never. */
function isReplacingTextDecoder(t: typeof ts, ast: ts.SourceFile, call: ts.CallExpression): boolean {
  const callee = skipParens(t, call.expression)
  if (!t.isPropertyAccessExpression(callee) && !t.isElementAccessExpression(callee)) return false
  let recv = skipParens(t, callee.expression)
  if (t.isIdentifier(recv)) {
    // Follow a same-file `const` initializer.
    let found: ts.Expression | undefined
    const walk = (n: ts.Node): void => {
      if (found) return
      if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === (recv as ts.Identifier).text && n.initializer &&
        t.isVariableDeclarationList(n.parent) && (n.parent.flags & t.NodeFlags.Const) !== 0) {
        found = skipParens(t, n.initializer)
      }
      t.forEachChild(n, walk)
    }
    t.forEachChild(ast, walk)
    if (!found) return false
    recv = found
  }
  if (!t.isNewExpression(recv) || !t.isIdentifier(recv.expression) || recv.expression.text !== "TextDecoder") return false
  const args = recv.arguments ?? []
  if (args.some(a => t.isSpreadElement(a))) return false
  if (args.length < 2) return true
  const opts = skipParens(t, args[1])
  if (!t.isObjectLiteralExpression(opts)) return false
  for (const prop of opts.properties) {
    if (!t.isPropertyAssignment(prop) && !t.isShorthandPropertyAssignment(prop)) return false
    const key = t.isIdentifier(prop.name) || t.isStringLiteral(prop.name) ? prop.name.text
      : t.isComputedPropertyName(prop.name) && t.isStringLiteral(prop.name.expression) ? prop.name.expression.text : undefined
    if (key === undefined) return false
    if (key !== "fatal") continue
    if (!t.isPropertyAssignment(prop) || skipParens(t, prop.initializer).kind !== t.SyntaxKind.FalseKeyword) return false
  }
  return true
}

function shippedRethrowsParam(decl: QueryDeclaration): string {
  if (!decl.defaultLibrary || !decl.containerName) return ""
  const method = libDeclName(decl)
  const param = SHIPPED_RETHROWS[method]
  if (!param) return ""
  if (method === "from") {
    const base = decl.containerName.endsWith("Constructor") ? decl.containerName.slice(0, -11) : ""
    return base && base !== "ReadonlyArray" && SHIPPED_RETHROWS_ARRAYS.has(base) ? param : ""
  }
  if (SHIPPED_RETHROWS_ARRAYS.has(decl.containerName) || method === "forEach" && SHIPPED_RETHROWS_COLLECTIONS.has(decl.containerName)) return param
  return ""
}

// ---------------------------------------------------------------- AST context helpers

type Invocation = ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression

function isInvocation(t: typeof ts, n: ts.Node): n is Invocation {
  return t.isCallExpression(n) || t.isNewExpression(n) || t.isTaggedTemplateExpression(n)
}

function invokedExpression(t: typeof ts, inv: Invocation): ts.Expression {
  return t.isTaggedTemplateExpression(inv) ? inv.tag : inv.expression
}

function inParameterListOf(t: typeof ts, node: ts.Node, fn: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n && n !== fn; n = n.parent) {
    if (t.isParameter(n) && n.parent === fn) return true
  }
  return false
}

function isEffectFunction(t: typeof ts, fn: ts.SignatureDeclaration): boolean {
  const body = (fn as ts.FunctionLikeDeclaration).body
  if (!body) return false
  const ret = t.isBlock(body) && body.statements.length === 1 && t.isReturnStatement(body.statements[0]) ? body.statements[0].expression : body
  return !!ret && t.isCallExpression(ret) && (isHelper(t, ret.expression, "$gen") || isHelper(t, ret.expression, "$produce"))
}

const isAsyncFn = (t: typeof ts, fn: ts.Node): boolean =>
  t.isFunctionLike(fn) && (
    (t.getCombinedModifierFlags(fn as ts.Declaration) & t.ModifierFlags.Async) !== 0 ||
    !!(fn as ts.FunctionLikeDeclaration).modifiers?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)
  )
const isGeneratorFn = (t: typeof ts, fn: ts.Node): boolean =>
  t.isFunctionLike(fn) && "asteriskToken" in fn && !!(fn as ts.FunctionDeclaration).asteriskToken

/** Whether `node` is inside a `try { ... } catch` block within the same function (stopping at `stopAt`). */
function inCatchingTry(t: typeof ts, node: ts.Node, f: File, stopAt?: ts.Node): boolean {
  for (let n: ts.Node = node; ; ) {
    const p = throwContextParent(t, n)
    if (!p || p === stopAt) return false
    if (t.isFunctionLike(p) && !isTransparentMatchOrDo(t, p, f)) return false
    if (t.isTryStatement(p) && p.tryBlock === n && p.catchClause) return true
    n = p
  }
}

/** A lowering-synthesized `$run($gen(function* () { ... }))` (do block), sync match IIFE, sync do IIFE, or throw-expression IIFE. */
function isTransparentMatchOrDo(t: typeof ts, fn: ts.Node, f: File): boolean {
  if (isGenerator(t, fn) && fn.parent.parent && t.isCallExpression(fn.parent.parent) && isHelper(t, fn.parent.parent.expression, "$run")) return true
  if (t.isArrowFunction(fn) && !isAsyncFn(t, fn) && fn.parameters.length === 0 && !fn.type && fn.parent && t.isParenthesizedExpression(fn.parent) &&
    fn.parent.parent && t.isCallExpression(fn.parent.parent) && fn.parent.parent.expression === fn.parent && t.isBlock(fn.body)) {
    if (fn.body.statements.some(s => t.isExpressionStatement(s) && t.isVoidExpression(s.expression))) return true
    const s = f.span(fn.parent.parent)
    const head = f.ctx.originalText.slice(s.start)
    if (/^do\b/.test(head)) return true
    if (fn.body.statements.length === 1 && t.isThrowStatement(fn.body.statements[0]) && /^throw\b/.test(head)) return true
  }
  return false
}

/** Source evaluation parent (trust.go throwContextParent): computed member names and decorators belong to the enclosing scope. */
function throwContextParent(t: typeof ts, node: ts.Node): ts.Node | undefined {
  const p = node.parent
  if (!p) return undefined
  if (t.isComputedPropertyName(node) && (t.isMethodDeclaration(p) || t.isPropertyDeclaration(p) || t.isGetAccessorDeclaration(p) || t.isSetAccessorDeclaration(p)) && p.name === node && p.parent) {
    return p.parent.parent
  }
  if (t.isDecorator(node) && (t.isClassLike(p) || t.isClassElement(p))) {
    return t.isClassLike(p) ? p.parent : p.parent?.parent
  }
  return p
}

/**
 * Plain synchronous home of `node` (nothrow.go plainHomeOf): returns the enclosing plain function, SourceFile, class
 * property declaration, or class static block; returns undefined in effect bodies, async non-generator functions, and
 * `module` blocks. Parameter defaults of effect functions and async generators return that function (plain code!).
 */
function plainHomeOf(t: typeof ts, node: ts.Node, f: File): ts.Node | undefined {
  // Inside `async match (...) { ... }` (lowered to a returned block or async arrow): throws reject a Promise, not plain sync.
  const sp = f.span(node)
  if (sp.start > 0) {
    const before = f.ctx.originalText.slice(Math.max(0, sp.start - 160), sp.start)
    const am = /\basync\s+match\s*\([^)]*\)\s*\{([^}]*)$/.exec(before)
    if (am) return undefined
  }
  let inParams = false
  for (let n = throwContextParent(t, node); n; n = throwContextParent(t, n)) {
    if (t.isModuleDeclaration(n)) return undefined
    if (t.isParameter(n)) { inParams = true; continue }
    if (t.isSourceFile(n) || t.isPropertyDeclaration(n) || t.isClassStaticBlockDeclaration(n)) return n
    if (t.isFunctionLike(n)) {
      if (isTransparentMatchOrDo(t, n, f)) continue
      inParams = inParams || inParameterListOf(t, node, n)
      if (isGenerator(t, n)) {
        // Inside `$gen(function* () { ... })`: effect body (unless in parameters, which $gen never has).
        return undefined
      }
      if (inParams) {
        if (isAsyncFn(t, n) && !isGeneratorFn(t, n)) return undefined
        return n
      }
      if (isAsyncFn(t, n)) return undefined
      if (isEffectFunction(t, n)) return undefined
      return n
    }
  }
  return undefined
}


/** Whether `node` is inside a `$gen` or `$produce` body (not in a plain nested callback or effect parameter default). */
function inEffectBody(t: typeof ts, node: ts.Node, f: File): boolean {
  for (let n = throwContextParent(t, node); n; n = throwContextParent(t, n)) {
    if (t.isModuleDeclaration(n)) return false
    if (t.isParameter(n)) return false
    if (t.isFunctionLike(n)) {
      if (isTransparentMatchOrDo(t, n, f)) continue
      if (isGenerator(t, n)) return true
      // `$produce(function* () { ... })`
      const fn: ts.Node = n
      if (t.isFunctionExpression(fn) && fn.asteriskToken && fn.parent && t.isCallExpression(fn.parent) && isHelper(t, fn.parent.expression, "$produce")) return true
      return false
    }
  }
  return false
}

/** Whether `node` is inside a legacy `sync(...)` hatch argument (or Effect boundary callback), without crossing an inner effect function or `$gen`. */
function inBoundary(t: typeof ts, node: ts.Node, isBoundaryCallFn: (call: ts.CallExpression) => Promise<boolean>, ownerOf: (fn: ts.Node) => Promise<OwnerCall | undefined>): Promise<boolean> {
  return (async () => {
    for (let n: ts.Node | undefined = node; n && n.parent; n = n.parent) {
      if (isGenerator(t, n) || (t.isFunctionLike(n) && isEffectFunction(t, n))) return false
      if (t.isFunctionExpression(n) || t.isArrowFunction(n) || t.isMethodDeclaration(n)) {
        const owner = await ownerOf(n)
        if (owner && t.isCallExpression(owner.call) && await isBoundaryCallFn(owner.call)) return true
      }
      const p: ts.Node = n.parent
      if (t.isCallExpression(p) && p.arguments[0] === n && t.isIdentifier(p.expression) && (p.expression.text === "sync" || p.expression.text === "callback")) {
        return true
      }
    }
    return false
  })()
}

interface OwnerCall {
  readonly call: Invocation
  readonly argIndex: number
  readonly propName?: string
  readonly viaApplyArray?: boolean
  readonly spreadElementsBefore?: readonly ts.Expression[]
}

function unwrapOwnerWrappers(t: typeof ts, node: ts.Node): ts.Node {
  let cur = node
  while (cur.parent && (
    t.isParenthesizedExpression(cur.parent) ||
    t.isAsExpression(cur.parent) ||
    t.isSatisfiesExpression(cur.parent) ||
    t.isNonNullExpression(cur.parent) ||
    t.isTypeAssertionExpression(cur.parent) ||
    (t.isConditionalExpression(cur.parent) && cur.parent.condition !== cur) ||
    (t.isBinaryExpression(cur.parent) && (
      cur.parent.operatorToken.kind === t.SyntaxKind.QuestionQuestionToken ||
      cur.parent.operatorToken.kind === t.SyntaxKind.BarBarToken ||
      cur.parent.operatorToken.kind === t.SyntaxKind.AmpersandAmpersandToken ||
      cur.parent.operatorToken.kind === t.SyntaxKind.CommaToken
    ))
  )) cur = cur.parent
  return cur
}

/** Finds the enclosing call/new/tagged-template that `fn` is passed to (directly, through parens/assertions/conditionals, via `{ try: fn }`, via `.apply(thisArg, [arg])`, or via spread array literal `...[...prefix, fn]`). */
async function ownerCallOf(t: typeof ts, fn: ts.Node, typeAt?: (n: ts.Node) => Promise<string | undefined>): Promise<OwnerCall | undefined> {
  let cur: ts.Node = unwrapOwnerWrappers(t, fn)
  let propName: string | undefined
  let viaApplyArray = false
  const spreadElementsBefore: ts.Expression[] = []

  const propNameOf = async (nm: ts.PropertyName): Promise<string | undefined> => {
    if (t.isIdentifier(nm) || t.isStringLiteral(nm) || t.isNumericLiteral(nm)) return nm.text
    if (t.isComputedPropertyName(nm)) {
      const expr = skipParens(t, nm.expression)
      if (t.isStringLiteral(expr) || t.isNoSubstitutionTemplateLiteral(expr)) return expr.text
      if (typeAt) {
        const ty = await typeAt(expr)
        const lit = ty && /^"(.*)"$|^'(.*)'$/.exec(ty.trim())
        if (lit) return lit[1] ?? lit[2]
      }
    }
    return undefined
  }

  if (cur.parent && t.isPropertyAssignment(cur.parent) && cur.parent.initializer === cur && cur.parent.parent && t.isObjectLiteralExpression(cur.parent.parent)) {
    propName = await propNameOf(cur.parent.name)
    cur = unwrapOwnerWrappers(t, cur.parent.parent)
  } else if (t.isMethodDeclaration(cur) && cur.parent && t.isObjectLiteralExpression(cur.parent)) {
    propName = await propNameOf(cur.name)
    cur = unwrapOwnerWrappers(t, cur.parent)
  }

  // Unwrap enclosing ArrayLiteralExpression: either single-element `[arg]` for `.apply(thisArg, [arg])` or spread `...[...prefix, fn]`.
  while (cur.parent && t.isArrayLiteralExpression(cur.parent)) {
    const arr = cur.parent
    const idx = arr.elements.indexOf(cur as ts.Expression)
    if (idx < 0) break
    const wrapped = unwrapOwnerWrappers(t, arr)
    if (wrapped.parent && t.isSpreadElement(wrapped.parent)) {
      for (let i = 0; i < idx; i++) spreadElementsBefore.unshift(arr.elements[i])
      cur = wrapped.parent
      continue
    }
    if (arr.elements.length === 1 && idx === 0 && !spreadElementsBefore.length) {
      viaApplyArray = true
      cur = wrapped
    }
    break
  }

  const p = cur.parent
  if (!p) return undefined
  if ((t.isCallExpression(p) || t.isNewExpression(p)) && p.arguments) {
    const idx = p.arguments.indexOf(cur as ts.Expression)
    if (idx >= 0) return { call: p, argIndex: idx, propName, viaApplyArray, spreadElementsBefore: spreadElementsBefore.length ? spreadElementsBefore : undefined }
  }
  if (t.isTemplateSpan(p) && p.expression === cur && p.parent && t.isTemplateExpression(p.parent) && t.isTaggedTemplateExpression(p.parent.parent)) {
    const idx = p.parent.templateSpans.indexOf(p)
    if (idx >= 0) return { call: p.parent.parent, argIndex: idx + 1, propName }
  }
  return undefined
}


// ---------------------------------------------------------------- Effectful return type check

/** Whether a printed type string is a wholly effectful type (Effect/Stream/Layer/Exit/Config, not optional/nullable/union with plain). */
function isWhollyEffectfulType(type: string | undefined, shadowedEffectTypes: ReadonlySet<string>, allowExit = false): boolean {
  if (!type) return false
  const trimmed = type.trim()
  const members: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (ch === "|" && depth === 0) { members.push(trimmed.slice(from, i).trim()); from = i + 1 }
  }
  members.push(trimmed.slice(from).trim())
  if (!members.length) return false
  const pat = allowExit
    ? /^(?:import\(["']effect\/(?:Effect|Stream|Layer|Exit|Config)["'][^)]*\)\.(Effect|Stream|Layer|Exit|Config)|(?:(Effect|Stream|Layer|Exit|Config)\.)?(Effect|Stream|Layer|Exit|Config))</
    : /^(?:import\(["']effect\/(?:Effect|Stream|Layer)["'][^)]*\)\.(Effect|Stream|Layer)|(?:(Effect|Stream|Layer)\.)?(Effect|Stream|Layer))</
  return members.every(m => {
    const hit = pat.exec(m)
    if (!hit) return false
    if (hit[1]) return true
    const head = hit[2] ?? hit[3]
    return !shadowedEffectTypes.has(head)
  })
}

/** Whether `decl` has its own uninstantiated return type that is wholly effectful (for optional calls `fn?.()`, mapped Stream views, and Effect subtypes). */
function declOwnEffectfulReturn(t: typeof ts, decl: QueryDeclaration, shadowedEffectTypes: ReadonlySet<string>, allowExit = false): boolean {
  const sf = parseDiskFile(t, decl.fileName)
  const node = sf && findDeclNode(t, sf, decl)
  if (!sf || !node || !t.isFunctionLike(node) || !node.type) return false
  const retText = node.type.getText(sf).trim()
  if (isWhollyEffectfulType(retText, shadowedEffectTypes, allowExit)) return true
  // Resolve a same-file type alias, interface, or class extending/implementing an Effect/Stream/Layer/Exit/Config/YieldableError.
  if (t.isTypeReferenceNode(node.type) && t.isIdentifier(node.type.typeName)) {
    const aliasName = node.type.typeName.text
    for (const s of sf.statements) {
      if (t.isTypeAliasDeclaration(s) && s.name.text === aliasName) {
        const rhs = s.type.getText(sf).trim()
        if (isWhollyEffectfulType(rhs, shadowedEffectTypes, allowExit)) return true
        const mapped = /^\{\s*(?:readonly\s+)?\[[\w$]+\s+in\s+keyof\s+([^\]]+)\]\s*:\s*([^\[]+)\[[\w$]+\]\s*;?\s*\}$/.exec(rhs)
        if (mapped && mapped[1].trim() === mapped[2].trim() && isWhollyEffectfulType(mapped[1].trim(), shadowedEffectTypes, allowExit)) return true
      } else if ((t.isInterfaceDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === aliasName && s.heritageClauses) {
        for (const hc of s.heritageClauses) {
          for (const ht of hc.types) {
            const htText = ht.getText(sf).trim()
            if (isWhollyEffectfulType(htText, shadowedEffectTypes, allowExit) || /(?:YieldableError|TaggedError|Effect\.Effect|Stream\.Stream|Layer\.Layer|Config\.Config|Exit\.Exit)\b/.test(htText)) {
              return true
            }
          }
        }
      }
    }
  }
  return false
}

/** Whether `decl`'s own uninstantiated return type is a type parameter (e.g. `function generic<T>(x: T): T`). */
function returnsGenericTypeParam(t: typeof ts, decl: QueryDeclaration): boolean {
  const sf = parseDiskFile(t, decl.fileName)
  const node = sf && findDeclNode(t, sf, decl)
  if (!node || !t.isFunctionLike(node) || !node.type || !t.isTypeReferenceNode(node.type) || !t.isIdentifier(node.type.typeName)) return false
  const retName = node.type.typeName.text
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if ("typeParameters" in n && Array.isArray((n as ts.SignatureDeclaration).typeParameters)) {
      const tps = (n as ts.SignatureDeclaration).typeParameters!
      const tp = tps.find(p => p.name.text === retName)
      if (tp) {
        // Generic constrained to a wholly effectful type is effectful; unconstrained or nullable constraint is NOT.
        if (!tp.constraint) return true
        return !/^(?:Effect\.Effect|Stream\.Stream|Layer\.Layer|Effect|Stream|Layer)<[^|]*>$/.test(tp.constraint.getText(sf!).trim())
      }
    }
  }
  return false
}

const isPromiseReturnType = (type: string | undefined): boolean =>
  !!type && /^(?:Promise|PromiseLike)</.test(type.trim()) && !/\|/.test(type.replace(/<[^>]*>/g, ""))

/** Names among Effect/Stream/Layer/Exit that `ast` shadows with its own type/class/non-effect import. */
function localShadowedEffectTypes(t: typeof ts, ast: ts.SourceFile): Set<string> {
  const shadowed = new Set<string>()
  for (const s of ast.statements) {
    if ((t.isTypeAliasDeclaration(s) || t.isInterfaceDeclaration(s) || t.isClassDeclaration(s)) && s.name &&
      /^(Effect|Stream|Layer|Exit)$/.test(s.name.text)) shadowed.add(s.name.text)
    if (t.isImportDeclaration(s) && t.isStringLiteral(s.moduleSpecifier) && !/^(effect(\/|$)|vibelang-ts-mapper\/prelude$)/.test(s.moduleSpecifier.text)) {
      const c = s.importClause
      if (c?.name && /^(Effect|Stream|Layer|Exit)$/.test(c.name.text)) shadowed.add(c.name.text)
      const b = c?.namedBindings
      if (b && t.isNamespaceImport(b) && /^(Effect|Stream|Layer|Exit)$/.test(b.name.text)) shadowed.add(b.name.text)
      if (b && t.isNamedImports(b)) for (const e of b.elements) if (/^(Effect|Stream|Layer|Exit)$/.test(e.name.text)) shadowed.add(e.name.text)
    }
  }
  return shadowed
}

const fileShadowCache = new Map<string, Set<string>>()
function shadowedEffectTypesFor(t: typeof ts, fileName: string, currentShadowed: ReadonlySet<string>): Set<string> {
  let fileShadow = fileShadowCache.get(fileName)
  if (!fileShadow) {
    const sf = parseDiskFile(t, fileName)
    fileShadow = sf ? localShadowedEffectTypes(t, sf) : new Set()
    fileShadowCache.set(fileName, fileShadow)
  }
  if (!fileShadow.size) return new Set(currentShadowed)
  return new Set([...currentShadowed, ...fileShadow])
}

interface LocalModuleExport { readonly doc: ThrowsContract; readonly effectful: boolean; readonly effectData?: boolean }

/** Collects imports referencing same-file `module modName { export ... }` blocks (VIP-40). */
function sameFileModuleImports(t: typeof ts, ast: ts.SourceFile, originalText: string, shadowed: ReadonlySet<string>): Map<string, LocalModuleExport> {
  const result = new Map<string, LocalModuleExport>()
  const modules = new Map<string, Map<string, LocalModuleExport>>()
  const neverDoc: ThrowsContract = { written: true, bound: "", unknown: false }
  const merge = (exports: Map<string, LocalModuleExport>, name: string, entry: LocalModuleExport): void => {
    const prev = exports.get(name)
    exports.set(name, {
      doc: entry.doc.written ? entry.doc : (prev?.doc ?? entry.doc),
      effectful: entry.effectful || !!prev?.effectful,
      effectData: entry.effectData || !!prev?.effectData,
    })
  }
  for (const s of ast.statements) {
    if (!t.isModuleDeclaration(s) || !t.isIdentifier(s.name) || !s.body || !t.isModuleBlock(s.body)) continue
    const exports = new Map<string, LocalModuleExport>()
    const runtimeAliases = new Set<string>()
    for (const stmt of s.body.statements) {
      if (t.isImportDeclaration(stmt) && t.isStringLiteral(stmt.moduleSpecifier) && TRUSTED_RUNTIME.has(stmt.moduleSpecifier.text)) {
        const b = stmt.importClause?.namedBindings
        if (b && t.isNamedImports(b)) for (const e of b.elements) runtimeAliases.add(e.name.text)
      }
    }
    const callsEffectOrRuntime = (bodyText: string): boolean => {
      if (/\bEffect\./.test(bodyText)) return true
      for (const a of runtimeAliases) if (new RegExp(`\\b${a.replace(/\$/g, "\\$")}\\s*\\(`).test(bodyText)) return true
      return false
    }
    for (const stmt of s.body.statements) {
      const rawDoc = ast.text.slice(stmt.pos, stmt.getStart(ast))
      const doc = parseThrowsJSDoc([rawDoc])
      if (t.isFunctionDeclaration(stmt) && stmt.name) {
        const ret = stmt.type?.getText(ast).trim()
        const effectful = (!!ret && isWhollyEffectfulType(ret, shadowed, true)) || (!ret && !!stmt.body && callsEffectOrRuntime(stmt.body.getText(ast)))
        merge(exports, stmt.name.text, { doc, effectful })
      } else if (t.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          if (!t.isIdentifier(d.name)) continue
          let effectful = false
          const typeText = d.type?.getText(ast).trim() ?? ""
          const effectData = /^(?:Option|Effect|Stream|Layer|Exit|Result|Either|Chunk|HashMap|HashSet)\b/.test(typeText)
          if (d.initializer) {
            const init = skipParens(t, d.initializer)
            if (t.isArrowFunction(init) || t.isFunctionExpression(init)) {
              const ret = init.type?.getText(ast).trim()
              effectful = (!!ret && isWhollyEffectfulType(ret, shadowed, true)) || (!ret && callsEffectOrRuntime(init.body.getText(ast)))
            } else if (callsEffectOrRuntime(init.getText(ast))) {
              effectful = true
            }
          }
          merge(exports, d.name.text, { doc, effectful, effectData })
        }
      } else if (t.isClassDeclaration(stmt) && stmt.name) {
        const isDefault = stmt.modifiers?.some(m => m.kind === t.SyntaxKind.DefaultKeyword)
        const entry: LocalModuleExport = { doc: doc.written ? doc : neverDoc, effectful: false }
        merge(exports, stmt.name.text, entry)
        if (isDefault) merge(exports, "default", entry)
      }
    }
    modules.set(s.name.text, exports)
  }
  if (!modules.size) return result
  for (const m of originalText.matchAll(/\bimport\s+(?:([A-Za-z_$][\w$]*)\s*,\s*)?\{([^}]+)\}\s*from\s+([A-Za-z_$][\w$]*)\b/g)) {
    const exports = modules.get(m[3])
    if (!exports) continue
    if (m[1] && exports.has("default")) result.set(m[1], exports.get("default")!)
    for (const spec of m[2].split(",")) {
      const cleaned = spec.trim().replace(/^type\s+/, "")
      const parts = cleaned.split(/\s+as\s+/)
      const imported = parts[0]?.trim()
      const local = (parts[1] ?? parts[0])?.trim()
      if (imported && local && exports.has(imported)) result.set(local, exports.get(imported)!)
    }
  }
  for (const m of originalText.matchAll(/\bimport\s+([A-Za-z_$][\w$]*)\s+from\s+([A-Za-z_$][\w$]*)\b/g)) {
    const exports = modules.get(m[2])
    if (exports?.has("default")) result.set(m[1], exports.get("default")!)
  }
  for (const m of originalText.matchAll(/\bimport\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s+([A-Za-z_$][\w$]*)\b/g)) {
    const exports = modules.get(m[2])
    if (!exports) continue
    for (const [expName, entry] of exports) result.set(`${m[1]}.${expName}`, entry)
  }
  return result
}

// ---------------------------------------------------------------- Fallback for in-process unit tests (queryType -> found: false)

interface LocalForeign { readonly file: ts.SourceFile; readonly name: string }
function fallbackForeignImports(f: File): Map<string, LocalForeign> {
  const t = f.t, found = new Map<string, LocalForeign>()
  for (const s of f.ast.statements) {
    if (!t.isImportDeclaration(s) || !t.isStringLiteral(s.moduleSpecifier) || s.importClause?.isTypeOnly || !s.moduleSpecifier.text.startsWith(".")) continue
    const base = resolve(dirname(f.ctx.fileName), s.moduleSpecifier.text), stem = base.replace(/\.(m|c)?js$/, "")
    const candidate = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`, `${stem}.js`].find(p => !/\.vibex?$/.test(p) && existsSync(p))
    if (!candidate) continue
    const sf = parseDiskFile(t, candidate)
    const c = s.importClause
    if (!sf || !c) continue
    if (c.name) found.set(c.name.text, { file: sf, name: "default" })
    const b = c.namedBindings
    if (b && t.isNamespaceImport(b)) found.set(b.name.text, { file: sf, name: "*" })
    if (b && t.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly) found.set(e.name.text, { file: sf, name: (e.propertyName ?? e.name).text })
  }
  return found
}

function fallbackDecl(t: typeof ts, callee: ts.Expression, imports: Map<string, LocalForeign>): ts.Node | undefined {
  const parts = pathOf(t, callee).split(".")
  const root = imports.get(parts[0])
  if (!root) return undefined
  const target = parts.length === 1 && root.name !== "*" ? root.name : parts.length === 2 && root.name === "*" ? parts[1] : undefined
  if (!target) return undefined
  for (const s of root.file.statements) {
    if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === target) return s
    if (t.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (t.isIdentifier(d.name) && d.name.text === target) return d
  }
  return undefined
}


function fallbackThrowsTag(t: typeof ts, decl: ts.Node): ThrowsContract {
  let tags: readonly ts.JSDocTag[] = []
  for (let n: ts.Node | undefined = decl; n && !tags.length; n = t.isVariableDeclaration(n) ? n.parent?.parent : undefined) tags = t.getJSDocTags(n)
  const throws = tags.filter(tag => tag.tagName.text === "throws")
  if (!throws.length) return { written: false, bound: "", unknown: false }
  const bounds = throws.map(tag => /\{([^}]*)\}/.exec(tag.getText())?.[1].trim() ?? "unknown").filter(b => b !== "never")
  const unknown = bounds.some(b => b === "unknown" || b === "any")
  return { written: true, bound: unknown ? "unknown" : bounds.join(" | "), unknown }
}

// ---------------------------------------------------------------- Main throws analyzer

type TrustResult = {
  readonly kind: "es" | "effect" | "builtin" | "platform" | "foreign" | "unknown"
  readonly bound: string        // "" = never, "unknown" or class list
  readonly known: boolean       // true if known to throw (for EK0401 in plain code)
  readonly promise: boolean     // true if returns Promise (EK4401 in effect code)
  readonly effectful: boolean   // true if returns genuine Effect/Stream/Layer
  readonly decl?: QueryDeclaration
}

export async function throws(f: File): Promise<void> {
  const t = f.t
  if (!/\.vibex?$/.test(f.ctx.fileName) && !/^\s*\/\/\s*@vibe\b/.test(f.ctx.originalText)) return

  const shadowedEffects = localShadowedEffectTypes(t, f.ast)
  const localModImports = sameFileModuleImports(t, f.ast, f.ctx.originalText, shadowedEffects)
  const fbImports = fallbackForeignImports(f)
  const UNRESOLVED_CODES = new Set([2304, 2305, 2307, 2339, 2349, 2351, 2503, 2552, 2580, 2591, 2660, 2702, 2709, 2749, 2833, 7006, 18046])
  const unresolvedStarts = new Set(f.ctx.diagnostics.filter(d => UNRESOLVED_CODES.has(d.code)).map(d => d.start))
  const virtualUnresolvedStarts = new Set(f.ctx.diagnostics.filter(d => UNRESOLVED_CODES.has(d.code) && d.virtualStart !== undefined).map(d => d.virtualStart!))
  const argTypeErrorSpans = f.ctx.diagnostics.filter(d => [2322, 2345, 2769].includes(d.code)).map(d => ({ start: d.start, end: d.start + d.length }))
  const unresolvedImportNames = new Set<string>()
  for (const d of f.ctx.diagnostics) {
    if (d.code === 2305) {
      const m = /has no exported member '([^']+)'/.exec(d.messageText)
      if (m) unresolvedImportNames.add(m[1])
    }
  }
  const ts2307Spans = f.ctx.diagnostics.filter(d => d.code === 2307).map(d => d.start)
  if (ts2307Spans.length) {
    for (const s of f.ast.statements) {
      if (!t.isImportDeclaration(s) || !s.importClause) continue
      const sp = f.span(s.moduleSpecifier)
      if (!ts2307Spans.some(u => u >= sp.start && u <= sp.end)) continue
      const c = s.importClause
      if (c.name) unresolvedImportNames.add(c.name.text)
      const b = c.namedBindings
      if (b && t.isNamespaceImport(b)) unresolvedImportNames.add(b.name.text)
      if (b && t.isNamedImports(b)) for (const e of b.elements) unresolvedImportNames.add(e.name.text)
    }
  }

  // Memoized queryType helpers
  const sigCache = new Map<number, Promise<QueryTypeResult>>()
  const symCache = new Map<number, Promise<QueryTypeResult>>()

  const callSigAt = (inv: Invocation): Promise<QueryTypeResult> => {
    // Query at the call's own token so chained calls `foo(a)(b)` resolve the OUTER call signature, not `foo(a)`!
    let offset = inv.getStart(f.ast)
    if (t.isCallExpression(inv)) {
      // Find the opening `(` after inv.expression (and optional type arguments / `?.`).
      const tail = f.ctx.virtual.text.slice(inv.expression.end, inv.end)
      const paren = tail.indexOf("(")
      offset = paren >= 0 ? inv.expression.end + paren : inv.expression.getStart(f.ast)
    } else if (t.isTaggedTemplateExpression(inv)) {
      offset = inv.template.getStart(f.ast)
    }
    let hit = sigCache.get(offset)
    if (!hit) {
      hit = f.ctx.queryType({ kind: "callSignatureAtOffset", offset, originalOffset: false }).catch(() => ({ found: false }))
      sigCache.set(offset, hit)
    }
    return hit
  }

  const symAt = (node: ts.Node): Promise<QueryTypeResult> => {
    const at = t.isPropertyAccessExpression(node) ? node.name : node
    const offset = at.getStart(f.ast)
    let hit = symCache.get(offset)
    if (!hit) {
      hit = f.ctx.queryType({ kind: "symbolAtOffset", offset, originalOffset: false }).catch(() => ({ found: false }))
      symCache.set(offset, hit)
    }
    return hit
  }

  const typeAt = (node: ts.Node): Promise<string | undefined> => {
    const at = t.isPropertyAccessExpression(node) ? node.name : node
    return f.typeOf(at)
  }

  // Follow same-file `const a = b` aliases to collect any JSDoc `@throws` on foreign variable/property bindings.
  const bindingThrowsOf = async (callee: ts.Expression, seen = new Set<ts.Node>()): Promise<ThrowsContract & { readonly decl?: QueryDeclaration }> => {
    callee = skipParens(t, callee)
    if (seen.has(callee)) return { written: false, bound: "", unknown: false }
    seen.add(callee)
    if (t.isIdentifier(callee) || t.isPropertyAccessExpression(callee) || t.isElementAccessExpression(callee)) {
      const sym = await symAt(callee)
      if (sym.found && sym.declarations?.length) {
        for (const d of sym.declarations) {
          if (d.defaultLibrary || d.kind === "TypeAliasDeclaration") continue
          const dPkg = packageInfo(d.fileName).name
          if (PINNED_EFFECT.has(dPkg) || TRUSTED_RUNTIME.has(dPkg)) continue
          const isLocalVibe = isVibeSourceFile(d.fileName) && !declInModuleBlock(t, d, f.ast, f.ctx.fileName)
          if (!isLocalVibe) {
            const parsed = parseThrowsJSDoc(d.jsDoc)
            if (parsed.written) return { ...parsed, decl: d }
          }
          // Follow inferred local `const alias = other` in this file.
          if (d.fileName === f.ctx.fileName && d.kind === "VariableDeclaration") {
            const vd = f.nodeAt(d.start, d.end)
            if (vd && t.isVariableDeclaration(vd) && !vd.type && vd.initializer &&
              t.isVariableDeclarationList(vd.parent) && (vd.parent.flags & t.NodeFlags.Const) !== 0) {
              return bindingThrowsOf(vd.initializer, seen)
            }
          }
        }
      }
    }
    return { written: false, bound: "", unknown: false }
  }

  // Whether `callee` is a parameter of a VibeLang function (whose type is NOT `any` or `Function`).
  const isVibeParamCallee = async (callee: ts.Expression): Promise<boolean> => {
    callee = skipParens(t, callee)
    if (!t.isIdentifier(callee)) return false
    const sym = await symAt(callee)
    if (!sym.found || !sym.declarations?.length) return false
    return sym.declarations.some(d => d.kind === "Parameter" && isVibeSourceFile(d.fileName) && !declInModuleBlock(t, d, f.ast, f.ctx.fileName))
  }

  const ownerOf = (fn: ts.Node): Promise<OwnerCall | undefined> => ownerCallOf(t, fn, typeAt)

  // Whether `callee` is a legacy `trusted(impl, [Errors])` / `Trusted<F, Errors>` value (trust.go:151).
  const isTrustedValue = async (callee: ts.Expression, calleeType: string | undefined): Promise<boolean> => {
    if (calleeType && /\[\$errors\]|\bTrusted</.test(calleeType)) return true
    callee = skipParens(t, callee)
    if (!t.isIdentifier(callee) && !(t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression))) return false
    const sym = await symAt(callee)
    if (!sym.found || !sym.declarations?.length) return false
    for (const d of sym.declarations) {
      if (d.kind !== "VariableDeclaration") continue
      if (/\btrusted\s*\(/.test(d.text)) return true
      const sf = d.fileName === f.ctx.fileName ? f.ast : parseDiskFile(t, d.fileName)
      const vd = sf && findDeclNode(t, sf, d)
      if (vd && t.isVariableDeclaration(vd) && vd.initializer) {
        const init = skipParens(t, vd.initializer)
        if (t.isCallExpression(init) && t.isIdentifier(init.expression) && init.expression.text === "trusted") return true
      }
    }
    return false
  }

  // Resolves a written `@throws {bound}` against type aliases (`type Quiet = never`, `type Empty<T> = Exclude<T, T>`),
  // built-in never types (`Extract<string, number>`), and generic type parameters (`read<never>()`, `Reader<never>`).
  const resolveBound = async (bound: string, decl: QueryDeclaration | undefined, inv: Invocation, callee: ts.Expression): Promise<string> => {
    if (!bound || bound === "unknown") return bound
    const members = splitTopLevelUnion(bound)
    const remaining: string[] = []
    for (const m of members) {
      if (await resolvesToNever(t, m, decl, inv, callee, f.ast, typeAt)) continue
      remaining.push(m)
    }
    return remaining.join(" | ")
  }

  // Classify an invocation's trust & thrown contract.
  const trustCache = new Map<Invocation, Promise<TrustResult>>()
  const classifyInvocation = (inv: Invocation): Promise<TrustResult> => {
    let hit = trustCache.get(inv)
    if (hit) return hit
    hit = (async (): Promise<TrustResult> => {
      const callee = skipParens(t, invokedExpression(t, inv))
      if (t.isIdentifier(callee) && (LOWERING_HELPERS.has(callee.text.replace(/_\d+$/, "")) || t.isCallExpression(inv) && callee.text === "await")) {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      // Any lowering-synthesized `$`-prefixed helper (e.g. `$forConcurrent`, `$match*`, `$eq`, `$relates`, `$catch*`)
      // whose identifier does not exist verbatim in the source.
      if (t.isIdentifier(callee) && callee.text.startsWith("$") && !f.span(callee).exact) {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      // Unlowered `await (fn)(args)` outside async parses as `(await(fn))(args)`: skip it (EK0102 owns it).
      if (t.isCallExpression(callee) && t.isIdentifier(skipParens(t, callee.expression)) && (skipParens(t, callee.expression) as ts.Identifier).text === "await") {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      if (callee.kind === t.SyntaxKind.ImportKeyword) {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      // Synthesized `.map(Effect.exit)` produced by `try.allSettled` lowering has no exact source span on `.map`.
      if (t.isPropertyAccessExpression(callee) && callee.name.text === "map" && !f.span(callee.name).exact) {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      // `new (class extends ...)()` in this `.vibe` file is a VibeLang anonymous class.
      if (t.isNewExpression(inv) && t.isClassExpression(callee)) {
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }
      // Same-file `module <name> { export ... }` + `import { x } / import * as M from <name>` (VIP-40).
      const modKey = pathOf(t, callee)
      if (modKey && localModImports.has(modKey)) {
        const entry = localModImports.get(modKey)!
        if (entry.effectful) return { kind: "es", bound: "", known: false, promise: false, effectful: true }
        if (entry.doc.written) return { kind: "foreign", bound: entry.doc.bound, known: !!entry.doc.bound, promise: false, effectful: false }
        return { kind: "foreign", bound: "unknown", known: false, promise: false, effectful: false }
      }
      // Member call on an Effect data value (e.g. `Option.Option<number>`) imported from a same-file `module` block.
      if (localModImports.size > 0 && t.isPropertyAccessExpression(callee)) {
        const recv = skipParens(t, callee.expression)
        if (t.isIdentifier(recv) && localModImports.get(recv.text)?.effectData) {
          return { kind: "effect", bound: "", known: false, promise: false, effectful: false }
        }
      }

      const [sig, calleeType] = await Promise.all([callSigAt(inv), typeAt(callee)])

      // Fallback when running in-process without tsgo (unit tests in packs-check.test.mjs).
      if (!sig.found && calleeType === undefined) {
        const fb = fallbackDecl(t, callee, fbImports)
        if (fb) {
          const c = fallbackThrowsTag(t, fb)
          if (c.written) return { kind: "foreign", bound: c.bound, known: !!c.bound, promise: false, effectful: false }
          return { kind: "foreign", bound: "unknown", known: false, promise: false, effectful: false }
        }
        const p = pathOf(t, callee)
        if (p && GLOBAL_THROWS[p]) return { kind: "builtin", bound: GLOBAL_THROWS[p], known: true, promise: false, effectful: false }
        if (/^(BigInt|RegExp|Function)$/.test(p)) return { kind: "builtin", bound: GLOBAL_THROWS[`${p}Constructor()`], known: true, promise: false, effectful: false }
        return { kind: "es", bound: "", known: false, promise: false, effectful: false }
      }

      // Legacy `trusted(impl, [Errors])` / `Trusted<F, Errors>` value.
      if (await isTrustedValue(callee, calleeType)) {
        return { kind: "effect", bound: "", known: false, promise: false, effectful: false, decl: sig.declarations?.[0] }
      }

      // Check effectful return (only genuine Effect/Stream/Layer/Exit/Config, before generic substitution, preserving optional calls).
      const retType = sig.found ? sig.returnTypeString : undefined
      const decl0 = sig.found ? sig.declarations?.[0] : undefined
      const effShadowed = decl0 && !decl0.defaultLibrary ? shadowedEffectTypesFor(t, decl0.fileName, shadowedEffects) : shadowedEffects
      let effectful = isWhollyEffectfulType(retType, effShadowed, true)
      if (!effectful && decl0 && !decl0.defaultLibrary) {
        if (t.isCallExpression(inv) && inv.questionDotToken && retType && /\|\s*undefined$/.test(retType)) {
          // Optional call `fn?.()`: `fn`'s own return type decides (nullable `fn` vs `fn` returning `Effect | undefined`).
          const baseRet = retType.replace(/\s*\|\s*undefined$/, "").trim()
          if (isWhollyEffectfulType(baseRet, effShadowed, true)) {
            const sf = parseDiskFile(t, decl0.fileName)
            const node = sf && findDeclNode(t, sf, decl0)
            const ownRet = node && t.isFunctionLike(node) && node.type ? node.type.getText(sf!).trim() : undefined
            if (!ownRet || isWhollyEffectfulType(ownRet, effShadowed, true)) effectful = true
          }
        } else if (declOwnEffectfulReturn(t, decl0, effShadowed, true)) {
          effectful = true
        }
      }
      // If `retType` is a type parameter `T` of an enclosing function/class constrained to an Effect/Stream/Layer/Exit/Config, it is wholly effectful.
      if (!effectful && retType && /^[A-Za-z_$][\w$]*$/.test(retType.trim())) {
        const tpName = retType.trim()
        for (let p: ts.Node | undefined = inv.parent; p; p = p.parent) {
          if ("typeParameters" in p && Array.isArray((p as ts.SignatureDeclaration).typeParameters)) {
            const tp = (p as ts.SignatureDeclaration).typeParameters!.find(x => x.name.text === tpName)
            if (tp?.constraint && isWhollyEffectfulType(tp.constraint.getText(f.ast), shadowedEffects, true)) {
              effectful = true; break
            }
          }
        }
      }
      // `new Expired(...)` where `Expired` (or its `_base` constructor) extends `YieldableError` / `TaggedError` / `Effect`: effectful error class!
      if (!effectful && t.isNewExpression(inv) && decl0 && !decl0.defaultLibrary) {
        if (/(?:YieldableError|TaggedError)\b/.test(decl0.text) || (retType && /\bYieldableError\b/.test(retType))) {
          effectful = true
        } else {
          const sf = parseDiskFile(t, decl0.fileName)
          const dNode = sf && findDeclNode(t, sf, decl0)
          for (let cur = dNode; cur && !t.isSourceFile(cur); cur = cur.parent) {
            if (t.isClassDeclaration(cur) && cur.heritageClauses?.some(hc =>
              hc.types.some(ht => /(?:YieldableError|TaggedError|Effect\.Effect)\b/.test(ht.getText(sf!))))) {
              effectful = true; break
            }
          }
        }
      }
      // If `inv` is directly inside `$try(inv)` and tsgo accepted it with no argument type error (and non-`any` types),
      // its return type is an Effect/Yieldable subtype (e.g. Action, Statement, YieldableError, custom Effect subclass).
      const directInTry = !!inv.parent && t.isCallExpression(inv.parent) && isHelper(t, inv.parent.expression, "$try") && inv.parent.arguments[0] === inv
      if (!effectful && directInTry && (!decl0 || !returnsGenericTypeParam(t, decl0))) {
        const trySpan = f.span(inv.parent as ts.Node)
        const hasArgErr = argTypeErrorSpans.some(e => e.start >= trySpan.start && e.start <= trySpan.end)
        if (!hasArgErr && calleeType !== "any" && retType && retType !== "any" && retType !== "unknown") {
          effectful = true
        } else if (!hasArgErr && retType === "any" && decl0 && !decl0.defaultLibrary) {
          // Sibling `.ts` file importing a `.vibe` file in a cycle (e.g. `cycle.ts` importing `./named.js` where `named.vibe` exists).
          const sf = parseDiskFile(t, decl0.fileName)
          if (sf && sf.statements.some(s => t.isImportDeclaration(s) && t.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text.startsWith(".") &&
            existsSync(resolve(dirname(decl0.fileName), s.moduleSpecifier.text.replace(/\.(m|c)?js$/, ".vibe"))))) {
            effectful = true
          }
        } else if (!hasArgErr && localModImports.size > 0 && calleeType === "any" && f.ctx.diagnostics.some(d => d.code === 1141)) {
          effectful = true
        }
      }
      if (effectful && decl0 && returnsGenericTypeParam(t, decl0)) {
        // Still effectful if the instantiated `retType` itself is constrained to a wholly effectful type (e.g. `constrained<T>()`).
        let constrainedEff = false
        if (retType && /^[A-Za-z_$][\w$]*$/.test(retType.trim())) {
          const tpName = retType.trim()
          for (let p: ts.Node | undefined = inv.parent; p; p = p.parent) {
            if ("typeParameters" in p && Array.isArray((p as ts.SignatureDeclaration).typeParameters)) {
              const tp = (p as ts.SignatureDeclaration).typeParameters!.find(x => x.name.text === tpName)
              if (tp?.constraint && isWhollyEffectfulType(tp.constraint.getText(f.ast), shadowedEffects, true)) { constrainedEff = true; break }
            }
          }
        }
        if (!constrainedEff) effectful = false
      }
      const promise = isPromiseReturnType(retType)

      // `super.method()` / `super[key]()` (including wrapped `super.method!`, `(super.method satisfies ...)`) inside lowered `$gen`.
      let unwrappedCallee: ts.Expression = callee
      while (t.isParenthesizedExpression(unwrappedCallee) || t.isNonNullExpression(unwrappedCallee) ||
        t.isSatisfiesExpression(unwrappedCallee) || t.isAsExpression(unwrappedCallee) || t.isTypeAssertionExpression(unwrappedCallee)) {
        unwrappedCallee = unwrappedCallee.expression
      }
      if ((t.isPropertyAccessExpression(unwrappedCallee) || t.isElementAccessExpression(unwrappedCallee)) &&
        skipParens(t, unwrappedCallee.expression).kind === t.SyntaxKind.SuperKeyword && (!sig.found || !sig.declarations?.length)) {
        return { kind: "es", bound: "", known: false, promise, effectful }
      }

      // No resolved signature declaration -> check if callee is `any` or `Function` (erased callable).
      if (!sig.found || !sig.declarations?.length) {
        const invSpan = f.span(inv)
        for (const u of unresolvedStarts) {
          if (u >= invSpan.start && u < invSpan.end) {
            return { kind: "es", bound: "", known: false, promise: false, effectful: false }
          }
        }
        const vStart = inv.getStart(f.ast), vEnd = inv.end
        for (const u of virtualUnresolvedStarts) {
          if (u >= vStart && u < vEnd) {
            return { kind: "es", bound: "", known: false, promise: false, effectful: false }
          }
        }
        // Error recovery: if the root identifier was imported from a TS2307 missing module or has an unresolved decl error.
        let root: ts.Expression = unwrappedCallee
        while (t.isPropertyAccessExpression(root) || t.isElementAccessExpression(root) || t.isCallExpression(root)) {
          root = skipParens(t, root.expression)
        }
        if (t.isIdentifier(root) && unresolvedImportNames.has(root.text)) {
          return { kind: "es", bound: "", known: false, promise: false, effectful: false }
        }
        if (unresolvedStarts.size > 0 && t.isIdentifier(root)) {
          const rSym = await symAt(root)
          const rDecl = rSym.found ? rSym.declarations?.find(d => d.fileName === f.ctx.fileName) : undefined
          if (rDecl) {
            const rStart = f.ctx.virtual.toOriginal(utf8ToUtf16(f.ast.text, rDecl.start), utf8ToUtf16(f.ast.text, rDecl.end))
            for (const u of unresolvedStarts) {
              if (u >= rStart.start && u < rStart.end) return { kind: "es", bound: "", known: false, promise: false, effectful: false }
            }
          }
        }
        // An ordinary `new C()` with no explicit constructor declaration is untracked unless `C` is `any`.
        if (t.isNewExpression(inv) && calleeType !== "any" && !calleeType?.split("|").some(m => m.trim() === "any")) {
          return { kind: "es", bound: "", known: false, promise, effectful }
        }
        if (calleeType === "any" || calleeType === "Function" || calleeType?.split("|").some(m => m.trim() === "any" || m.trim() === "Function")) {
          // Check if it's a binding with explicit `@throws`!
          const bind = await bindingThrowsOf(callee)
          if (bind.written) {
            const resolved = await resolveBound(bind.bound, bind.decl, inv, callee)
            return { kind: "foreign", bound: resolved, known: !!resolved, promise, effectful }
          }
          return { kind: "unknown", bound: "unknown", known: false, promise, effectful }
        }
        return { kind: "es", bound: "", known: false, promise, effectful }
      }

      const decl = sig.declarations[0]
      if (effectful) return { kind: "es", bound: "", known: false, promise: false, effectful: true, decl }

      // Parameter of a VibeLang function (typed as a concrete callable, not any/Function): caller's business.
      if (await isVibeParamCallee(callee)) {
        return { kind: "es", bound: "", known: false, promise, effectful: false, decl }
      }

      // VibeLang declaration (outside `module` blocks): never throws.
      if (isVibeSourceFile(decl.fileName) && !declInModuleBlock(t, decl, f.ast, f.ctx.fileName)) {
        return { kind: "es", bound: "", known: false, promise, effectful: false, decl }
      }

      // Check binding-level `@throws` on a foreign variable/property alias (overrides lib / effect / foreign).
      const bindingThrows = await bindingThrowsOf(callee)
      if (bindingThrows.written) {
        const resolved = await resolveBound(bindingThrows.bound, bindingThrows.decl ?? decl, inv, callee)
        return { kind: "foreign", bound: resolved, known: !!resolved, promise, effectful: false, decl }
      }

      // Built-in default library declaration.
      if (decl.defaultLibrary) {
        // Platform host globals (e.g. `performance.now()`, `console.log()`): owned by SX4402, not EK0403.
        let root: ts.Expression = callee
        while (t.isPropertyAccessExpression(root) || t.isElementAccessExpression(root)) root = skipParens(t, root.expression)
        if (t.isIdentifier(root) && PLATFORM_GLOBALS.has(root.text)) {
          return { kind: "platform", bound: "", known: false, promise, effectful: false, decl }
        }
        const key = libKey(decl)
        if (key === "TextDecoder.decode" && t.isCallExpression(inv) && isReplacingTextDecoder(t, f.ast, inv)) {
          return { kind: "builtin", bound: "", known: false, promise, effectful: false, decl }
        }
        const lib = libMethodThrows(key, decl)
        if (!lib.known) {
          // trust.go checkInvocation: a lib constructor or tag not in the shipped table stays untracked.
          if (!t.isCallExpression(inv)) return { kind: "es", bound: "", known: false, promise, effectful: false, decl }
          return { kind: "foreign", bound: "unknown", known: false, promise, effectful: false, decl }
        }
        return { kind: "builtin", bound: lib.bound, known: !!lib.bound, promise, effectful: false, decl }
      }

      // Pinned Effect packages & trusted VibeLang runtime packages.
      const pkg = packageInfo(decl.fileName)
      if (PINNED_EFFECT.has(pkg.name)) {
        const et = effectTableKeyFor(t, decl)
        if (et && !et.factory && et.key in EFFECT_CURATED) {
          const bound = EFFECT_CURATED[et.key]
          return { kind: "builtin", bound, known: true, promise, effectful: false, decl }
        }
        return { kind: "effect", bound: "", known: false, promise, effectful: false, decl }
      }
      if (TRUSTED_RUNTIME.has(pkg.name)) {
        return { kind: "effect", bound: "", known: false, promise, effectful: false, decl }
      }

      // Effect UI packages.
      if (EFFECT_UI.has(pkg.name)) {
        const doc = parseThrowsJSDoc(decl.jsDoc)
        if (doc.written) return { kind: "foreign", bound: doc.bound, known: !!doc.bound, promise, effectful: false, decl }
        const name = libDeclName(decl)
        if (effectUIThrowsName(name)) return { kind: "foreign", bound: "unknown", known: true, promise, effectful: false, decl }
        return { kind: "effect", bound: "", known: false, promise, effectful: false, decl }
      }

      // Platform packages (@types/node, etc.): owned by SX4402, not EK0403.
      if (PLATFORM_PKGS.has(pkg.name)) {
        return { kind: "platform", bound: "", known: false, promise, effectful: false, decl }
      }

      // Ordinary foreign declaration (.ts, .js, .d.ts, npm package, or `.vibe` `module` block).
      // A `@throws` tag on a `type F = () => ...` alias does NOT attach to its call signature (trust.go:261).
      if (!isTypeAliasFunctionType(t, decl)) {
        const doc = parseThrowsJSDoc(decl.jsDoc)
        if (doc.written) {
          const resolved = await resolveBound(doc.bound, decl, inv, callee)
          return { kind: "foreign", bound: resolved, known: !!resolved, promise, effectful: false, decl }
        }
      }
      return { kind: "foreign", bound: "unknown", known: false, promise, effectful: false, decl }
    })()
    trustCache.set(inv, hit)
    return hit
  }

  // Whether `call` is an Effect boundary call (`Effect.try`, `Effect.tryPromise`, `Effect.sync`, `Effect.promise`, `Effect.callback`, or `Result.try`).
  const isGenuineEffectCall = async (call: ts.CallExpression, apis: ReadonlySet<string>): Promise<boolean> => {
    const sig = await callSigAt(call)
    if (!sig.found || !sig.declarations?.length) {
      // Fallback for in-process unit tests without tsgo.
      const p = pathOf(t, call.expression)
      return p === "Effect.try" || p === "Effect.tryPromise" || p === "tryPromise" || p === "Effect.sync" || p === "sync" || p === "Effect.promise" || p === "Effect.callback" || p === "Result.try"
    }
    const decl = sig.declarations[0]
    const pkg = packageInfo(decl.fileName)
    if (pkg.name !== "effect") return false
    const isEffect = /\/Effect\.d\.ts$/.test(decl.fileName)
    const isResult = apis === ADMITTING_TRY_APIS && /\/Result\.d\.ts$/.test(decl.fileName)
    if (!isEffect && !isResult) return false
    const et = effectTableKeyFor(t, decl)
    const fnName = et?.key.split(":").pop()?.replace(/(\(\))+$/, "") ?? libDeclName(decl)
    if (isResult) return fnName === "try" || fnName === "try_"
    return apis.has(fnName)
  }

  const isBoundaryCall = (call: ts.CallExpression): Promise<boolean> => isGenuineEffectCall(call, BOUNDARY_EFFECT_APIS)

  // Walk an expression to ensure NO source alternative (conditionals, binary ops, non-null, const bindings, object literals)
  // is a non-admitting Effect API (e.g. `(flag ? Effect.sync : Effect.try)!` must NOT admit throws!).
  const isAdmittingTryValue = async (expr: ts.Expression, seen = new Set<ts.Node>()): Promise<boolean> => {
    let cur = expr
    while (t.isParenthesizedExpression(cur) || t.isNonNullExpression(cur) || t.isAsExpression(cur) || t.isSatisfiesExpression(cur) ||
      t.isExpressionWithTypeArguments(cur) || t.isTypeAssertionExpression(cur)) {
      cur = cur.expression
    }
    if (seen.has(cur)) return true
    seen.add(cur)
    if (t.isConditionalExpression(cur)) {
      return (await isAdmittingTryValue(cur.whenTrue, seen)) && (await isAdmittingTryValue(cur.whenFalse, seen))
    }
    if (t.isBinaryExpression(cur)) {
      const op = cur.operatorToken.kind
      if (op === t.SyntaxKind.CommaToken || op === t.SyntaxKind.EqualsToken) return isAdmittingTryValue(cur.right, seen)
      if (op === t.SyntaxKind.BarBarToken || op === t.SyntaxKind.AmpersandAmpersandToken || op === t.SyntaxKind.QuestionQuestionToken) {
        return (await isAdmittingTryValue(cur.left, seen)) && (await isAdmittingTryValue(cur.right, seen))
      }
      return true
    }
    const declIsNonAdmittingEffect = (d: QueryDeclaration): boolean => {
      if (packageInfo(d.fileName).name !== "effect") return false
      if (!/\/Effect\.d\.ts$/.test(d.fileName)) return false
      return !ADMITTING_TRY_APIS.has(libDeclName(d))
    }
    if (t.isIdentifier(cur)) {
      let init: ts.Expression | undefined
      const findConst = (n: ts.Node): void => {
        if (init) return
        if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === cur.text && !n.type && n.initializer &&
          t.isVariableDeclarationList(n.parent) && (n.parent.flags & t.NodeFlags.Const) !== 0) {
          init = n.initializer
        }
        t.forEachChild(n, findConst)
      }
      t.forEachChild(f.ast, findConst)
      if (init) return isAdmittingTryValue(init, seen)
      const sym = await symAt(cur)
      if (sym.found && sym.declarations?.length && sym.declarations.some(declIsNonAdmittingEffect)) return false
      return true
    }
    if (t.isPropertyAccessExpression(cur)) {
      const prop = cur.name.text
      let base: ts.Expression = cur.expression
      while (t.isParenthesizedExpression(base) || t.isNonNullExpression(base) || t.isAsExpression(base) || t.isSatisfiesExpression(base)) base = base.expression
      if (t.isConditionalExpression(base)) {
        const extractProp = (branch: ts.Expression): ts.Expression | undefined => {
          branch = skipParens(t, branch)
          if (!t.isObjectLiteralExpression(branch)) return undefined
          for (const p of branch.properties) {
            if (t.isPropertyAssignment(p) && t.isIdentifier(p.name) && p.name.text === prop) return p.initializer
            if (t.isShorthandPropertyAssignment(p) && p.name.text === prop) return p.name
          }
          return undefined
        }
        const a = extractProp(base.whenTrue), b = extractProp(base.whenFalse)
        if (a && b) return (await isAdmittingTryValue(a, seen)) && (await isAdmittingTryValue(b, seen))
      }
      const sym = await symAt(cur)
      if (sym.found && sym.declarations?.length && sym.declarations.some(declIsNonAdmittingEffect)) return false
      return true
    }
    return true
  }

  // Whether `call` admits throws in its `argIndex` / `propName` position via Effect.try / tryPromise / Result.try (incl. .call/.apply/.bind).
  const isAdmittingTryOwner = async (owner: OwnerCall): Promise<boolean> => {
    if (!t.isCallExpression(owner.call)) return false
    const { call, argIndex, propName, viaApplyArray } = owner
    if (argIndex === 0 && !viaApplyArray && (!propName || propName === "try") && await isGenuineEffectCall(call, ADMITTING_TRY_APIS) && await isAdmittingTryValue(call.expression)) return true
    // Native Function.prototype.call / .apply on Effect.try / Effect.tryPromise: `(Original.try<number>).call(null, () => ...)`
    if (argIndex === 1) {
      const cExpr = skipParens(t, call.expression)
      let method = ""
      let targetExpr: ts.Expression | undefined
      if (t.isPropertyAccessExpression(cExpr)) { method = cExpr.name.text; targetExpr = cExpr.expression }
      else if (t.isElementAccessExpression(cExpr)) {
        const kTy = await typeAt(cExpr.argumentExpression)
        const km = kTy && /^"(.*)"$|^'(.*)'$/.exec(kTy.trim())
        method = km?.[1] ?? km?.[2] ?? ""
        targetExpr = cExpr.expression
      }
      if ((method === "call" && !viaApplyArray || method === "apply" && viaApplyArray) && targetExpr) {
        const sig = await callSigAt(call)
        if (sig.found && sig.declarations?.some(d => d.defaultLibrary)) {
          let recv = targetExpr
          while (t.isParenthesizedExpression(recv) || t.isExpressionWithTypeArguments(recv) || t.isNonNullExpression(recv) || t.isAsExpression(recv) || t.isSatisfiesExpression(recv)) {
            recv = recv.expression
          }
          const recvSym = await symAt(recv)
          const isAdmittingRecv = recvSym.found && recvSym.declarations?.some(d => {
            const p = packageInfo(d.fileName).name
            return p === "effect" && (/\/Effect\.d\.ts$/.test(d.fileName) && ADMITTING_TRY_APIS.has(libDeclName(d)) || /\/Result\.d\.ts$/.test(d.fileName) && (libDeclName(d) === "try" || libDeclName(d) === "try_"))
          })
          if (isAdmittingRecv && await isAdmittingTryValue(targetExpr)) return !propName || propName === "try"
        }
      }
    }
    return false
  }

  // @rethrows parameter indices of an invocation's resolved signature.
  const rethrowsParamIndices = async (inv: Invocation): Promise<{ indices: Set<number>; restFrom: number }> => {
    const sig = await callSigAt(inv)
    if (!sig.found || !sig.declarations?.length) return { indices: new Set(), restFrom: Infinity }
    const decl = sig.declarations[0]
    const names = new Set<string>()
    if (decl.defaultLibrary) {
      const shipped = shippedRethrowsParam(decl)
      if (shipped) names.add(shipped)
    } else if (!isTypeAliasFunctionType(t, decl)) {
      for (const nm of parseRethrowsJSDoc(t, decl.jsDoc)) names.add(nm)
    }
    if (!names.size) return { indices: new Set(), restFrom: Infinity }
    const params = declRuntimeParams(t, decl.text)
    const indices = new Set<number>()
    let restFrom = Infinity
    for (let i = 0; i < params.length; i++) {
      if (names.has(params[i].name)) {
        indices.add(i)
        if (params[i].rest) restFrom = Math.min(restFrom, i)
      }
    }
    return { indices, restFrom }
  }

  // Compute runtime argument position of written argument `argIndex` (accounting for fixed tuple spreads before it and inside spread arrays).
  const runtimePositionOf = async (inv: Invocation, argIndex: number, spreadElementsBefore?: readonly ts.Expression[]): Promise<number> => {
    const args = t.isTaggedTemplateExpression(inv)
      ? [undefined, ...(t.isTemplateExpression(inv.template) ? inv.template.templateSpans.map(s => s.expression) : [])]
      : [...(inv.arguments ?? [])]
    let pos = argIndex
    for (let i = 0; i < argIndex && i < args.length; i++) {
      const a = args[i]
      if (!a || !t.isSpreadElement(a)) continue
      const ty = await typeAt(a.expression)
      const tupleElems = ty ? parseFixedTuple(ty) : undefined
      if (tupleElems) pos += tupleElems.length - 1
    }
    if (spreadElementsBefore?.length) {
      for (const el of spreadElementsBefore) {
        if (t.isSpreadElement(el)) {
          const ty = await typeAt(el.expression)
          const tupleElems = ty ? parseFixedTuple(ty) : undefined
          pos += tupleElems ? tupleElems.length : 1
        } else {
          pos += 1
        }
      }
    }
    return pos
  }

  // Whether `fn` (an inline arrow/function/method literal) has its throws admitted by its enclosing call.
  const throwsBelongToCall = async (home: ts.Node, site: ts.Node): Promise<boolean> => {
    if (t.isFunctionLike(home) && isEffectFunction(t, home) && inParameterListOf(t, site, home)) return false
    if (isGeneratorFn(t, home) && !inParameterListOf(t, site, home)) return false
    if (!(t.isArrowFunction(home) || t.isFunctionExpression(home) || t.isMethodDeclaration(home))) return false

    const owner = await ownerOf(home)
    if (!owner) return false
    // 1. Effect.try / Effect.tryPromise / Result.try (incl. { try: fn } and .call/.apply).
    if (await isAdmittingTryOwner(owner)) return true

    // 1b. Retired `try((...) => ..., ...)` hatch (owned by EK4616, not EK0401): either `$try(fn)` or `$try((fn, ...))`.
    if (t.isCallExpression(owner.call) && owner.argIndex === 0 && !owner.propName && isHelper(t, owner.call.expression, "$try")) {
      return true
    }

    // 2. Intrinsic `new Promise(executor)` or `super(executor)` extending Promise.
    if ((t.isNewExpression(owner.call) || t.isCallExpression(owner.call) && owner.call.expression.kind === t.SyntaxKind.SuperKeyword) &&
      owner.argIndex === 0 && !owner.propName) {
      const sig = await callSigAt(owner.call)
      if (sig.found && sig.declarations?.some(d => d.defaultLibrary && d.containerName === "PromiseConstructor")) return true
    }

    // 3. Parameter of a `@rethrows` call (unless `home` returns an Effect/Stream/Layer).
    if (!owner.propName && !owner.viaApplyArray) {
      const fnType = await f.typeOf(home)
      const retM = /=>\s*(.+)$/.exec(fnType ?? "")
      if (!isWhollyEffectfulType(retM?.[1], shadowedEffects)) {
        const { indices, restFrom } = await rethrowsParamIndices(owner.call)
        const rpos = await runtimePositionOf(owner.call, owner.argIndex, owner.spreadElementsBefore)
        if (indices.has(rpos) || rpos >= restFrom) return true
      }
    }

    // 4. Parameter whose effective type signature itself carries a non-never `@throws` tag (direct, rest array, or tuple rest).
    if (!owner.propName && !owner.viaApplyArray) {
      const sig = await callSigAt(owner.call)
      const decl = sig.declarations?.[0]
      if (decl) {
        const rpos = await runtimePositionOf(owner.call, owner.argIndex, owner.spreadElementsBefore)
        if (paramTypeAdmitsThrows(t, decl, rpos)) return true
      }
    }
    return false
  }

  // Known thrown types of a callback value passed to a `@rethrows` parameter.
  const callbackExprThrows = async (expr: ts.Expression, inEffect: boolean, expectedParamTypes?: readonly string[]): Promise<string | undefined> => {
    const e = skipParens(t, expr)
    if (t.isConditionalExpression(e)) {
      const [a, b] = await Promise.all([callbackExprThrows(e.whenTrue, inEffect, expectedParamTypes), callbackExprThrows(e.whenFalse, inEffect, expectedParamTypes)])
      return a && b ? `${a} | ${b}` : a ?? b
    }
    // Inline function/arrow literal: check its own activation for known-throwing calls (or nested rethrowing calls).
    if (t.isArrowFunction(e) || t.isFunctionExpression(e)) {
      if (isAsyncFn(t, e) && !isGeneratorFn(t, e)) return undefined
      if (isEffectFunction(t, e)) return undefined
      const fnType = await f.typeOf(e)
      const retM = /=>\s*(.+)$/.exec(fnType ?? "")
      if (isWhollyEffectfulType(retM?.[1], shadowedEffects)) return undefined
      const bounds: string[] = []
      const innerInvocations: Invocation[] = []
      const scan = (n: ts.Node): void => {
        if (isInvocation(t, n) && plainHomeOf(t, n, f) === e && (!isGeneratorFn(t, e) || inParameterListOf(t, n, e)) && !inCatchingTry(t, n, f, e)) {
          innerInvocations.push(n)
        }
        t.forEachChild(n, scan)
      }
      t.forEachChild(e, scan)
      for (const inv of innerInvocations) {
        const tr = await classifyInvocation(inv)
        if (tr.known && tr.bound) bounds.push(tr.bound)
        else if (inEffect && (tr.kind === "foreign" || tr.kind === "unknown") && tr.bound && !tr.promise) bounds.push(tr.bound)
        const nested = await rethrownByCall(inv, inEffect)
        if (nested) bounds.push(nested)
      }
      return bounds.length ? [...new Set(bounds)].join(" | ") : undefined
    }
    // Callable reference (identifier / property access / call returning a callable like `Schema.decodeUnknownSync(S)`):
    if (t.isIdentifier(e) || t.isPropertyAccessExpression(e) || t.isElementAccessExpression(e)) {
      const [sym, ty] = await Promise.all([symAt(e), typeAt(e)])
      if (await isTrustedValue(e, ty)) return undefined
      // Effectful callback never throws!
      const retTy = ty ? topLevelReturnType(ty) : undefined
      if (isWhollyEffectfulType(retTy, shadowedEffects, true)) return undefined
      if (sym.found && sym.declarations?.length) {
        // If overloaded and we know the callback parameter's expected param types, filter to the matching overload!
        let decls = sym.declarations
        if (decls.length > 1 && expectedParamTypes?.length) {
          const matched = decls.filter(d => overloadMatchesParamTypes(t, d, expectedParamTypes))
          if (matched.length) decls = matched
        }
        for (const d of decls) {
          if (isVibeSourceFile(d.fileName) && !declInModuleBlock(t, d, f.ast, f.ctx.fileName)) return undefined
          if (!d.defaultLibrary && declOwnEffectfulReturn(t, d, shadowedEffectTypesFor(t, d.fileName, shadowedEffects), true)) return undefined
          if (d.defaultLibrary) {
            const key = libKey(d)
            const lib = libMethodThrows(key, d)
            if (lib.known && lib.bound) return lib.bound
            if (!lib.known && inEffect) return "unknown"
            return undefined
          }
          const pkg = packageInfo(d.fileName)
          if (PINNED_EFFECT.has(pkg.name) || TRUSTED_RUNTIME.has(pkg.name)) {
            const et = effectTableKeyFor(t, d)
            if (et && !et.factory && et.key in EFFECT_CURATED) return EFFECT_CURATED[et.key]
            return undefined
          }
          const doc = parseThrowsJSDoc(d.jsDoc)
          if (doc.written) return doc.bound || undefined
          if (inEffect && !PLATFORM_PKGS.has(pkg.name)) return "unknown"
        }
      }
      if (ty === "any" || ty === "Function") return inEffect ? "unknown" : undefined
    }
    return undefined
  }

  // What `inv` throws through its `@rethrows` callback arguments (rethrows_known.go).
  const rethrownByCall = async (inv: Invocation, inEffect: boolean): Promise<string | undefined> => {
    const tr = await classifyInvocation(inv)
    if (tr.effectful) return undefined
    const { indices, restFrom } = await rethrowsParamIndices(inv)
    if (!indices.size && restFrom === Infinity) return undefined
    const sig = await callSigAt(inv)
    const sigDecl = sig.found ? sig.declarations?.[0] : undefined
    const rawArgs: (ts.Expression | undefined)[] = t.isTaggedTemplateExpression(inv)
      ? [undefined, ...(t.isTemplateExpression(inv.template) ? inv.template.templateSpans.map(s => s.expression) : [])]
      : [...(inv.arguments ?? [])]
    const bounds: string[] = []
    let pos = 0
    for (let i = 0; i < rawArgs.length; i++) {
      const arg = rawArgs[i]
      if (!arg) { pos++; continue }
      if (t.isSpreadElement(arg)) {
        const inner = skipParens(t, arg.expression)
        // Spread of an inline array/tuple literal `[fn1, fn2]`: check each element at its position!
        if (t.isArrayLiteralExpression(inner)) {
          for (const el of inner.elements) {
            if (indices.has(pos) || pos >= restFrom) {
              const b = await callbackExprThrows(el, inEffect, sigDecl ? expectedCallbackParamTypes(t, sigDecl, pos) : undefined)
              if (b) bounds.push(b)
            }
            pos++
          }
          continue
        }
        // Spread of a tuple/array variable: inspect its type string or initializer (same-file or imported).
        const spType = await typeAt(inner)
        const elems = spType ? parseTupleOrArrayElements(spType) : undefined
        if (elems) {
          // If it's a const tuple variable in this file, check its inline elements too!
          const initElems = findConstArrayElements(t, f.ast, inner)
          if (initElems) {
            for (const el of initElems) {
              if (indices.has(pos) || pos >= restFrom) {
                const b = await callbackExprThrows(el, inEffect, sigDecl ? expectedCallbackParamTypes(t, sigDecl, pos) : undefined)
                if (b) bounds.push(b)
              }
              pos++
            }
            continue
          }
          // Check declared symbol in another file (e.g. `export const args: [cb?: typeof risky] = [risky]` in lib.ts).
          const sym = await symAt(inner)
          const extDecl = sym.found ? sym.declarations?.[0] : undefined
          const extSf = extDecl ? parseDiskFile(t, extDecl.fileName) : undefined
          const extNode = extSf && extDecl ? findDeclNode(t, extSf, extDecl) : undefined
          if (extSf && extNode && t.isVariableDeclaration(extNode)) {
            const extElems = extractExternalTupleElementBounds(t, extSf, extNode, inEffect)
            if (extElems) {
              for (const b of extElems) {
                if ((indices.has(pos) || pos >= restFrom) && b) bounds.push(b)
                pos++
              }
              continue
            }
          }
          for (const _el of elems) {
            if (indices.has(pos) || pos >= restFrom) {
              if (sym.found && sym.declarations?.length) {
                const doc = parseThrowsJSDoc(sym.declarations.flatMap(d => d.jsDoc ?? []))
                if (doc.written && doc.bound) bounds.push(doc.bound)
              }
            }
            pos++
          }
          continue
        }
        pos++
        continue
      }
      if (indices.has(pos) || pos >= restFrom) {
        const b = await callbackExprThrows(arg, inEffect, sigDecl ? expectedCallbackParamTypes(t, sigDecl, pos) : undefined)
        if (b) bounds.push(b)
      }
      pos++
    }
    return bounds.length ? [...new Set(bounds)].join(" | ") : undefined
  }

  // Whether `fn` is a plain function whose return type is wholly Effect/Stream/Layer/Exit (`effectfulPlain` in trust.go).
  const isEffectfulPlainFn = async (fn: ts.Node): Promise<boolean> => {
    if (!t.isFunctionLike(fn) || isEffectFunction(t, fn) || isGenerator(t, fn) || isAsyncFn(t, fn)) return false
    // A plain catch handler passed to `$catch(x, (e) => ...)` is plain code of its own (trust.go:843).
    const owner = await ownerOf(fn)
    if (owner && t.isCallExpression(owner.call) && isHelper(t, owner.call.expression, "$catch")) return false
    // Written return type annotation, or inferred signature return type.
    if (fn.type && isWhollyEffectfulType(fn.type.getText(f.ast), shadowedEffects, true)) return true
    const fnType = await f.typeOf(t.isFunctionDeclaration(fn) && fn.name ? fn.name : fn)
    if (!fnType) return false
    const ret = topLevelReturnType(fnType)
    return isWhollyEffectfulType(ret, shadowedEffects, true)
  }

  // Walk the file and collect all throw statements and invocations to check.
  const pending: Promise<void>[] = []
  const visit = (node: ts.Node): void => {
    if (t.isModuleDeclaration(node)) return

    if (t.isThrowStatement(node)) {
      const home = plainHomeOf(t, node, f)
      if (home) {
        pending.push((async () => {
          f.report(node, 401, t.isSourceFile(home) ? THROW_TOP : THROW_PLAIN)
        })())
      }
    } else if (isInvocation(t, node)) {
      const inv = node
      const reportTarget = t.isCallExpression(inv) ? inv.expression : inv
      pending.push((async () => {
        const callee = skipParens(t, invokedExpression(t, inv))
        const home = plainHomeOf(t, inv, f)
        if (home) {
          // Plain synchronous code (module top-level, plain fn, generator, class field, or effect parameter defaults).
          const inEffParams = t.isFunctionLike(home) && isEffectFunction(t, home) && inParameterListOf(t, inv, home)
          const effPlain = !inEffParams && await isEffectfulPlainFn(home)
          if (inCatchingTry(t, inv, f)) return
          if (!inEffParams && await throwsBelongToCall(home, inv)) return
          const tr = await classifyInvocation(inv)
          if (tr.effectful || tr.kind === "platform") return

          // 1. Known-throwing call (written @throws, built-in table, curated Effect helper).
          if (tr.known && tr.bound) {
            if (inEffParams) f.report(inv, 401, format(CALL_EFFECT_PARAM, f.text(callee)))
            else f.report(inv, 401, format(CALL_PLAIN, f.text(callee), tr.bound))
            return
          }
          // 2. Effect parameter defaults or wholly-effectful plain function: unknown throwing is ALSO EK0401!
          if ((inEffParams || effPlain) && (tr.kind === "foreign" || tr.kind === "unknown") && tr.bound) {
            if (!await inBoundary(t, inv, isBoundaryCall, ownerOf)) {
              f.report(reportTarget, 401, format(inEffParams ? CALL_EFFECT_PARAM : CALL_PLAIN, f.text(callee), tr.bound))
            }
            return
          }
          // 3. Known throws through `@rethrows` callback arguments.
          const rethrown = await rethrownByCall(inv, false)
          if (rethrown) {
            f.report(inv, 401, format(CALL_PLAIN, f.text(callee), rethrown))
          }
          return
        }

        // Effect code (inside `$gen` / `$produce` body, outside Effect boundaries).
        if (!inEffectBody(t, inv, f)) return
        if (await inBoundary(t, inv, isBoundaryCall, ownerOf)) return
        const tr = await classifyInvocation(inv)
        if (tr.effectful || tr.kind === "platform" || tr.kind === "es" || tr.kind === "effect") {
          // Even when the callee itself throws never (e.g. Array.prototype.map or @throws {never}), a `@rethrows`
          // callback that may throw still makes the call EK0403!
          if (!tr.effectful && tr.kind !== "platform") {
            const rethrown = await rethrownByCall(inv, true)
            if (rethrown) f.report(reportTarget, 403, format(CALL_EFFECT, f.text(callee), rethrown))
          }
          return
        }
        // Promise-returning foreign calls are EK4401 (not EK0403).
        if (tr.promise && !tr.known) return
        if (tr.bound) {
          f.report(reportTarget, 403, tr.bound === "unknown" && !tr.known ? CALL_EFFECT_UNKNOWN : format(CALL_EFFECT, f.text(callee), tr.bound))
        } else {
          // `@throws {never}` or non-throwing built-in (e.g. `arr.map(...)`): still check `@rethrows` callbacks!
          const rethrown = await rethrownByCall(inv, true)
          if (rethrown) f.report(reportTarget, 403, format(CALL_EFFECT, f.text(callee), rethrown))
        }
      })())
    }

    t.forEachChild(node, visit)
  }
  t.forEachChild(f.ast, visit)
  await Promise.all(pending)
}

function topLevelReturnType(fnType: string): string | undefined {
  let depth = 0
  for (let i = 0; i < fnType.length - 1; i++) {
    const ch = fnType[i]
    if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (depth === 0 && ch === "=" && fnType[i + 1] === ">") return fnType.slice(i + 2).trim()
  }
  return undefined
}


function parseFixedTuple(type: string): string[] | undefined {
  const m = /^(?:readonly\s+)?\[([\s\S]*)\]$/.exec(type.trim())
  if (!m) return undefined
  const elems = splitTopLevelCommas(m[1])
  if (elems.some(e => e.startsWith("...") || /\?:/.test(e) || e.endsWith("?"))) return undefined
  return elems
}

function parseTupleOrArrayElements(type: string): string[] | undefined {
  const t = type.trim()
  const m = /^(?:readonly\s+)?\[([\s\S]*)\]$/.exec(t)
  if (m) return splitTopLevelCommas(m[1])
  const arr = /^(?:readonly\s+)?(.+)\[\]$/.exec(t) ?? /^(?:Readonly)?Array<(.+)>$/.exec(t)
  return arr ? [arr[1].trim()] : undefined
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (ch === "," && depth === 0) { parts.push(text.slice(from, i).trim()); from = i + 1 }
  }
  const last = text.slice(from).trim()
  if (last) parts.push(last)
  return parts
}

function findConstArrayElements(t: typeof ts, ast: ts.SourceFile, expr: ts.Expression): readonly ts.Expression[] | undefined {
  if (!t.isIdentifier(expr)) return undefined
  let found: readonly ts.Expression[] | undefined
  const walk = (n: ts.Node): void => {
    if (found) return
    if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === expr.text && n.initializer &&
      t.isVariableDeclarationList(n.parent) && (n.parent.flags & t.NodeFlags.Const) !== 0) {
      let init = skipParens(t, n.initializer)
      if (t.isAsExpression(init) || t.isSatisfiesExpression(init)) init = skipParens(t, init.expression)
      if (t.isArrayLiteralExpression(init)) found = init.elements
    }
    t.forEachChild(n, walk)
  }
  t.forEachChild(ast, walk)
  return found
}

/** Whether the effective parameter type at `rpos` of `decl` has a call signature carrying a non-never `@throws` tag. */
function paramTypeAdmitsThrows(t: typeof ts, decl: QueryDeclaration, rpos: number): boolean {
  const sf = parseDiskFile(t, decl.fileName)
  const node = sf && findDeclNode(t, sf, decl)
  if (!sf || !node || !t.isFunctionLike(node)) return false
  const params = [...node.parameters]
  if (params.length && t.isIdentifier(params[0].name) && params[0].name.text === "this") params.shift()
  let paramType: ts.TypeNode | undefined
  if (rpos < params.length && !params[rpos].dotDotDotToken) {
    paramType = params[rpos].type
  } else {
    const restIdx = params.findIndex(p => !!p.dotDotDotToken)
    if (restIdx >= 0 && rpos >= restIdx) {
      const rt = params[restIdx].type
      const offset = rpos - restIdx
      if (rt) {
        const inner = unwrapTypeParens(t, rt)
        if (t.isArrayTypeNode(inner)) paramType = inner.elementType
        else if (t.isTypeReferenceNode(inner) && t.isIdentifier(inner.typeName) && /^(?:Readonly)?Array$/.test(inner.typeName.text) && inner.typeArguments?.length) {
          paramType = inner.typeArguments[0]
        } else if (t.isTupleTypeNode(inner) && offset < inner.elements.length) {
          const el = inner.elements[offset]
          paramType = t.isNamedTupleMember(el) ? el.type : t.isOptionalTypeNode(el) ? el.type : t.isRestTypeNode(el) ? el.type : el
        } else if (t.isTypeOperatorNode(inner) && inner.operator === t.SyntaxKind.ReadonlyKeyword) {
          const opInner = unwrapTypeParens(t, inner.type)
          if (t.isArrayTypeNode(opInner)) paramType = opInner.elementType
          else if (t.isTupleTypeNode(opInner) && offset < opInner.elements.length) {
            const el = opInner.elements[offset]
            paramType = t.isNamedTupleMember(el) ? el.type : t.isOptionalTypeNode(el) ? el.type : t.isRestTypeNode(el) ? el.type : el
          }
        }
      }
    }
  }
  if (!paramType) return false
  return typeNodeAdmitsThrows(t, sf, paramType, new Set())
}

function unwrapTypeParens(t: typeof ts, tn: ts.TypeNode): ts.TypeNode {
  while (t.isParenthesizedTypeNode(tn)) tn = tn.type
  return tn
}

function typeNodeAdmitsThrows(t: typeof ts, sf: ts.SourceFile, tn: ts.TypeNode, seen: Set<string>): boolean {
  tn = unwrapTypeParens(t, tn)
  const hasNonNever = (node: ts.Node): boolean => {
    const raw = sf.text.slice(node.pos, node.end)
    if (!/@(?:throws|exception)\b/.test(raw)) return false
    const c = parseThrowsJSDoc([raw])
    return c.written && (c.unknown || !!c.bound)
  }
  if (t.isUnionTypeNode(tn)) return tn.types.some(m => typeNodeAdmitsThrows(t, sf, m, seen))
  if (t.isFunctionTypeNode(tn)) return hasNonNever(tn)
  if (t.isTypeLiteralNode(tn)) return tn.members.some(m => t.isCallSignatureDeclaration(m) && hasNonNever(m))
  if (t.isTypeReferenceNode(tn) && t.isIdentifier(tn.typeName)) {
    const name = tn.typeName.text
    if (seen.has(name)) return false
    seen.add(name)
    for (const s of sf.statements) {
      if (t.isTypeAliasDeclaration(s) && s.name.text === name) return typeNodeAdmitsThrows(t, sf, s.type, seen)
      if (t.isInterfaceDeclaration(s) && s.name.text === name) {
        return s.members.some(m => t.isCallSignatureDeclaration(m) && hasNonNever(m))
      }
    }
  }
  return false
}

/** Resolves thrown bounds of tuple elements declared in an external `.ts` file (e.g. `export const args: [cb?: typeof risky] = [risky]`). */
function extractExternalTupleElementBounds(t: typeof ts, sf: ts.SourceFile, vd: ts.VariableDeclaration, inEffect: boolean): (string | undefined)[] | undefined {
  const boundOfIdent = (name: string): string | undefined => {
    for (const s of sf.statements) {
      if (t.isFunctionDeclaration(s) && s.name?.text === name) {
        const raw = sf.text.slice(s.pos, s.getStart(sf))
        const doc = parseThrowsJSDoc([raw])
        if (doc.written) return doc.bound || undefined
        return inEffect ? "unknown" : undefined
      }
      if (t.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          if (t.isIdentifier(d.name) && d.name.text === name) {
            const raw = sf.text.slice(s.pos, s.getStart(sf))
            const doc = parseThrowsJSDoc([raw])
            if (doc.written) return doc.bound || undefined
            return inEffect ? "unknown" : undefined
          }
        }
      }
    }
    return undefined
  }
  // 1. Check written tuple type `[cb?: typeof risky]` or `readonly [prefix: number, cb?: typeof risky]`
  if (vd.type) {
    let tn = unwrapTypeParens(t, vd.type)
    if (t.isTypeOperatorNode(tn) && tn.operator === t.SyntaxKind.ReadonlyKeyword) tn = unwrapTypeParens(t, tn.type)
    if (t.isTupleTypeNode(tn)) {
      return tn.elements.map(el => {
        let inner: ts.TypeNode = t.isNamedTupleMember(el) ? el.type : t.isOptionalTypeNode(el) ? el.type : el
        inner = unwrapTypeParens(t, inner)
        if (t.isTypeQueryNode(inner) && t.isIdentifier(inner.exprName)) return boundOfIdent(inner.exprName.text)
        return undefined
      })
    }
  }
  // 2. Fall back to array literal initializer `[risky]`
  if (vd.initializer) {
    let init = skipParens(t, vd.initializer)
    if (t.isAsExpression(init) || t.isSatisfiesExpression(init)) init = skipParens(t, init.expression)
    if (t.isArrayLiteralExpression(init)) {
      return init.elements.map(el => t.isIdentifier(el) ? boundOfIdent(el.text) : undefined)
    }
  }
  return undefined
}

// ---------------------------------------------------------------- Never-bound & overload helpers

const DISJOINT_PRIMITIVES = new Set(["string", "number", "boolean", "symbol", "bigint", "null", "undefined", "void"])

function splitTopLevelUnion(text: string): string[] {
  const parts: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if ("<([{".includes(ch)) depth++
    else if (">)]}".includes(ch)) depth--
    else if (ch === "|" && depth === 0) { parts.push(text.slice(from, i).trim()); from = i + 1 }
  }
  const last = text.slice(from).trim()
  if (last) parts.push(last)
  return parts
}

function isSimpleNeverTypeExpr(t: typeof ts, expr: string, sf: ts.SourceFile | undefined, seen = new Set<string>()): boolean {
  const s = expr.trim().replace(/^\((.*)\)$/, "$1").trim()
  if (s === "never") return true
  if (seen.has(s)) return false
  seen.add(s)
  const ex = /^Exclude<([\s\S]+)>$/.exec(s)
  if (ex) {
    const args = splitTopLevelCommas(ex[1])
    if (args.length === 2 && (args[0] === args[1] || args[1] === "any" || args[1] === "unknown")) return true
  }
  const ext = /^Extract<([\s\S]+)>$/.exec(s)
  if (ext) {
    const args = splitTopLevelCommas(ext[1])
    if (args.length === 2 && args[0] !== args[1] && DISJOINT_PRIMITIVES.has(args[0]) && DISJOINT_PRIMITIVES.has(args[1])) return true
  }
  if (!sf) return false
  const ref = /^([A-Za-z_$][\w$]*)(?:<([\s\S]+)>)?$/.exec(s)
  if (!ref) return false
  const [, name, rawArgs] = ref
  const typeArgs = rawArgs ? splitTopLevelCommas(rawArgs) : []
  for (const stmt of sf.statements) {
    if (!t.isTypeAliasDeclaration(stmt) || stmt.name.text !== name) continue
    let rhs = stmt.type.getText(sf).trim()
    if (stmt.typeParameters?.length) {
      for (let i = 0; i < stmt.typeParameters.length; i++) {
        const tp = stmt.typeParameters[i]
        const replacement = typeArgs[i] ?? tp.default?.getText(sf).trim()
        if (replacement) rhs = rhs.replace(new RegExp(`\\b${tp.name.text}\\b`, "g"), replacement)
      }
    }
    return splitTopLevelUnion(rhs).every(m => isSimpleNeverTypeExpr(t, m, sf, seen))
  }
  return false
}

/** Extracts the receiver type string of a callee (including through const aliases and object destructuring). */
async function resolveReceiverType(t: typeof ts, ast: ts.SourceFile, callee: ts.Expression, typeAt: (n: ts.Node) => Promise<string | undefined>, seen = new Set<string>()): Promise<string | undefined> {
  const c = skipParens(t, callee)
  if (t.isPropertyAccessExpression(c) || t.isElementAccessExpression(c)) return typeAt(c.expression)
  if (!t.isIdentifier(c) || seen.has(c.text)) return undefined
  seen.add(c.text)
  let found: { init: ts.Expression; path: string[] } | undefined
  const walk = (n: ts.Node): void => {
    if (found) return
    if (t.isVariableDeclaration(n) && n.initializer) {
      if (t.isIdentifier(n.name) && n.name.text === c.text) {
        found = { init: n.initializer, path: [] }; return
      }
      if (t.isObjectBindingPattern(n.name)) {
        const p = findBindingPath(t, n.name, c.text)
        if (p) { found = { init: n.initializer, path: p }; return }
      }
    }
    t.forEachChild(n, walk)
  }
  t.forEachChild(ast, walk)
  if (!found) return undefined
  if (found.path.length === 0) return resolveReceiverType(t, ast, found.init, typeAt, seen)
  // Object destructuring: `const { reader: { read } } = nested` -> path is `["reader", "read"]` (parent container is `["reader"]`).
  const parentPath = found.path.slice(0, -1)
  let ty = await typeAt(found.init)
  for (const prop of parentPath) {
    if (!ty) return undefined
    const pm = new RegExp(`(?:readonly\\s+)?${prop.replace(/\$/g, "\\$")}\\??\\s*:\\s*([^;},]+)`).exec(ty)
    ty = pm?.[1]?.trim()
  }
  return ty
}

function findBindingPath(t: typeof ts, pat: ts.ObjectBindingPattern, target: string): string[] | undefined {
  for (const el of pat.elements) {
    const key = el.propertyName
      ? (t.isIdentifier(el.propertyName) || t.isStringLiteral(el.propertyName) ? el.propertyName.text : undefined)
      : (t.isIdentifier(el.name) ? el.name.text : undefined)
    if (!key) continue
    if (t.isIdentifier(el.name) && el.name.text === target) return [key]
    if (t.isObjectBindingPattern(el.name)) {
      const sub = findBindingPath(t, el.name, target)
      if (sub) return [key, ...sub]
    }
  }
  return undefined
}

async function resolvesToNever(
  t: typeof ts,
  member: string,
  decl: QueryDeclaration | undefined,
  inv: Invocation,
  callee: ts.Expression,
  ast: ts.SourceFile,
  typeAt: (n: ts.Node) => Promise<string | undefined>,
): Promise<boolean> {
  const sf = decl ? parseDiskFile(t, decl.fileName) : undefined
  if (isSimpleNeverTypeExpr(t, member, sf)) return true
  if (!sf || !decl || !/^[A-Za-z_$][\w$]*$/.test(member)) return false
  const node = findDeclNode(t, sf, decl)
  if (!node) return false
  // 1. Type parameter on the callable itself (`read<T>()`, `defaultRead<T = never>()`, `tag<T>()`).
  if (t.isFunctionLike(node) && node.typeParameters?.length) {
    const idx = node.typeParameters.findIndex(p => p.name.text === member)
    if (idx >= 0) {
      const explicit = inv.typeArguments?.[idx]?.getText(ast).trim()
      if (explicit) return isSimpleNeverTypeExpr(t, explicit, ast)
      const def = node.typeParameters[idx].default?.getText(sf).trim()
      if (def) return isSimpleNeverTypeExpr(t, def, sf)
    }
  }
  // 2. Type parameter on the enclosing class/interface (`Box<T>`, `Reader<T>`).
  for (let p = node.parent; p; p = p.parent) {
    if ((t.isInterfaceDeclaration(p) || t.isClassDeclaration(p)) && p.typeParameters?.length) {
      const idx = p.typeParameters.findIndex(tp => tp.name.text === member)
      if (idx < 0) continue
      // `new Box<never>()`
      if (t.isNewExpression(inv) && inv.typeArguments?.[idx]) {
        return isSimpleNeverTypeExpr(t, inv.typeArguments[idx].getText(ast).trim(), ast)
      }
      // `reader.read()` or destructured/aliased `read()` from `Reader<never>`
      const recvType = await resolveReceiverType(t, ast, callee, typeAt)
      if (recvType) {
        const gm = /<([\s\S]+)>/.exec(recvType)
        if (gm) {
          const tArgs = splitTopLevelCommas(gm[1])
          if (tArgs[idx]) return isSimpleNeverTypeExpr(t, tArgs[idx], ast)
        }
      }
      const def = p.typeParameters[idx].default?.getText(sf).trim()
      if (def) return isSimpleNeverTypeExpr(t, def, sf)
    }
  }
  return false
}

/** Extracts expected parameter type strings of a callback parameter at `pos` of `decl` (e.g. `cb: (text: string) => unknown` -> `["string"]`). */
function expectedCallbackParamTypes(t: typeof ts, decl: QueryDeclaration, pos: number): string[] | undefined {
  const sf = parseDiskFile(t, decl.fileName)
  const node = sf && findDeclNode(t, sf, decl)
  if (!sf || !node || !t.isFunctionLike(node)) return undefined
  const params = [...node.parameters]
  if (params.length && t.isIdentifier(params[0].name) && params[0].name.text === "this") params.shift()
  const pt = params[pos]?.type
  if (!pt) return undefined
  const inner = unwrapTypeParens(t, pt)
  if (!t.isFunctionTypeNode(inner)) return undefined
  return inner.parameters.map(p => p.type?.getText(sf).trim() ?? "any")
}

function overloadMatchesParamTypes(t: typeof ts, decl: QueryDeclaration, expected: readonly string[]): boolean {
  const sf = parseDiskFile(t, decl.fileName)
  const node = sf && findDeclNode(t, sf, decl)
  if (!sf || !node || !t.isFunctionLike(node)) return false
  // Skip implementation signature when overloads exist.
  if (t.isFunctionDeclaration(node) && node.body) return false
  const params = [...node.parameters]
  if (params.length && t.isIdentifier(params[0].name) && params[0].name.text === "this") params.shift()
  if (params.length < expected.length) return false
  return expected.every((want, i) => {
    const have = params[i]?.type?.getText(sf).trim()
    return !have || have === want || have === "unknown" || have === "any" || have.split("|").map(s => s.trim()).includes(want)
  })
}
