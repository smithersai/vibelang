#!/usr/bin/env node
// Equivalence harness for intentional differences from the Go mapper (a splice lowering where vibelangmapper reprints,
// spec 5B). For each fixture it compares lang-mapper's projection with the Go golden's:
//
//   1. type checking: both virtual files are checked by the patched tsgo (packages/tsgo) against a stub prelude that
//      re-exports the runtime's pattern-matching helpers (packages/runtime/src/match.ts, match-cache.ts) with their
//      real types; the diagnostics must agree in code and source span (each mapped back through its own segments);
//   2. runtime: both are transpiled to JavaScript and run with the same helpers on sample inputs, the file's free
//      names bound to samples; console output, exported and top-level function results on sample arguments, and the
//      values of the file's names afterwards (pattern bindings included) must agree. A projection with a syntax error
//      is not executable; the Go projection runs as a sloppy script (its top-level bindings may be undeclared
//      assignments), lang-mapper's in strict mode.
//
//   node test/equivalence.mjs --pack match              fixtures whose accepted.json reason starts with REASON
//   node test/equivalence.mjs --pack match --corpus     the same for packs/match/parity-accepted.json's corpus goldens
//   options: --all (every accepted fixture)  --filter RE  --show N
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { DEFAULT_COMPOSITION } from "vibelang-lang-dag"
import { codecFor, KindVerbatim, virtualToOriginalSpan } from "vibelang-lang-lower"
import { tsgoPath } from "../../tsgo/index.mjs"
import { createProjector } from "./parity.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const runtime = resolve(here, "../../runtime/src")
export const REASON = "splice lowering (spec 5B): type-check + runtime equivalent"
/**
 * The reason for a binding is at top level, whose lets vibelangmapper leaves undeclared (EK9001): its projection is
 * compared once the names it uses undeclared and lang-mapper declares are declared (repair).
 */
export const REASON_UNDECLARED = `${REASON} once vibelangmapper's undeclared top-level is lets (EK9001) are declared`

/** Whether text has no syntax error (TypeScript then reports no semantic diagnostic of any file). */
const parses = text => ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest).parseDiagnostics.length === 0
const notFound = d => (d.code === 2304 || d.code === 2552) && /^Cannot find name '([^']*)'/.exec(d.message)?.[1]

/** The Go projection with `names` declared at the end of its prelude line (match caches from the prelude's $matchCache). */
function repair(go, names) {
  const nl = go.text.indexOf("\n")
  if (Buffer.byteLength(go.text.slice(0, nl)) !== nl) throw new Error("the prelude line is not ASCII")
  const caches = names.filter(n => /^\$matchCache\d+$/.test(n)), lets = names.filter(n => !caches.includes(n))
  const add = ` import { $matchCache as $repairCache } from "vibelang-ts-mapper/prelude";${lets.length ? ` let ${lets.join(", ")};` : ""}${caches.map(c => ` const ${c} = $repairCache();`).join("")}`
  return { key: `${go.key}r`, text: go.text.slice(0, nl) + add + go.text.slice(nl), segments: go.segments.map(([vs, ve, ...rest]) => vs >= nl ? [vs + add.length, ve + add.length, ...rest] : [vs, ve, ...rest]) }
}

/** The stub prelude: the runtime's match helpers, `any` for every other name a projection imports. */
function prelude(names) {
  const own = new Set(["$is", "$extract", "$rest", "$relates", "$relation", "$noMatch", "$patternError", "$matchCache", "$propertyKey", "$PreludeLoaded", "Exit", "Option", "Result"])
  return [
    `export { $is, $extract, $rest, $relates, $relation, $noMatch, $patternError } from "./match.ts"`,
    `export { $matchCache } from "./match-cache.ts"`,
    `export const $propertyKey = (key: unknown): PropertyKey => Reflect.ownKeys({ [key as PropertyKey]: undefined })[0] as PropertyKey`,
    `export type $PreludeLoaded = true`,
    `export type $TagMatch<T, K extends string> = T extends { readonly _tag: K } ? T : T & { readonly _tag: K }`,
    ...["Exit:isSuccess:isFailure", "Option:isSome:isNone", "Result:isSuccess:isFailure"].map(s => {
      const [m, a, b] = s.split(":")
      return `export const ${m} = { ${a}: (u: unknown): boolean => (u as { _tag?: unknown } | null)?._tag === "${a.slice(2)}", ${b}: (u: unknown): boolean => (u as { _tag?: unknown } | null)?._tag === "${b.slice(2)}" }`
    }),
    ...[...names].filter(n => !own.has(n) && n !== "$TagMatch").map(n => `export declare const ${n}: any`),
  ].join("\n") + "\n"
}

const IMPORT = /^import \{ ([^}]*) \} from "vibelang-ts-mapper\/prelude"; true satisfies \$PreludeLoaded;/
const importedNames = text => (IMPORT.exec(text)?.[1] ?? "").split(", ").filter(Boolean).map(s => s.replace(/^type /, "").replace(/ as .*/, ""))

/** Writes the stub prelude module (TypeScript sources) into dir. */
function writePrelude(dir, names) {
  mkdirSync(dir, { recursive: true })
  for (const file of ["match.ts", "match-cache.ts", "custom-matcher-symbol.ts"]) {
    writeFileSync(join(dir, file), readFileSync(join(runtime, file), "utf8").replace(/^import "\.\/version\.js"\n/m, "").replace(/from "\.\/([\w-]+)\.js"/g, "from \"./$1.ts\""))
  }
  writeFileSync(join(dir, "prelude.ts"), prelude(names))
}

/** Type-checks each projection with tsgo; returns, per projection key, its diagnostics mapped to source spans. */
function typecheck(work, projections) {
  const names = new Set(projections.flatMap(p => importedNames(p.text)))
  writePrelude(join(work, "prelude"), names)
  for (const p of projections) writeFileSync(join(work, `${p.key}.ts`), p.text)
  // TypeScript reports no semantic diagnostic while any file has a syntax error: a file with one keeps its syntax
  // errors (all a check of it alone reports) and the rest are checked again without it.
  const byFile = new Map(projections.map(p => [p.key, []]))
  for (let pending = projections; pending.length;) {
    writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: "es2024", module: "esnext", moduleResolution: "bundler", lib: ["esnext", "dom"],
        types: [], skipLibCheck: true, allowImportingTsExtensions: true, paths: { "vibelang-ts-mapper/prelude": ["./prelude/prelude.ts"] } },
      files: pending.map(p => `${p.key}.ts`),
    }))
    const run = spawnSync(tsgoPath(), ["-p", ".", "--pretty", "false"], { cwd: work, encoding: "utf8" })
    for (const p of pending) byFile.set(p.key, [])
    for (const line of (run.stdout + run.stderr).split("\n")) {
      const m = /^(.+?)\.ts\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line)
      if (!m) { if (/error TS/.test(line)) throw new Error(`tsgo: ${line}`); continue }
      if (m[1].startsWith("prelude/")) throw new Error(`the stub prelude does not check: ${line}`)
      const p = projections.find(q => q.key === m[1]), lines = p.text.split("\n")
      const offset = lines.slice(0, Number(m[2]) - 1).reduce((n, l) => n + l.length + 1, 0) + Number(m[3]) - 1
      byFile.get(m[1]).push({ code: Number(m[4]), offset, message: m[5] })
    }
    const syntax = pending.filter(p => !parses(p.text))
    pending = syntax.length && syntax.length < pending.length ? pending.filter(p => !syntax.includes(p)) : []
  }
  return new Map(projections.map(p => {
    const virtual = codecFor(p.text, "utf-8"), segments = p.segments.map(([vs, ve, os, oe, kind]) => ({ virtualStart: vs, virtualEnd: ve, originalStart: os, originalEnd: oe, kind }))
    return [p.key, byFile.get(p.key).map(d => {
      // tsgo reports a position; the span of the token there, as TypeScript reports it.
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, p.text)
      scanner.resetTokenState(d.offset)
      scanner.scan()
      const start = virtual.toWire(d.offset), end = virtual.toWire(Math.max(scanner.getTokenEnd(), d.offset))
      const [from, to] = virtualToOriginalSpan(segments, start, end)
      return { code: d.code, from, to, message: d.message }
    }).sort((a, b) => a.from - b.from || a.code - b.code)]
  }))
}

const SANDBOX = `
var __log = [], __limit = 200
var console = { log: (...a) => { if (__log.push(a.map(x => __ser(x)).join(" ")) > __limit) throw new Error("log limit") } }
function __ser(v, depth = 0, seen = new Set()) {
  if (v === undefined) return "undefined"
  if (typeof v === "bigint") return v + "n"
  if (typeof v === "symbol") return v.toString()
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v)
  if (typeof v === "function") return "[Function " + v.name + "]"
  if (v === null || typeof v !== "object") return JSON.stringify(v)
  if (seen.has(v) || depth > 4) return "[Circular]"
  seen.add(v)
  if (v instanceof Error) return "[" + v.name + ": " + v.message + "]"
  if (v instanceof Promise) return "[Promise]"
  const tag = Object.prototype.toString.call(v)
  if (Array.isArray(v)) return "[" + v.map(x => __ser(x, depth + 1, seen)).join(",") + "]"
  if (v instanceof Map) return "Map{" + [...v].map(([k, x]) => __ser(k, depth + 1, seen) + "=>" + __ser(x, depth + 1, seen)).join(",") + "}"
  return tag + "{" + Reflect.ownKeys(v).map(k => String(k) + ":" + __ser(v[k], depth + 1, seen)).join(",") + "}"
}
function __samples() {
  class Sample { constructor(v) { this.v = v } }
  return [undefined, null, 0, 1, 2, -0, "a", "value", true, 3n, [], [1], [1, 2], [3, [{ a: 4 }]], [[1], 2], v => [v], { id: 1 },
    { id: 2, kind: "x" }, { value: 2 }, { n: 3 }, { a: 1, b: 2 }, { next: { next: null } }, { done: false, value: 5 }, { done: true },
    { _tag: "Failure", cause: 7 }, { _tag: "Some", value: 8 }, [1, 2, 3][Symbol.iterator](), new Map([["k", 1]]), Sample,
    function matcher(v) { return [v] }, new Sample(9), { value: { value: 1 } }, { [Symbol.for("Symbol.customMatcher")]: v => v != null && [v] },
    [{ id: 1 }, { id: 2 }], { a: { b: { c: 1 } } }]
}
function __call(f, args) { try { return __ser(f(...args)) } catch (e) { return "throws " + __ser(e) } }
`
const SAMPLE_COUNT = vm.runInContext(`${SANDBOX}; __samples().length`, vm.createContext({}))

/** The module wrapper: __bound reads every name the source spells, after the module ran (or threw). */
function wrap(js, names, strict) {
  const reads = names.map(n => `${JSON.stringify(n)}: (() => { try { return ${n} } catch (e) { return "<" + e.name + ">" } })()`).join(", ")
  return `(function (exports, require) { ${strict ? "\"use strict\"; " : ""}__record(function __bound() { return { ${reads} } });\n${js}\n})`
}

/** Runs a projection on scenario i: its output, exports' and functions' results, then its names' values. */
function execute(text, { free, names, strict, helpers }, i) {
  const js = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText.replace(/^"use strict";\n/, "")
  const context = vm.createContext({})
  vm.runInContext(SANDBOX, context)
  const script = `(() => {
    const s = __samples(), pick = k => s[(${i} + k) % s.length], out = []
    ${free.map((n, k) => `globalThis[${JSON.stringify(n)}] = pick(${k})`).join("; ")}
    let bound = () => ({}), exports = {}, threw
    globalThis.__record = f => { bound = f }
    try { (${wrap(js, names, strict)})(exports, m => __helpers) } catch (e) { threw = __ser(e) }
    out.push("module: " + (threw ?? "ok"))
    const values = bound(), fns = [...Object.entries(exports), ...Object.entries(values).filter(([n, v]) => typeof v === "function" && globalThis[n] !== v)]
    for (const [n, f] of fns) if (typeof f === "function") out.push(n + "(" + f.length + ") = " + __call(f, Array.from({ length: Math.max(f.length, 1) }, (_, k) => pick(k + 1))))
    out.push("names: " + __ser(bound()))
    out.push("log: " + __log.join(" | "))
    return out.join("\\n")
  })()`
  context.__helpers = helpers(context)
  try { return vm.runInContext(script, context, { timeout: 500 }) } catch (e) { return `timeout or failure: ${e?.message}` }
}

/** The stub prelude for running: the runtime's helpers transpiled into the context. */
function runtimeHelpers(names) {
  const sources = Object.fromEntries(["custom-matcher-symbol.ts", "match.ts", "match-cache.ts"].map(f => [f, ts.transpileModule(readFileSync(join(runtime, f), "utf8").replace(/^import "\.\/version\.js"\n/m, ""), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText]))
  const preludeJs = ts.transpileModule(prelude(names).replace(/^export declare const (\S+): any$/gm, "export const $1 = undefined as any"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  return context => {
    const cache = {}
    const load = file => {
      if (cache[file]) return cache[file].exports
      const module = cache[file] = { exports: {} }
      vm.runInContext(`(function (exports, require, module) { ${file === "prelude" ? preludeJs : sources[file]} })`, context)(module.exports, spec => load(spec.replace(/^\.\//, "").replace(/\.(js|ts)$/, ".ts")), module)
      return module.exports
    }
    return load("prelude")
  }
}

/** Compares lang-mapper's projections of `fixtures` (golden paths without .json) with the goldens'. */
export async function equivalence({ composition, goldens, root, fixtures, repaired = [] }) {
  const project = await createProjector(composition)
  const work = mkdtempSync(join(tmpdir(), "lang-mapper-equivalence-"))
  try {
    const cases = fixtures.map((rel, n) => {
      const golden = JSON.parse(readFileSync(join(goldens, `${rel}.json`), "utf8")), source = readFileSync(join(root, rel), "utf8")
      const lang = project(join(root, rel), source)
      return { rel, source, go: { key: `go${n}`, text: golden.text, segments: golden.segments }, lang: { key: `lang${n}`, text: lang.text, segments: lang.segments } }
    })
    const checked = typecheck(work, cases.flatMap(c => [c.go, c.lang]))
    const fixes = cases.filter(c => repaired.includes(c.rel))
    for (const c of fixes) {
      const declared = new Set(checked.get(c.lang.key).map(notFound))
      c.go = repair(c.go, [...new Set(checked.get(c.go.key).map(notFound).filter(n => n && !declared.has(n)))])
    }
    if (fixes.length) for (const [key, diagnostics] of typecheck(join(work, "repaired"), fixes.map(c => c.go))) checked.set(key, diagnostics)
    const helpers = runtimeHelpers(new Set(cases.flatMap(c => [...importedNames(c.go.text), ...importedNames(c.lang.text)])))
    return cases.map(c => {
      const go = checked.get(c.go.key), lang = checked.get(c.lang.key)
      const key = d => `TS${d.code}@${d.from}-${d.to}`
      const types = { equal: JSON.stringify(go.map(key)) === JSON.stringify(lang.map(key)), go, lang }
      const syntax = !parses(c.go.text) || !parses(c.lang.text)
      // A name both projections use undeclared is the program's free name, which a scenario binds to a sample.
      const goFree = new Set(go.map(notFound))
      const free = [...new Set(lang.map(notFound).filter(n => n && !n.startsWith("$") && goFree.has(n))
        .concat([...c.source.matchAll(/\bdeclare (?:const|let|var) ([^;\n]*)/g)].flatMap(m => m[1].split(",").map(s => s.trim().split(/[\s:=]/)[0]))))].filter(n => /^[A-Za-z_][\w$]*$/.test(n)).sort()
      const names = [...new Set(c.source.match(/(?<![.\w$])[A-Za-z_][\w]*/g) ?? [])].filter(n => !ts.stringToToken(n) && !free.includes(n))
      let runtime = { executable: !syntax, equal: true, scenarios: 0 }
      if (!syntax) {
        for (let i = 0; i < SAMPLE_COUNT && runtime.equal; i++) {
          const goOut = execute(c.go.text, { free, names, strict: false, helpers }, i), langOut = execute(c.lang.text, { free, names, strict: true, helpers }, i)
          runtime = { ...runtime, scenarios: i + 1, equal: goOut === langOut, ...goOut === langOut ? {} : { scenario: i, go: goOut, lang: langOut } }
        }
      }
      return { rel: c.rel, equal: types.equal && runtime.equal, repaired: repaired.includes(c.rel), types, runtime }
    })
  } finally { if (process.env.KEEP !== "1") rmSync(work, { recursive: true, force: true }); else console.log(`kept ${work}`) }
}

/**
 * A pack's fixtures (test/fixtures/<pack>, accepted.json) or, with `corpus`, its corpus goldens (artifacts/plugin-arch/
 * goldens over the repository, packs/<pack>/parity-accepted.json) whose accepted reason starts with `reason` (null:
 * every accepted one), with the options to check them. Both use the composition of the pack's fixtures (parity.json).
 */
export function packFixtures(pack, reason = REASON, corpus = false) {
  const dir = join(here, "fixtures", pack), repo = resolve(here, "../../..")
  const accepted = JSON.parse(readFileSync(corpus ? join(repo, "packs", pack, "parity-accepted.json") : join(dir, "accepted.json"), "utf8"))
  const config = existsSync(join(dir, "parity.json")) ? JSON.parse(readFileSync(join(dir, "parity.json"), "utf8")) : {}
  return { composition: config.composition ? resolve(dir, config.composition) : DEFAULT_COMPOSITION,
    goldens: corpus ? join(repo, "artifacts/plugin-arch/goldens") : join(dir, "goldens"), root: corpus ? repo : join(dir, "app/src"),
    fixtures: Object.keys(accepted).filter(rel => reason === null || accepted[rel].startsWith(reason)).sort(),
    repaired: Object.keys(accepted).filter(rel => accepted[rel] === REASON_UNDECLARED) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const options = packFixtures(value("--pack") ?? "match", args.includes("--all") ? null : REASON, args.includes("--corpus"))
  if (value("--filter")) options.fixtures = options.fixtures.filter(rel => new RegExp(value("--filter")).test(rel))
  const results = await equivalence(options)
  let shown = 0
  for (const r of results) {
    console.log(`${r.equal ? "equivalent" : "DIFFERENT "} ${r.rel}: types ${r.types.equal ? "same" : "differ"} (${r.types.lang.length} diagnostics), runtime ${r.runtime.executable ? r.runtime.equal ? `same on ${r.runtime.scenarios} scenarios` : `differs on scenario ${r.runtime.scenario}` : "not executable"}`)
    if (!r.equal && shown++ < Number(value("--show") ?? 3)) {
      if (!r.types.equal) console.log(`  go:   ${JSON.stringify(r.types.go)}\n  lang: ${JSON.stringify(r.types.lang)}`)
      if (!r.runtime.equal) console.log(`  go:\n${r.runtime.go}\n  lang:\n${r.runtime.lang}`)
    }
  }
  const equal = results.filter(r => r.equal).length
  console.log(`\nequivalence: ${equal}/${results.length} equivalent`)
  if (equal < results.length) process.exitCode = 1
}
