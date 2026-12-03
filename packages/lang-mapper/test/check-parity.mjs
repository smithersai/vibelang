#!/usr/bin/env node
// Analyzer parity: runs the effect, durable, match and brand packs' check hooks over the acceptance cases
// (typescript/vibelang/cases) and compares the codes they report with the codes each case expects (its
// `// expect:` line and expected/diagnostics.txt, renamed through packs/*/codes.json), restricted to the codes the
// analyzers own. The packs' lowerings are not ported yet, so each input is lowered by replaying its Go-mapper golden
// (artifacts/plugin-arch/goldens; test/packs/replay).
//
//   node test/check-parity.mjs                    in process: the golden projection, queryType answers found: false
//   VIBELANG_TSGO_REQUIRE=1 node test/check-parity.mjs --tsgo
//                                                 patched tsgo -p over a copy of each case, lang-mapper as its content
//                                                 mapper (replay lowering + the analyzer packs), real queryType
//   options: --pack P (effect|durable|match|brand)  --filter RE  --all  --show N  --jobs N  --keep  --located  --verbose
//            --dump FILE (append every case's compiler output)  --dts-diff  --require-all
//            --sweep (also the cases that expect no owned code; prints the false positives)  --sample N (every k-th case)
// In tsgo mode a case with expected/*.d.ts also compares the declarations tsgo wrote through the packs' emit hooks.
//
// A case counts as matched when the owned codes it reports equal the owned codes it expects. Cases listed in
// test/check-parity-accepted.json carry the reason they differ (most: a type-aware answer the in-process mode lacks,
// or a rule whose input the lowering does not yet write). Exit 1 with --require-all when an unaccepted case differs.
import { spawn } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"
import { codecFor } from "vibelang-lang-lower"
import { ANALYZER_PACKS, caseRules, casesDir, caseInputs, expectations, goldenProjection, lineColumn, rename, repo, runChecks } from "./analyzers.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const flag = name => args.includes(name)
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback }

/** The codes each analyzer pack reports (legacy EK codes renamed through codes.json). */
export const OWNED = {
  effect: ["EK0102", "EK0202", "EK0401", "EK0403", "EK0502", "EK3801", "EK3833", "EK3837", "EK38108", "EK38123", "EK4901", "EK4903", "EK4904", "EK4905", "EK4906"],
  durable: ["DUR5502", "DUR5504", "DUR5505", "DUR5506", "DUR5507", "DUR5508", "DUR5509", "DUR5601", "DUR5801"],
  match: ["MT4701"],
  brand: ["BR8301", "BR8305", "BR8306"],
  syntax: ["SX4402"],
}

const only = option("--pack")
const owned = new Set(Object.entries(OWNED).filter(([p]) => !only || p === only).flatMap(([, codes]) => codes))
const filter = option("--filter") ? new RegExp(option("--filter")) : undefined
const acceptedPath = join(here, "check-parity-accepted.json")
const accepted = existsSync(acceptedPath) ? JSON.parse(readFileSync(acceptedPath, "utf8")) : {}
const mode = flag("--tsgo") ? "tsgo" : "golden"
/** --sweep: every case with an input, including the ones that expect no owned code (the false-positive sweep). */
const sweep = flag("--sweep")

/** Packs' keywords: a case that uses none of the selected packs' syntax is not run unless it expects an owned code. */
const KEYWORDS = { effect: /\beffect\b|\btry\b|Effect\.|Schema\.|Layer\./, durable: /\b(task|workflow)\b|Durable|Human/, match: /\bmatch\s*\(/, brand: /\bbrand\b/,
  syntax: /\b(process|fetch|console|setTimeout|setInterval|crypto|performance|document|window|Buffer|require|localStorage)\b|["'](node|bun):/ }

function selectCases() {
  const cases = []
  const uses = new RegExp(Object.entries(KEYWORDS).filter(([p]) => !only || p === only).map(([, re]) => re.source).join("|"))
  for (const name of readdirSync(casesDir)) {
    if (filter && !filter.test(name)) continue
    if (!existsSync(join(casesDir, name, "tsconfig.json"))) continue
    const { codes, located } = expectations(name)
    const errors = new Set([...codes].filter(c => owned.has(c)))
    const listed = located && located.filter(d => owned.has(d.code))
    const inputs = caseInputs(name)
    if (!inputs.length) continue
    const expecting = errors.size || listed?.length
    if (!expecting && !filter && !sweep && (mode === "tsgo" || !flag("--all") && !inputs.some(i => uses.test(readFileSync(i.path, "utf8"))))) continue
    cases.push({ name, errors, listed, inputs })
  }
  // --sample N: every k-th case, so a CI run covers the whole alphabet with N cases.
  const sample = Number(option("--sample", "0"))
  return sample > 0 && cases.length > sample ? cases.filter((_, i) => i % Math.ceil(cases.length / sample) === 0) : cases
}

const key = d => `${d.file}(${d.line},${d.column}): ${d.category} ${d.code}`

async function goldenRun(c) {
  const reported = []
  for (const input of c.inputs) {
    if (!/\.(vibe|vibex|ts|tsx)$/.test(input.rel)) continue
    const source = readFileSync(input.path, "utf8")
    const projectFileNames = c.inputs.map(i => i.path)
    const { diagnostics } = await runChecks({ fileName: input.path, source, golden: input.golden, projectFileNames, rules: caseRules(c.name) })
    for (const d of diagnostics) {
      if (owned.has(d.code)) reported.push({ file: input.rel, ...lineColumn(source, d.start), category: d.category ?? "error", code: d.code, message: d.messageText })
    }
  }
  return { reported: [...reported, ...loweringDiagnostics(c)], output: reported.map(d => `${key(d)}: ${d.message}`).join("\n") }
}

/** The Go mapper's own diagnostics (the lowering reports them, not the analyzers), renamed, in owned codes. */
function loweringDiagnostics(c) {
  return c.inputs.flatMap(input => (input.golden.diagnostics ?? []).map(d => {
    const source = readFileSync(input.path, "utf8")
    const offset = codecFor(source, "utf-8").fromWire(d.start)
    return { file: input.rel, ...lineColumn(source, offset), category: "error", code: rename(`EK${String(d.code).padStart(4, "0")}`) }
  })).filter(d => owned.has(d.code))
}

// ---------------------------------------------------------------- tsgo mode

const deps = {
  effect: process.env.VIBELANG_EFFECT_DIR ?? join(repo, "../../vibelang/packages/runtime/node_modules/effect"),
  runtime: process.env.VIBELANG_RUNTIME_DIR ?? join(repo, "../../vibelang/packages/runtime"),
}

function compositionText() {
  const pack = name => join(repo, "packs", name, "src")
  const hooks = (name, kinds) => kinds.filter(k => existsSync(join(pack(name), k + ".ts"))).map(k => `    ${k} via "${join(pack(name), k + ".ts")}"`).join("\n")
  return `language analyzers {\n  compose ${ANALYZER_PACKS.map(([p]) => p).join(", ")}\n}\n` +
    `language effect {\n  target typescript\n  codes "EK"\n  hooks {\n    lower via "${join(here, "packs/replay/replay.ts")}"\n${hooks("effect", ["check", "emit"])}\n  }\n}\n` +
    ANALYZER_PACKS.slice(1).map(([name, codes]) => {
      const own = hooks(name, ["check", "emit"])
      return `language ${name} {\n  target effect\n  codes "${codes}"\n${own ? `  hooks {\n${own}\n  }\n` : ""}}\n`
    }).join("") +
    `file "*.vibe" {\n  virtual main.ts = analyzers(self)\n}\nfile "*.vibex" {\n  virtual main.tsx = analyzers(self)\n}\n` +
    `file "*.ts" when directive "@vibe" {\n  virtual main.ts = analyzers(self)\n}\n`
}

function stage(c, root) {
  const work = join(root, c.name)
  cpSync(join(casesDir, c.name), work, { recursive: true, filter: src => !src.includes("/expected") })
  const config = JSON.parse(readFileSync(join(work, "tsconfig.json"), "utf8"))
  const effectModulesOff = config.vibe?.effectModules === false || config.compilerOptions?.vibelang?.effectModules === false
  for (const input of c.inputs) {
    const source = readFileSync(input.path, "utf8")
    const p = goldenProjection(source, input.golden)
    let text = p.text, segments = p.segments
    // When tsconfig sets vibe.effectModules: false, strip Effect module namespaces from the golden's prelude import line
    // (goldens were generated with default options) so tsgo resolves DOM globals like FileSystem instead of the prelude.
    if (effectModulesOff) {
      const m = /^(import\s*\{)([^}]*)(\}\s*from\s*"vibelang-ts-mapper\/prelude";[^\n]*\n)/.exec(text)
      if (m) {
        const kept = m[2].split(",").map(s => s.trim()).filter(s => s && (/^(type\s+)?\$/.test(s) || /^[a-z]/.test(s)))
        const nextLine = `${m[1]} ${kept.join(", ")} ${m[3]}`
        const delta = nextLine.length - m[0].length
        text = nextLine + text.slice(m[0].length)
        segments = segments.map(s => ({ ...s, virtualStart: s.virtualStart + delta, virtualEnd: s.virtualEnd + delta }))
      }
    }
    // The Go golden puts its prelude import at offset 0, pushing leading `/// <reference ... />` directives past a
    // statement where TypeScript ignores them. Copy leading triple-slash directives above the prelude so tsgo loads them.
    if (/^import\s/.test(text)) {
      const lead = /^(?:[ \t]*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)?\r?\n)*/.exec(source)?.[0] ?? ""
      const refs = lead.match(/^[ \t]*\/\/\/[ \t]*<reference\b[^\n]*\r?\n/gm)?.join("") ?? ""
      if (refs) {
        text = refs + text
        segments = segments.map(s => ({ ...s, virtualStart: s.virtualStart + refs.length, virtualEnd: s.virtualEnd + refs.length }))
      }
    }
    writeFileSync(join(work, input.rel + ".golden.json"), JSON.stringify({ text, segments }))
  }
  linkCaseModules(work)
  const composition = join(root, "analyzers.lang")
  const rules = caseRules(c.name)
  config.contentMappers = [
    { package: "vibelang-lang-mapper", extensions: [".vibe", ".vibex"], options: { composition, rules } },
    { package: "vibelang-lang-mapper", extensions: [".ts"], directive: "@vibe", options: { composition, rules } },
  ]
  const dts = existsSync(join(casesDir, c.name, "expected")) && readdirSync(join(casesDir, c.name, "expected")).some(f => f.endsWith(".d.ts"))
  config.compilerOptions = { ...config.compilerOptions, ...dts ? { declaration: true } : {} }
  config.compilerOptions = { ...config.compilerOptions, noEmit: !config.compilerOptions.declaration, ...config.compilerOptions.declaration ? { emitDeclarationOnly: true } : {} }
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify(config, null, 2))
  return work
}

/**
 * The case's own node_modules, as typescript/vibelang/harness.mjs links it: each stubs/<dir> with a package.json under
 * the name it declares, and the case's other dependencies from the runtime's installation. effect and the runtime
 * resolve from the shared root's node_modules.
 */
function linkCaseModules(work) {
  const modules = join(work, "node_modules"), stubs = join(work, "stubs")
  const at = name => { const to = join(modules, name); mkdirSync(dirname(to), { recursive: true }); return to }
  for (const stub of existsSync(stubs) ? readdirSync(stubs) : []) {
    const manifest = join(stubs, stub, "package.json")
    if (existsSync(manifest)) symlinkSync(join(stubs, stub), at(JSON.parse(readFileSync(manifest, "utf8")).name))
  }
  const manifest = join(work, "package.json")
  const dependencies = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).dependencies ?? {} : {}
  for (const name of Object.keys(dependencies)) {
    if (name === "effect" || name === "vibelang-runtime" || existsSync(join(modules, name))) continue
    const source = [join(deps.effect, ".."), join(deps.runtime, "node_modules")].map(base => join(base, name)).find(existsSync)
    if (source) symlinkSync(source, at(name))
  }
}

function prepareRoot() {
  const root = mkdtempSync(join(tmpdir(), "check-parity-"))
  const modules = join(root, "node_modules")
  mkdirSync(join(modules, "vibelang-ts-mapper"), { recursive: true })
  for (const f of ["package.json", "prelude.d.ts"]) cpSync(join(repo, "packages/ts-mapper", f), join(modules, "vibelang-ts-mapper", f))
  symlinkSync(deps.effect, join(modules, "effect"))
  symlinkSync(deps.runtime, join(modules, "vibelang-runtime"))
  symlinkSync(join(repo, "packages/lang-mapper"), join(modules, "vibelang-lang-mapper"))
  writeFileSync(join(root, "analyzers.lang"), compositionText())
  return root
}

function run(tsgo, cwd) {
  return new Promise(done => {
    const child = spawn(tsgo, ["-p", ".", "--pretty", "false", "--runExternalCode"], { cwd })
    let out = ""
    child.stdout.on("data", b => { out += b })
    child.stderr.on("data", b => { out += b })
    child.on("close", status => done({ status, out }))
  })
}

/** expected/<x>.d.ts beside what tsgo wrote for it (out/<x>.d.ts, or out/<x>.d.vibe.ts for a .vibe input). */
function declarations(c, work) {
  const dir = join(casesDir, c.name, "expected")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.endsWith(".d.ts")).map(f => {
    const stem = f.slice(0, -5)
    const got = [`${stem}.d.ts`, `${stem}.d.vibe.ts`, `${stem}.d.vibex.ts`].map(g => join(work, "out", g)).find(existsSync)
    return { file: f, want: readFileSync(join(dir, f), "utf8"), got: got ? readFileSync(got, "utf8") : undefined }
  })
}

async function tsgoRun(c, tsgo, root) {
  const work = stage(c, root)
  const { out } = await run(tsgo, work)
  c.dts = declarations(c, work)
  const reported = []
  // The host prints its own prefix (EK) with the number; lang-mapper starts the message with the pack's code.
  for (const m of out.matchAll(/^([^\n(]+)\((\d+),(\d+)\): (error|warning|suggestion|message) ([A-Z]+\d+): (?:([A-Z]+\d+): )?/gm)) {
    // tsgo prints the host's prefix and the bare number (EK202); diagnostic codes have at least four digits.
    const code = m[6] ?? m[5].replace(/^([A-Z]+)(\d{1,3})$/, (_, p, n) => p + n.padStart(4, "0"))
    if (owned.has(code)) reported.push({ file: m[1], line: +m[2], column: +m[3], category: m[4], code })
  }
  return { reported: [...reported, ...loweringDiagnostics(c)], output: out }
}

/** The lines of expected/messages.txt that name an owned code, with legacy codes renamed (EK4402 -> SX4402). */
function messageLines(name) {
  const file = join(casesDir, name, "expected/messages.txt")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8").split("\n").map(l => l.trim().replace(/\b[A-Z]+\d{4,5}\b/g, rename))
    .filter(l => l && [...l.matchAll(/\b[A-Z]+\d{4,5}\b/g)].some(m => owned.has(m[0])))
}

/** tsgo's output with each diagnostic's code as the pack's: `error EK401: ` and `error EK4701: MT4701: ` -> `error EK0401: `, `error MT4701: `. */
const normalized = out => out.replace(/(error|warning|suggestion|message) ([A-Z]+)(\d+): (?:([A-Z]+\d+): )?/g,
  (_, category, prefix, number, own) => `${category} ${own ?? prefix + number.padStart(4, "0")}: `)

// ---------------------------------------------------------------- main

async function main() {
  const cases = selectCases()
  let tsgo, root
  if (mode === "tsgo") {
    try { tsgo = tsgoPath() } catch (error) {
      if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error
      console.log(`check-parity: skipped (${error.message})`)
      return
    }
    root = prepareRoot()
  }
  const jobs = Number(option("--jobs", "2"))
  const results = []
  let next = 0
  const worker = async () => {
    while (next < cases.length) {
      const c = cases[next++]
      const { reported, output } = mode === "tsgo" ? await tsgoRun(c, tsgo, root) : await goldenRun(c)
      const got = new Set(reported.filter(d => d.category === "error").map(d => d.code))
      const missing = [...c.errors].filter(x => !got.has(x)), extra = [...got].filter(x => !c.errors.has(x))
      let located
      if (c.listed) {
        const want = c.listed.map(key).sort(), have = reported.map(key).sort()
        located = { want: want.filter(x => !have.includes(x)), have: have.filter(x => !want.includes(x)) }
        for (const code of new Set([...c.listed.filter(d => d.category !== "error").map(d => d.code), ...reported.filter(d => d.category !== "error").map(d => d.code)])) {
          const w = c.listed.filter(d => d.code === code && d.category !== "error").length, h = reported.filter(d => d.code === code && d.category !== "error").length
          if (w && !h) missing.push(code + "(warning)")
          if (h && !w) extra.push(code + "(warning)")
        }
      }
      // expected/messages.txt: each line naming an owned code must appear in the output (tsgo mode), codes renamed.
      if (mode === "tsgo") for (const line of messageLines(c.name)) if (!normalized(output).includes(line)) missing.push(`message "${line}"`)
      if (option("--dump")) appendFileSync(option("--dump"), `=== ${c.name}\n${output}\n`)
      results.push({ name: c.name, ok: !missing.length && !extra.length, missing, extra, located, output, expected: [...c.errors, ...c.listed?.map(d => d.code) ?? []] })
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker))
  results.sort((a, b) => a.name.localeCompare(b.name))
  const show = Number(option("--show", "50"))
  const differing = results.filter(r => !r.ok)
  if (flag("--located")) {
    for (const r of results) if (r.ok && r.located && (r.located.want.length || r.located.have.length)) console.log(`position ${r.name}: want ${r.located.want.join(", ") || "-"}; have ${r.located.have.join(", ") || "-"}`)
  }
  const unaccepted = differing.filter(r => !accepted[`${mode}:${r.name}`] && !accepted[r.name])
  for (const r of differing.slice(0, show)) {
    const why = accepted[`${mode}:${r.name}`] ?? accepted[r.name]
    console.log(`${why ? "accepted" : "DIFF"} ${r.name}: missing ${r.missing.join(" ") || "-"}; extra ${r.extra.join(" ") || "-"}${why ? ` (${why})` : ""}`)
    if (flag("--located") && r.located) console.log(`    located: want ${r.located.want.join(", ") || "-"}; have ${r.located.have.join(", ") || "-"}`)
    if (flag("--verbose") && r.output) console.log(r.output.split("\n").map(l => "    " + l).join("\n"))
  }
  const byPack = Object.keys(OWNED).filter(p => !only || p === only).map(p => {
    const codes = new Set(OWNED[p])
    const touching = results.filter(r => r.expected.some(x => codes.has(x)))
    const ok = touching.filter(r => !r.missing.some(x => codes.has(x.replace("(warning)", ""))) && !r.extra.some(x => codes.has(x.replace("(warning)", ""))))
    return `${p} ${ok.length}/${touching.length}`
  })
  const dts = cases.flatMap(c => (c.dts ?? []).map(d => ({ ...d, name: c.name })))
  const dtsOk = dts.filter(d => d.got === d.want)
  if (flag("--dts-diff")) for (const d of dts.filter(x => x.got !== x.want).slice(0, show)) console.log(`DTS ${d.name}/${d.file}:\n--- want\n${d.want}--- got\n${d.got ?? "(not written)"}`)
  if (dts.length) console.log(`declarations: ${dtsOk.length}/${dts.length} expected .d.ts files match byte for byte`)
  const withLocations = results.filter(r => r.located), locatedOk = withLocations.filter(r => !r.located.want.length && !r.located.have.length)
  const falsePositives = results.filter(r => !r.expected.length && r.extra.length)
  console.log(`check-parity (${mode}): ${results.length - differing.length}/${results.length} cases match; ${unaccepted.length} unaccepted; ` +
    `cases expecting owned codes, per pack: ${byPack.join(", ")}; positions match in ${locatedOk.length}/${withLocations.length} cases with expected/diagnostics.txt; ` +
    `${falsePositives.length} cases expecting none report one`)
  if (sweep) console.log(`sweep (${mode}): ${results.length} cases, ${results.filter(r => !r.expected.length).length} expecting no owned code; false positives: ${falsePositives.length}` +
    (falsePositives.length ? ` (${falsePositives.map(r => `${r.name}: ${r.extra.join(" ")}`).join("; ")})` : ""))
  if (root && !flag("--keep")) rmSync(root, { recursive: true, force: true })
  else if (root) console.log(`kept ${root}`)
  if (flag("--require-all") && (unaccepted.length || sweep && falsePositives.length)) process.exitCode = 1
}

await main()
