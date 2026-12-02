// The parser fuzzer (feature 12) on Experimental.Fuzz, targets `parser` and `structure`.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as Arbitrary from "effect/Arbitrary"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { lower, parse, sha256 } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"
import * as Fuzz from "vibelang-runtime/experimental/Fuzz"
import A from "./atoms.json" with { type: "json" }
import { mutateProgram, rng, sampleProgram } from "./sample.mjs"

const int = (max) => Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: max })))
const fail = (tag, message) => Effect.fail({ _tag: tag, message })
const nl = (text) => text.split("\n").length

export function fileStore(dir) {
  const at = (t) => join(dir, t.replace(/[^\w.-]+/g, "_")), io = (run) => Effect.try({ try: run, catch: (cause) => new Fuzz.FuzzError({ reason: "Corpus", message: dir, cause }) })
  return {
    load: (t) => io(() => (existsSync(at(t)) ? readdirSync(at(t)).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(join(at(t), f), "utf8"))) : [])),
    save: (t, e) => io(() => (mkdirSync(at(t), { recursive: true }), writeFileSync(join(at(t), `${e.kind.toLowerCase()}-${sha256(e.key).slice(0, 24)}.json`), `${JSON.stringify(e, null, 2)}\n`))),
  }
}

export async function fuzzTarget(arb, property, options) {
  const target = Fuzz.target(arb, property, { id: options.id, revision: "lang-quality/1", codec: options.codec })
  const r = await Effect.runPromise(Fuzz.runTarget(target, { seed: options.seed, executions: options.executions, maxFindings: options.maxFindings ?? 6 }).pipe(Effect.provideService(Fuzz.Corpus, options.store === false ? Fuzz.memoryCorpus() : fileStore(options.store))))
  const findings = [...(r.findings ?? []), ...(r.flaky ?? [])].map((f) => ({ signature: f.signature, message: f.failure.error?.message ?? String(f.failure.defect ?? f.failure._tag), input: f.input }))
  return { tag: r._tag, executions: r.stats.executions, corpus: r.stats.corpus, findings }
}

export function mutatedText(L, [seed, ops]) {
  let t = sampleProgram(L, { seed, declarations: 1 + (seed % 6) }).source
  for (const [kind, at, i] of ops) {
    const p = at % (t.length + 1), raw = A.raw[i]
    t = kind === 0 ? t.slice(0, p) + raw.repeat(1 + (at % 3)) + t.slice(p) : kind === 1 ? t.slice(0, p) + t.slice(p + 1 + (i % 6))
      : kind === 2 ? mutateProgram(L, { source: t, names: {}, skipped: [] }, { seed: at }).source : Array.from({ length: at % 40 }, (_, k) => A.raw[(at >>> k) % A.raw.length]).join("")
  }
  return t
}

export function loweringProblem(source, low) {
  const ls = source.split("\n"), d = low.diagnostics.find((x) => !(x.line >= 1 && x.line <= ls.length && x.column >= 1 && x.column <= ls[x.line - 1].length + 1))
  const s = low.segments.find(([gs, ge, ss, se], i) => !(gs >= (low.segments[i - 1]?.[1] ?? 0) && gs <= ge && ge <= low.code.length && 0 <= ss && ss <= se && se <= source.length))
  return d ? `OffsetRange: ${d.code} at ${d.line}:${d.column}` : low.program.declarations.some((x) => !(0 <= x.start && x.start <= x.end && x.end <= source.length)) ? "OffsetRange: a declaration span"
    : s ? `SegmentOrder: [${s}]` : nl(low.code) === ls.length ? "" : `LineCount: ${ls.length} source lines, ${nl(low.code)} lowered`
}

export async function fuzzParser(loaded, options) {
  const L = loaded.language, code = L.needsCode && (await import("vibelang-lang-code").catch(() => undefined)), hooks = loaded.hooks
  const loaders = Object.fromEntries(Object.keys(L.definition.loaders ?? {}).map((name) => [name, ({ text }) => {
    const ls = text.split("\n"), line = 1 + (text.length % ls.length)
    return { value: { length: text.length }, diagnostics: text.length % 3 ? [] : [{ line, column: 1 + (text.length % (ls[line - 1].length + 1)), category: "error", code: "FZ1", text: "scripted" }] }
  }]))
  const steps = [
    ["parse", (t) => (parse(L, t, { hooks }), "")],
    ["lower", (t) => loweringProblem(t, lower(L, t, { noFiles: true, hooks, ...(code && { plugins: [code.plugin] }) }))],
    ...(code ? [["lowerAsync", async (t) => loweringProblem(t, await code.lowerAsync(L, t, { noFiles: true, hooks, services: { loaders } }))]] : []),
  ]
  const property = (t) => Effect.gen(function* () {
    for (const [what, run] of steps) {
      const problem = yield* Effect.tryPromise({ try: async () => run(t), catch: (e) => ({ _tag: "Threw", message: `${what} threw ${e?.stack ?? e}` }) })
      if (problem) return yield* fail(problem.split(":")[0], `${what}: ${problem}`)
    }
    return true
  })
  const arb = Arbitrary.map(Arbitrary.all([int(1 << 16), Arbitrary.array(Arbitrary.all([int(3), int(1 << 20), int(A.raw.length - 1)]), { maxLength: 6 })]), (v) => mutatedText(L, v))
  return fuzzTarget(arb, property, { ...options, id: `${L.name}/parser`, codec: { id: "text/1", encode: (s) => s, decode: (s) => s } })
}

export function structured(L, [seed, items]) {
  const sampled = parse(L, sampleProgram(L, { seed, declarations: 6 }).source), pool = [...sampled.declarations], pieces = [], decls = []
  const kw = `${L.forms[0]?.keywords[0] ?? "form"} Fake9 {`
  let line = 1, n = 0
  const put = (text, kind = "code") => text && ((line += nl(text) - 1), pieces.at(-1)?.[1] === kind ? (pieces.at(-1)[0] += text) : pieces.push([text, kind]))
  for (const [k, salt] of items) {
    const r = rng(salt + 1), atom = (set) => Array.from({ length: 1 + Math.floor(r() * 3) }, () => set[Math.floor(r() * set.length)]).join("").replaceAll("KW", kw)
    const block = (multi) => `/* ${atom(A.comment.filter((x) => multi || !x.includes("\n")))} */`, kind = A.kinds[k], id = ++n
    const comment = (multi) => (r() < 0.5 ? `// ${atom(A.line)}` : block(multi))
    if (A.host[kind]) for (const [t, cls] of A.host[kind]) put(t.replace(/\{(\w+)\}/g, (_, x) => (x === "n" ? id : x === "block" ? block(true) : x === "comment" ? comment(false) : atom(A[x]))), cls)
    else if (pool.length) {
      const d = pool.shift(), full = sampled.source.slice(d.start, d.end), tail = kind === "trailing" || (kind === "bare" && r() < 0.5)
      const bare = (kind === "bare" || (tail && r() < 0.5)) && d.body && L.forms.find((f) => f.id === d.form).definition.body === "optional" && sampled.source.slice(d.start, d.body.start).trimEnd()
      const text = bare && !parse(L, bare).diagnostics.length ? bare : full, cut = kind === "body" && text.includes("{\n") ? text.indexOf("{\n") + 2 : -1
      const tagged = (part) => runs(part).forEach((x) => put(part.slice(x.start, x.end), x.kind))
      decls.push({ name: d.name, line })
      tagged(cut < 0 ? text : text.slice(0, cut))
      if (cut >= 0) put("  "), put(comment(false), "comment"), put("\n"), tagged(text.slice(cut))
      if (tail) put(" "), put(comment(true), "comment")
      put("\n")
    }
  }
  return { text: pieces.map((p) => p[0]).join(""), pieces, decls }
}

export const structureArbitrary = (L) => Arbitrary.map(Arbitrary.all([int(1 << 16), Arbitrary.array(Arbitrary.all([int(A.kinds.length - 1), int(1 << 20)]), { maxLength: 8 })]), (v) => structured(L, v))
export const programCodec = { id: "structure/1", encode: JSON.stringify, decode: JSON.parse }
export const sameDecls = (got, want) => got.length === want.length && got.every((d, i) => d.name === want[i].name && d.line === want[i].line)
const runsOf = (pieces) => pieces.reduce((out, [text, kind]) => (out.push({ start: out.at(-1)?.end ?? 0, end: (out.at(-1)?.end ?? 0) + text.length, kind }), out), [])

export function fuzzStructure(loaded, options) {
  const L = loaded.language
  const property = ({ text, pieces, decls }) => {
    const p = parse(L, text), at = (xs) => xs.map((d) => `${d.code ?? d.name}@${d.line}`).join(", ")
    return JSON.stringify(runs(text)) !== JSON.stringify(runsOf(pieces)) ? fail("ScannerClass", "runs() disagrees with the construction")
      : p.diagnostics.length ? fail("Diagnostics", at(p.diagnostics)) : sameDecls(p.declarations, decls) ? Effect.succeed(true) : fail("Declarations", `parse found ${at(p.declarations)}`)
  }
  return fuzzTarget(structureArbitrary(L), property, { ...options, id: `${L.name}/structure`, codec: programCodec })
}
