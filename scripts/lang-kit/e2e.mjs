// The end-to-end run of the language kit (design 15.6, work package `integration`). Five parts, every step recorded
// with its language, command, exit code, expected exit and duration:
//
//   A  the same full command list on scratch copies of both fixture languages (tweet and the eth slice), with every
//      kit extension installed: build, compile, check, run (frames), replay, test, fmt, skill, health, registry,
//      context, grammar, explainer, playground, quality, explain, and one MCP session over stdio
//   B  the `vibe` spellings through the checkout launcher (packages/compiler/bin/vibelang) with the real kit, in both
//      scratch trees, each compared with the kit's own bin run with the same argv
//   C  a scaffolded `demo` language: create-vibelang --lang, `bun run build`, the template's `test` script verbatim,
//      `vibe-lang run examples/hello.demo`; exits compared with artifacts/lang-kit/scaffold/scaffold.json
//   D  eth-lang's own compiler as a read-only reference: eth-reference.mjs in compare mode, the code-forms gate and
//      the kody port, on the final tree
//   E  the real fucorytweetlang tree, read-only, when it exists: its docs beside the fixture runtime, `health --json`
//      before and after regenerating the marked sections
//
//   node scripts/lang-kit/e2e.mjs [--only A,B,...]
//
// Writes artifacts/lang-kit/integration/{e2e.json, e2e/*, health.real.before.json, health.real.after.json} and the
// `e2e` key of report.json. Nothing is written into the repository's fixtures or into the two language repositories.
// A failing step does not stop the run; the script exits 1 after all steps when any step failed (D25: a part that
// cannot run is recorded as notRun with its reason, never as a pass).
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { ROOT, artifactDir, scrub, writeArtifact } from "./proof/lib.mjs"

const ID = "integration"
const at = (p) => join(ROOT, p)
const only = (() => {
  const i = process.argv.indexOf("--only")
  return i < 0 ? ["A", "B", "C", "D", "E"] : process.argv[i + 1].split(",")
})()
const KIT_BIN = at("packages/lang-cli/bin/vibe-lang.mjs")
const LAUNCHER = at("packages/compiler/bin/vibelang")
const CREATE = at("packages/create-vibelang/bin/create-vibelang.mjs")
const testing = await import(pathToFileURL(at("packages/lang-cli/test/support/testing.mjs")).href)
const native = (await import(pathToFileURL(createRequire(at("packages/lang-cli/package.json")).resolve("vibelang/binary")).href)).findBinary()
const sha = (t) => createHash("sha256").update(t).digest("hex")

const steps = [], notRun = [], artifacts = [], placeholders = { [tmpdir()]: "<tmp>" }
const clean = (text) => scrub(String(text), placeholders)
const transcripts = {}
const note = (key, ...lines) => (transcripts[key] ??= []).push(...lines)
const cut = (text, max = 60) => {
  const lines = text.trimEnd().split("\n")
  return lines.length > max ? `${lines.slice(0, max).join("\n")}\n... (${lines.length - max} more lines, ${Buffer.byteLength(text)} bytes, sha256 ${sha(text).slice(0, 16)})` : text.trimEnd()
}

/**
 * Runs one command and records it. `expect` is the exit code the step requires (a number, a list of accepted codes,
 * or "nonzero"); `assert`
 * returns a list of problems with the output. The step is ok when the exit and every assertion hold.
 */
function step(part, language, name, command, args, cwd, options = {}) {
  const started = Date.now()
  const r = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: options.timeout ?? 600_000, env: { ...process.env, NO_COLOR: "1", ...options.env } })
  const exit = r.status ?? 128, ms = Date.now() - started, stdout = r.stdout ?? "", stderr = r.stderr ?? (r.error ? String(r.error) : "")
  const expect = options.expect ?? 0
  const exitOk = expect === "nonzero" ? exit !== 0 : Array.isArray(expect) ? expect.includes(exit) : exit === expect
  let problems = []
  try {
    problems = exitOk && options.assert ? options.assert({ exit, stdout, stderr }) ?? [] : []
  } catch (error) {
    problems = [`assertion threw: ${error.message}`]
  }
  if (!exitOk) problems.unshift(`exit ${exit}, expected ${expect}`)
  const display = options.display ?? `${command} ${args.join(" ")}`
  const record = { part, step: name, language, command: clean(display), cwd: options.cwdLabel ?? clean(cwd), exit, expect, ms, ok: problems.length === 0, ...(problems.length ? { problems: problems.map(clean) } : {}), ...(options.facts ? { facts: options.facts({ exit, stdout, stderr }) } : {}) }
  steps.push(record)
  process.stderr.write(`e2e ${part} ${language.padEnd(8)} ${record.ok ? "ok  " : "FAIL"} ${record.command} -> ${exit} (${ms} ms)${problems.length ? `\n    ${record.problems.join("\n    ")}` : ""}\n`)
  note(options.transcript ?? `${part}.${language}`, `$ ${record.command}    # in ${record.cwd}`, `exit ${exit} (expected ${expect}, ${ms} ms)${record.ok ? "" : `  FAILED: ${record.problems.join("; ")}`}`, ...(stdout.trim() ? [clean(cut(stdout, options.lines))] : []), ...(stderr.trim() ? ["[stderr]", clean(cut(stderr, options.lines))] : []), "")
  return { exit, stdout, stderr, ok: record.ok, record }
}
/** Records a step that is not a process (an in-process check), with its own timing. */
async function check(part, language, name, display, fn) {
  const started = Date.now()
  let problems = [], facts
  try {
    const r = await fn()
    problems = r.problems ?? []
    facts = r.facts
  } catch (error) {
    problems = [`threw: ${error?.stack ?? error}`]
  }
  const record = { part, step: name, language, command: clean(display), exit: problems.length ? 1 : 0, expect: 0, ms: Date.now() - started, ok: problems.length === 0, ...(problems.length ? { problems: problems.map(clean) } : {}), ...(facts ? { facts } : {}) }
  steps.push(record)
  process.stderr.write(`e2e ${part} ${language.padEnd(8)} ${record.ok ? "ok  " : "FAIL"} ${record.command} (${record.ms} ms)${problems.length ? `\n    ${record.problems.join("\n    ")}` : ""}\n`)
  return { ok: record.ok, facts }
}
const kit = (part, language, name, args, cwd, options = {}) => step(part, language, name, process.execPath, [KIT_BIN, ...args], cwd, { display: `vibe-lang ${args.join(" ")}`, ...options })
const walk = (dir, out = []) => {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) e.isDirectory() ? walk(join(dir, e.name), out) : out.push(join(dir, e.name))
  return out
}

// ── A and B: both fixture languages ─────────────────────────────────────────────────────────────────────────────
const LANGS = {
  tweet: {
    name: "tweet-fixture", ext: ".tweet", example: "examples/shower-thought.tweet", examples: ["examples/launch-thread.tweet", "examples/shower-thought.tweet", "examples/with-main.tweet"],
    bad: "cases/bad.tweet", booms: ["cases/boom.tweet", "cases/boom-line1.tweet"], focus: ["TweetSpec", "--budget", "600"], rule: "TW2201",
    // Acceptance test 1 of the foundation (design 15.5): eight diagnostics in one pass.
    badCodes: ["LK0101 9:3", "LK0102 10:9", "TS2322 17:9", "TW2101 18:7", "LK0102 19:12", "LK0210 22:14", "TW2201 27:8", "TW2202 28:6"],
  },
  eth: {
    name: "eth-slice", ext: ".eth", example: "examples/ledger.eth", examples: ["examples/ledger.eth", "examples/units.eth"],
    bad: "cases/bad.eth", booms: ["cases/boom.eth", "cases/boom-line1.eth"], focus: ["CoinToken"], rule: "ES2101",
    badCodes: ["LK0110 3:14", "LK0110 4:15", "LK0104 9:8", "LK0105 12:8", "SOL 18:5", "ES2101 22:7", "LK0006 26:12"],
  },
}
const json = (text) => JSON.parse(text)
const trees = {}

async function partA(lang) {
  const L = LANGS[lang], s = testing.scratchProject({ from: testing.fixtures()[lang] }), root = s.root
  placeholders[root] = `<scratch ${lang}>`
  trees[lang] = s
  const cwdLabel = `<scratch ${lang}> (a copy of packages/lang-cli/test/fixtures/${lang})`
  const o = { cwdLabel }
  const extensions = await (await import(pathToFileURL(at("packages/lang-cli/src/index.mjs")).href)).loadExtensions(root)
  await check("A", lang, "extensions", "loadExtensions(<scratch>) (every kit extension installed)", async () => ({
    problems: extensions.length === 12 ? [] : [`${extensions.length} extensions loaded, not 12`], facts: { extensions: extensions.map((e) => e.id) },
  }))
  kit("A", lang, "build", ["build"], root, { ...o, assert: ({ stdout }) => (/^wrote generated\/language\.json$/m.test(stdout) ? [] : ["build wrote no generated/language.json"]), facts: ({ stdout }) => ({ written: stdout.split("\n").filter((l) => l.startsWith("wrote ")).length }) })
  kit("A", lang, "build --check", ["build", "--check"], root, { ...o, assert: ({ stdout, stderr }) => (stdout + stderr === "" ? [] : ["build --check reported stale files"]) })
  kit("A", lang, "compile --stdout", ["compile", "--stdout", L.example], root, { ...o, lines: 12, assert: ({ stdout }) => (stdout.startsWith("import * as __") ? [] : ["the lowered text does not start with the namespaced prelude"]), facts: ({ stdout }) => ({ lines: stdout.split("\n").length, sha256: sha(stdout) }) })
  // Siblings written by the steps before (build and check materialise them) are removed first, so the assertion
  // that --out-dir writes no sibling is about this step alone.
  for (const e of L.examples) for (const x of [".vibe", ".vibe.map"]) rmSync(join(root, `${e}${x}`), { force: true })
  kit("A", lang, "compile --out-dir", ["compile", "--out-dir", "out", ...L.examples], root, {
    ...o,
    assert: () => L.examples.flatMap((e) => [...(existsSync(join(root, "out", `${e}.vibe`)) && existsSync(join(root, "out", `${e}.vibe.map`)) ? [] : [`out/${e}.vibe or its map is missing`]), ...(existsSync(join(root, `${e}.vibe`)) ? [`${e}.vibe sibling was written`] : [])]),
  })
  const bad = kit("A", lang, "check --json (seeded defects)", ["check", "--json", L.bad], root, {
    ...o, expect: 1, lines: 20,
    assert: ({ stdout }) => {
      const got = json(stdout).diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)
      return JSON.stringify(got) === JSON.stringify(L.badCodes) ? [] : [`diagnostics ${JSON.stringify(got)}, expected ${JSON.stringify(L.badCodes)}`]
    },
    facts: ({ stdout }) => ({ diagnostics: json(stdout).diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`) }),
  })
  const count = bad.exit === 1 ? json(bad.stdout).diagnostics.length : -1
  kit("A", lang, "check --terse (seeded defects)", ["check", "--terse", L.bad], root, { ...o, expect: 1, assert: ({ stdout }) => (stdout.trim().split("\n").length === count ? [] : [`terse lines ${stdout.trim().split("\n").length}, json diagnostics ${count}`]) })
  kit("A", lang, "run (example)", ["run", L.example], root, { ...o, assert: ({ stdout }) => (stdout.trim() ? [] : ["the example printed nothing"]) })
  for (const boom of L.booms) {
    kit("A", lang, `run (${boom}, frame names the language file)`, ["run", boom], root, {
      ...o, expect: "nonzero",
      assert: ({ stderr }) => (new RegExp(`${boom.replace(/[.]/g, "\\.")}:\\d+:\\d+`).test(stderr) && !new RegExp(`${boom.replace(/[.]/g, "\\.")}\\.vibe:\\d+`).test(stderr) ? [] : [`no stack frame names ${boom}:<line>:<column>`]),
      facts: ({ stderr }) => ({ frame: clean(new RegExp(`[^\\s(]*${boom.replace(/[.]/g, "\\.")}:\\d+:\\d+`).exec(stderr)?.[0] ?? "") }),
    })
  }
  const recorded = kit("A", lang, "replay --record --live", ["replay", L.example, "--record", "--live"], root, { ...o, assert: () => (existsSync(join(root, "test/replay", `${L.example.split("/").pop().replace(/\.\w+$/, "")}.replay.json`)) ? [] : ["no recording was written"]) })
  kit("A", lang, "replay", ["replay", L.example], root, { ...o, assert: ({ stdout }) => (stdout === recorded.stdout && stdout.trim() ? [] : ["replayed stdout differs from the recorded run"]) })
  kit("A", lang, "test --update (writes the goldens)", ["test", "--update"], root, o)
  kit("A", lang, "test", ["test"], root, { ...o, assert: ({ stdout }) => (/test: \d+ goldens? passed, 0 failed; \d+ extension steps? passed, 0 failed\./.test(stdout) && /ok +replay:/.test(stdout) ? [] : ["test did not pass every golden and the replay step"]) })
  kit("A", lang, "fmt --check", ["fmt", "--check"], root, o)
  kit("A", lang, "skill --check", ["skill", "--check"], root, { ...o, assert: ({ stdout }) => (new RegExp(`generated/skills/${L.name}/SKILL\\.md: \\d+ blocks ok, 0 failed`).test(stdout) ? [] : ["skill --check did not pass the generated SKILL.md"]) })
  kit("A", lang, "health --write", ["health", "--write"], root, {
    ...o,
    assert: () => (json(readFileSync(join(root, "generated/health.json"), "utf8")).ok === true ? [] : ["generated/health.json is not ok"]),
    facts: () => {
      const h = json(readFileSync(join(root, "generated/health.json"), "utf8"))
      return { ok: h.ok, claims: h.claims, failures: h.failures.length, corpus: h.corpus.total, badge: h.badge.message }
    },
  })
  kit("A", lang, "registry --check", ["registry", "--check"], root, o)
  kit("A", lang, "context --focus", ["context", "--focus", ...L.focus], root, { ...o, lines: 30, assert: ({ stdout }) => (stdout.startsWith(`context ${L.focus[0]} (type) in ${L.name} `) ? [] : ["the slice does not start at the focus"]) })
  kit("A", lang, "grammar --lark --manifest", ["grammar", "--lark", "--manifest"], root, { ...o, lines: 20, facts: ({ stdout }) => { const m = json(stdout); return { keys: Object.keys(m), notEnforced: (m.notEnforced ?? []).length } } })
  kit("A", lang, "explainer --write", ["explainer", "--write"], root, { ...o, assert: () => (statSync(join(root, "generated/explainer.html")).size > 1000 ? [] : ["generated/explainer.html is missing or empty"]) })
  kit("A", lang, "playground --write", ["playground", "--write"], root, { ...o, assert: () => (statSync(join(root, "generated/playground.html")).size > 1000 ? [] : ["generated/playground.html is missing or empty"]) })
  kit("A", lang, "quality --executions 200", ["quality", "--executions", "200"], root, { ...o, assert: ({ stdout }) => (/: ok$/m.test(stdout.split("\n")[0]) ? [] : ["quality did not report ok"]) })
  kit("A", lang, `explain ${L.rule}`, ["explain", L.rule], root, { ...o, assert: ({ stdout }) => (/\nFails:\n[\s\S]*\nPasses:\n/.test(stdout) ? [] : ["no failing and passing program"]) })
  kit("A", lang, "explain TS2322", ["explain", "TS2322"], root, { ...o, assert: ({ stdout }) => (stdout.startsWith("TS2322") ? [] : ["explain TS2322 printed no entry"]) })
  kit("A", lang, "build --check (after every step)", ["build", "--check"], root, { ...o, assert: ({ stdout, stderr }) => (stdout + stderr === "" ? [] : ["a step left a generated file stale"]) })

  // One MCP session over stdio: initialize, tools/list, and one check call on the seeded-defect case.
  const { startServer } = await import(pathToFileURL(at("packages/lang-agent/test/fixtures/mcp/client.mjs")).href)
  const lines = []
  await check("A", lang, "mcp --stdio: tools/list and check", "vibe-lang mcp --stdio  (initialize, tools/list, tools/call check)", async () => {
    const server = startServer(root)
    try {
      const init = await server.initialize()
      const tools = await server.tools()
      const call = await server.call("check", { source: readFileSync(join(root, L.bad), "utf8"), file: L.bad.split("/").pop() })
      const got = call.json.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)
      const exit = await server.close()
      lines.push(...server.transcript.map((t) => clean(JSON.stringify(t))))
      const problems = []
      if (!tools.includes("check")) problems.push(`tools/list has no check tool (${tools.join(", ")})`)
      if (tools.some((t) => /fix|codemod/.test(t))) problems.push("a tool is named fix or codemod")
      // The MCP check runs without the compiler's type check on a single in-memory file: its kit and rule codes
      // must equal the CLI's, which adds the compiler's TS codes.
      const kitCodes = L.badCodes.filter((c) => !c.startsWith("TS"))
      if (JSON.stringify(got.filter((c) => !c.startsWith("TS"))) !== JSON.stringify(kitCodes)) problems.push(`check returned ${JSON.stringify(got)}, expected the CLI's kit codes ${JSON.stringify(kitCodes)}`)
      if (exit !== 0 || server.noise.length) problems.push(`the server exited ${exit} with ${server.noise.length} non-JSON stdout lines`)
      return { problems, facts: { protocolVersion: init.result.protocolVersion, tools, checkDiagnostics: got, serverExit: exit } }
    } catch (error) {
      server.child.kill()
      throw error
    }
  })
  artifacts.push(writeArtifact(ID, `e2e/mcp.${lang}.jsonl`, lines.join("\n") + "\n"))
}

function partB(lang) {
  const L = LANGS[lang], root = trees[lang].root, cwdLabel = `<scratch ${lang}> (built in part A)`
  const env = { VIBELANG_BINARY: native }
  const frames = (t) => t.split("\n").filter((l) => !/^\s+at /.test(l)).join("\n")
  const pair = (name, args, options = {}) => {
    const kitArgs = args[0] === "lang" ? args.slice(1) : args
    const direct = spawnSync(process.execPath, [KIT_BIN, ...kitArgs], { cwd: root, encoding: "utf8", maxBuffer: 1e8, env: { ...process.env, ...env } })
    return step("B", lang, name, process.execPath, [LAUNCHER, ...args], root, {
      cwdLabel, env, display: `node packages/compiler/bin/vibelang ${args.join(" ")}`, transcript: "B", ...options,
      assert: (r) => [...(r.exit === direct.status && r.stdout === direct.stdout && frames(r.stderr) === frames(direct.stderr) ? [] : [`differs from vibe-lang ${kitArgs.join(" ")} (exit ${direct.status})`]), ...(options.assert?.(r) ?? [])],
    })
  }
  note("B", `## ${lang} (VIBELANG_BINARY = the published native binary found by findBinary())`, "")
  pair("vibe lang check (examples)", ["lang", "check", ...L.examples])
  pair("vibe lang check (whole tree, with the seeded cases)", ["lang", "check", "--terse"], { expect: 1, lines: 30, assert: ({ stdout }) => (stdout.split("\n").some((l) => l.startsWith("examples/")) ? ["a diagnostic in examples/"] : []) })
  pair("vibe health", ["health"], { assert: ({ stdout }) => (new RegExp(`^health ${L.name}: passing`).test(stdout) ? [] : ["health is not passing"]) })
  pair("vibe context --focus", ["context", "--focus", L.focus[0]], { lines: 12, assert: ({ stdout }) => (stdout.startsWith(`context ${L.focus[0]} (type)`) ? [] : ["no slice at the focus"]) })
  pair("vibe explain LK0101", ["explain", "LK0101"], { lines: 12, assert: ({ stdout }) => (stdout.startsWith("LK0101: ") ? [] : ["no LK0101 entry"]) })
  const generated = readFileSync(join(root, "generated/skills", L.name, "SKILL.md"), "utf8")
  pair(`vibe skills get ${L.name}`, ["skills", "get", L.name], { lines: 8, assert: ({ stdout }) => (stdout === generated ? [] : [`stdout is not generated/skills/${L.name}/SKILL.md`]) })
  const own = readFileSync(at("packages/compiler/skills/vibelang/SKILL.md"), "utf8")
  step("B", lang, "vibe skills get vibelang", process.execPath, [LAUNCHER, "skills", "get", "vibelang"], root, { cwdLabel, env, display: "node packages/compiler/bin/vibelang skills get vibelang", transcript: "B", lines: 6, assert: ({ stdout }) => (stdout === own ? [] : ["stdout is not packages/compiler/skills/vibelang/SKILL.md"]) })
}

// ── C: a scaffolded language ─────────────────────────────────────────────────────────────────────────────────────
async function partC() {
  const s = testing.scratchProject(), dir = join(s.root, "demo"), label = "<scratch C>"
  placeholders[s.root] = label
  const o = { cwdLabel: `${label}/demo`, transcript: "C", env: { npm_config_user_agent: "bun/1.4.5 node/v24" } }
  try {
    const created = step("C", "demo", "create-vibelang --lang demo", process.execPath, [CREATE, join(s.root, "demo"), "--lang", "demo", "--no-install", "--no-git"], s.root, { ...o, cwdLabel: label, display: `node packages/create-vibelang/bin/create-vibelang.mjs ${label}/demo --lang demo --no-install --no-git` })
    if (created.exit !== 0) return
    symlinkSync(join(s.root, "node_modules"), join(dir, "node_modules"))
    note("C", `$ ln -s ../node_modules node_modules    # in ${label}/demo: the kit install of packages/lang-cli/node_modules (scratchProject links)`, "")
    const pkg = json(readFileSync(join(dir, "package.json"), "utf8"))
    const exits = {}
    exits.build = step("C", "demo", "bun run build", "bun", ["run", "build"], dir, { ...o, display: "bun run build" }).exit
    exits.test = step("C", "demo", "bun run test (the template's test script verbatim)", "bun", ["run", "test"], dir, { ...o, display: `bun run test    # ${pkg.scripts.test}`, assert: ({ stdout, stderr }) => (/^ok {3}replay:hello$/m.test(stdout + stderr) ? [] : ["the recorded hello example was not replayed"]) }).exit
    const recorded = readFileSync(join(dir, "test/replay/hello.stdout.txt"), "utf8")
    exits.run = step("C", "demo", "vibe-lang run examples/hello.demo", join(dir, "node_modules/.bin/vibe-lang"), ["run", "examples/hello.demo"], dir, { ...o, display: "vibe-lang run examples/hello.demo", assert: ({ stdout }) => (stdout === recorded ? [] : ["stdout differs from test/replay/hello.stdout.txt"]) }).exit
    const scaffold = json(readFileSync(at("artifacts/lang-kit/scaffold/scaffold.json"), "utf8")).cases.demo
    await check("C", "demo", "exit codes equal artifacts/lang-kit/scaffold/scaffold.json", "compare build/test/run exits with scaffold.json cases.demo.exits", async () => {
      const want = { build: scaffold.exits.build, test: scaffold.exits.test, run: scaffold.exits.run }
      return { problems: JSON.stringify(exits) === JSON.stringify(want) ? [] : [`integration ${JSON.stringify(exits)} vs scaffold ${JSON.stringify(want)}`], facts: { integration: exits, scaffold: want, testScript: pkg.scripts.test, scaffoldTestScript: scaffold.testScript } }
    })
  } finally {
    s.cleanup()
  }
}

// ── D: eth-lang's own compiler, read-only ────────────────────────────────────────────────────────────────────────
async function partD() {
  const out = join(tmpdir(), `vibe-lang-e2e-eth-${process.pid}.json`)
  // Exit 0: no drift; 1: drift (a failure); 3: eth-lang or its dist is absent or stale, recorded as notRun and never
  // as a pass (D25).
  const ref = step("D", "eth", "eth-reference.mjs (compare mode)", process.execPath, [at("scripts/lang-kit/eth-reference.mjs"), "--json", out], ROOT, { cwdLabel: "<repo>", display: "node scripts/lang-kit/eth-reference.mjs --json <tmp>", transcript: "D", expect: [0, 3] })
  const summary = existsSync(out) ? json(readFileSync(out, "utf8")) : undefined
  rmSync(out, { force: true })
  if (ref.exit === 3) {
    steps.at(-1).notRun = true
    notRun.push({ check: "eth-reference.mjs compare mode (drift of eth-lang's built lowerer)", reason: clean(ref.stderr.trim()) })
  }
  if (summary) artifacts.push(writeArtifact(ID, "e2e/eth-reference.json", { command: "node scripts/lang-kit/eth-reference.mjs --json <file>", exit: ref.exit, ...summary }))
  step("D", "eth", "code-forms gate test (node --test)", process.execPath, ["--test", at("packages/lang-code/test/code-gate.test.mjs")], at("packages/lang-code"), { cwdLabel: "packages/lang-code", display: "node --test packages/lang-code/test/code-gate.test.mjs", transcript: "D", lines: 30 })
  const { runGate } = await import(pathToFileURL(at("packages/lang-code/test/fixtures/eth-gate.mjs")).href)
  const { runKodyGate } = await import(pathToFileURL(at("packages/lang-code/test/fixtures/kody-gate.mjs")).href)
  const gate = await check("D", "eth", "code-forms gate (runGate)", "runGate() from packages/lang-code/test/fixtures/eth-gate.mjs", async () => {
    const results = await runGate()
    const lowered = results.filter((r) => r.kind === "lowered"), failing = results.filter((r) => r.kind === "failing")
    const facts = { inputs: results.length, lowered: lowered.length, loweredEqual: lowered.filter((r) => r.equal && r.ok).length, inSlice: lowered.filter((r) => r.inSlice).length, chainOnly: lowered.filter((r) => !r.inSlice).length, failing: failing.length, failingMatched: failing.filter((r) => r.ok).length }
    return { facts, problems: [...lowered.filter((r) => !r.ok).map((r) => `${r.input} differs from eth-lang's lowerer`), ...failing.filter((r) => !r.ok).map((r) => `${r.input}: a diagnostic of eth-lang's lowerer has no kit counterpart`)] }
  })
  const kody = await check("D", "kody", "kody port of the gate (runKodyGate)", "runKodyGate() from packages/lang-code/test/fixtures/kody-gate.mjs", async () => {
    const r = await runKodyGate()
    return { facts: { total: r.total, valueEqual: r.valueEqual, textEqual: r.textEqual, linesPreserved: r.linesPreserved, diagnostics: r.diagnostics.length }, problems: r.valueEqual === r.total && r.linesPreserved && r.diagnostics.length === 0 ? [] : [`${r.valueEqual} of ${r.total} declarations equal by value; lines preserved ${r.linesPreserved}; ${r.diagnostics.length} diagnostics`] }
  })
  // Tools reconcile-1 marked unsupported on code-bearing forms are reported as such, not as failures.
  const compat = json(readFileSync(at("artifacts/lang-kit/reconcile-1/code-forms-compat.json"), "utf8"))
  const unsupported = Object.entries(compat.tools).filter(([, v]) => /unsupported/.test(v.eth?.status ?? "")).map(([tool, v]) => ({ tool, status: v.eth.status }))
  await check("D", "eth", "code-bearing forms: tools reconcile-1 marked unsupported", "read artifacts/lang-kit/reconcile-1/code-forms-compat.json", async () => ({ problems: [], facts: { tools: Object.keys(compat.tools).length, unsupported, statuses: Object.fromEntries(Object.entries(compat.tools).map(([t, v]) => [t, v.eth?.status])) } }))
  artifacts.push(writeArtifact(ID, "e2e/gate.json", { gate: gate.facts, kody: kody.facts, unsupported }))
}

// ── E: the real fucorytweetlang tree, read-only ──────────────────────────────────────────────────────────────────
async function partE() {
  const repo = resolve(process.env.LANG_KIT_TWEET_REPO ?? at("../../roninjin10/fucorytweetlang"))
  if (!existsSync(join(repo, "README.md")) || !existsSync(join(repo, "examples"))) {
    notRun.push({ check: "part E: health on the real fucorytweetlang docs", reason: "LANG_KIT_TWEET_REPO / ../../roninjin10/fucorytweetlang is absent" })
    return
  }
  placeholders[repo] = "<fucorytweetlang>"
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()
  const statusBefore = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).stdout
  const s = testing.scratchProject({ from: testing.tweetFixture() }), root = s.root
  placeholders[root] = "<scratch real-tweet>"
  const o = { cwdLabel: "<scratch real-tweet>", transcript: "E", lines: 80 }
  try {
    // The scratch tree: the fixture runtime (src/, tsconfig, package.json, corpus/, cases/) with the 5.3 definition
    // (name and bin fucorytweetlang, the real cli.commands, which the fixture declares) and the real repository's
    // examples/, README.md, SKILL.md and docs/ copied over the fixture's.
    for (const p of ["examples", "README.md", "SKILL.md", "docs"]) rmSync(join(root, p), { recursive: true, force: true })
    const copied = []
    for (const p of ["examples", "README.md", "SKILL.md", "docs"]) if (existsSync(join(repo, p))) cpSync(join(repo, p), join(root, p), { recursive: true }), copied.push(p)
    const definition = readFileSync(join(root, "language.ts"), "utf8")
    const real = definition.replace('name: "tweet-fixture"', 'name: "fucorytweetlang"').replace('bin: "tweet-fixture"', 'bin: "fucorytweetlang"')
    if (real === definition || (real.match(/fucorytweetlang"/g) ?? []).length !== 2) throw new Error("the fixture definition no longer has the name and bin this step renames")
    writeFileSync(join(root, "language.ts"), real)
    const docs = ["README.md", "SKILL.md", ...walk(join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => relative(root, f))]
    note("E", `# fucorytweetlang at ${head} (read-only; git status --porcelain before: ${statusBefore.trim() ? "dirty" : "clean"})`, `# copied into <scratch real-tweet>: ${copied.join(", ")}; language.ts = the fixture definition with name and cli.bin "fucorytweetlang"`, `# documents health reads: ${docs.join(", ")}`, "")
    kit("E", "tweet-real", "build (the language beside the real docs)", ["build"], root, o)
    const health = (when) => {
      // Whatever the real docs yield is recorded as found: exit 0 (passing) and 1 (failures found) are both valid.
      const r = kit("E", "tweet-real", `health --json (${when})`, ["health", "--json"], root, { ...o, expect: [0, 1], lines: 10 })
      return r.exit <= 1 ? json(r.stdout) : undefined
    }
    const before = health("before regenerating the marked sections")
    // Regenerate every marked region `<!-- vibe-lang:begin <id> -->` ... `<!-- vibe-lang:end -->` of the documents
    // with renderSection (the text health compares it with), then rebuild.
    const cli = await import(pathToFileURL(at("packages/lang-cli/src/index.mjs")).href)
    const skill = await import(pathToFileURL(at("packages/lang-skill/src/index.mjs")).href)
    const regions = []
    await check("E", "tweet-real", "regenerate the marked sections", "renderSection over each <!-- vibe-lang:begin <id> --> region of README.md, SKILL.md and docs/**/*.md", async () => {
      const loaded = await cli.loadLanguage({ cwd: root }), context = await cli.kitContext(loaded, {})
      const ctx = { ...context, examples: await skill.harvestExamples(loaded), literals: loaded.language.definition.rewrite ? await skill.literalExamples(loaded) : [] }
      for (const doc of docs) {
        const text = readFileSync(join(root, doc), "utf8")
        const next = text.replace(/(<!--\s*vibe-lang:begin\s+(\S+)\s*-->\n)[\s\S]*?(<!--\s*vibe-lang:end\s*-->)/g, (_, open, id, close) => (regions.push({ file: doc, id }), `${open}${skill.renderSection(loaded, id, ctx)}\n${close}`))
        if (next !== text) writeFileSync(join(root, doc), next)
      }
      return { problems: [], facts: { regions: regions.length, byFile: regions } }
    })
    kit("E", "tweet-real", "build (after regenerating)", ["build"], root, o)
    const after = health("after regenerating the marked sections")
    const statusAfter = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).stdout
    await check("E", "tweet-real", "the real repository was not written", "git -C <fucorytweetlang> status --porcelain (before and after)", async () => ({ problems: statusAfter === statusBefore ? [] : ["git status of the real repository changed during the run"], facts: { head, clean: !statusAfter.trim() } }))
    const byCode = (r) => Object.entries((r?.failures ?? []).reduce((m, d) => ((m[d.code] = (m[d.code] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1])
    const shape = (when, r) => ({
      producedBy: "node scripts/lang-kit/e2e.mjs (part E)", when, repository: "fucorytweetlang (LANG_KIT_TWEET_REPO or ../../roninjin10/fucorytweetlang), read-only", commit: head,
      tree: { copied, definition: "packages/lang-cli/test/fixtures/tweet/language.ts with name and cli.bin set to fucorytweetlang (design 5.3; its cli.commands are the real bin's)", runtime: "the tweet fixture's src/, tsconfig.json, package.json, cases/ and corpus/", documents: docs },
      regionsRegenerated: when.startsWith("after") ? regions : undefined,
      summary: r && { ok: r.ok, claims: r.claims, failures: r.failures.length, byCode: Object.fromEntries(byCode(r)), corpus: r.corpus && { total: r.corpus.total, ok: r.corpus.ok, gaps: r.corpus.gaps, failing: r.corpus.failing } },
      note: "Recorded as found. The proof that health detects drift is the seeded fixture of the health package (artifacts/lang-kit/health/health.before.json), not this run.",
      report: r && JSON.parse(clean(JSON.stringify(r))),
    })
    artifacts.push(writeArtifact(ID, "health.real.before.json", shape("before regenerating the marked sections", before)))
    artifacts.push(writeArtifact(ID, "health.real.after.json", shape("after regenerating the marked sections and rebuilding", after)))
  } finally {
    s.cleanup()
  }
}

// ── Run ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const started = Date.now()
mkdirSync(join(artifactDir(ID), "e2e"), { recursive: true })
try {
  for (const lang of ["tweet", "eth"]) {
    if (only.includes("A") || only.includes("B")) await partA(lang)
    if (only.includes("B")) partB(lang)
  }
} finally {
  for (const s of Object.values(trees)) s.cleanup()
}
if (only.includes("C")) await partC()
if (only.includes("D")) await partD()
if (only.includes("E")) await partE()

for (const [key, lines] of Object.entries(transcripts)) artifacts.push(writeArtifact(ID, `e2e/transcript.${key}.txt`, `# ${key}: produced by node scripts/lang-kit/e2e.mjs; <scratch X> are temporary copies, deleted after the run.\n\n${lines.join("\n")}\n`))
const summary = {}
for (const s of steps) {
  const k = `${s.part}/${s.language}`
  summary[k] ??= { steps: 0, ok: 0, failed: 0 }
  summary[k].steps++, s.ok ? summary[k].ok++ : summary[k].failed++
}
const e2e = {
  producedBy: "node scripts/lang-kit/e2e.mjs", parts: only, ms: Date.now() - started,
  compiler: clean(spawnSync(native, ["--version"], { encoding: "utf8" }).stdout.trim()),
  runtime: readFileSync(at("packages/lang-cli/node_modules/vibelang-runtime/dist/experimental/Test.js"), "utf8").includes("recordService") ? "the checkout vibelang-runtime build with Test.recordService (install.sh --runtime)" : "a vibelang-runtime without Test.recordService",
  node: process.version, bun: spawnSync("bun", ["--version"], { encoding: "utf8" }).stdout.trim(),
  totals: { steps: steps.length, ok: steps.filter((s) => s.ok).length, failed: steps.filter((s) => !s.ok).length }, summary,
  steps, notRun, artifacts,
}
writeArtifact(ID, "e2e.json", e2e)
const reportPath = join(artifactDir(ID), "report.json")
const report = existsSync(reportPath) ? json(readFileSync(reportPath, "utf8")) : {}
writeArtifact(ID, "report.json", { ...report, e2e })
process.stderr.write(`e2e: ${e2e.totals.ok} of ${e2e.totals.steps} steps ok, ${e2e.totals.failed} failed, ${notRun.length} not run (${Math.round(e2e.ms / 1000)} s)\n`)
process.exitCode = e2e.totals.failed ? 1 : 0
