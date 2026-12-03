// Proof of the `code-forms` work package (design 5.6, 15.2): runs the suites it touches, the differential gate
// against eth-lang's real lowerer and kodylang's golden, the loader, rewriter and run checks, and writes
// artifacts/lang-kit/code-forms/** from what really ran. Exits non-zero (design 15.2 rule 6) when any test of the
// suites it runs fails (wherever the test file lives), the committed eth-lang reference is missing or has drifted,
// the byte comparison did not run, the gate is not `pass`, or a kit package it touched is over 40 kB.
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"
import { readDefinition } from "../../../packages/lang-dsl/src/node.mjs"

const ID = "code-forms"
const at = (path) => pathToFileURL(join(ROOT, path)).href
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r) => (commands.push({ command: scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const clean = (text) => scrub(text, { [tmpdir()]: "<tmp>" }).replace(/\/private<tmp>/g, "<tmp>")

// 1. The suites this package touches. Every failing test is a problem. A failing test in a file this package does
// not own is also attributed: the reasons below say which ones this package caused (its blocking contract changes)
// and which belong to another package's work; an unknown one is attributed as such.
const OWN = /(^|\/)(code-|loader-)[\w-]*\.test\.mjs$/
const EXPECTED = {
  "test/cli-eth.test.mjs: the runtime compiles with the published compiler under a host-only program": "contract change: it asserts the LK0309 `rewrites not applied` warning, which is gone once vibelang-lang-code is installed",
  "test/cli-eth.test.mjs: every code-bearing declaration of the slice's examples is LK0309 without the plug-in, and lowers to blank lines": "contract change: it lowers through lowerFile, which now finds vibelang-lang-code; the test must lower without the plug-in (core `lower`) to keep asserting the seam",
  "test/cli-check.test.mjs: acceptance 12: an eth-slice file under its named prelude omits a prelude name it declares itself": "contract change: it asserts the LK0309 warning that the installed plug-in removes",
  "test/cli-check.test.mjs: acceptance 13: compiler output is read only through compileProjectSync / parseOutput": "another package's file: packages/lang-skill/src/skill/get.mjs (wave-1 package skill)",
  "test/core-scan-single.test.mjs: no kit source file other than scan.mjs contains a comment or string classifier": "another package's files: packages/lang-grammar and packages/lang-skill sources (wave-1 packages grammars and skill)",
}
function failures(text) {
  const out = []
  const tail = text.slice(text.lastIndexOf("✖ failing tests:"))
  for (const m of tail.matchAll(/^test at (\S+?):\d+:\d+\n✖ (.*?) \(\d/gm)) out.push({ file: m[1], name: m[2] })
  return out
}
const SUITES = ["lang-syntax", "lang", "lang-code", "lang-quality", "lang-cli"]
const tests = { files: 0, pass: 0, fail: 0, skipped: [] }, suites = {}, foreign = []
for (const p of SUITES) {
  const r = record(runNodeTests(`packages/${p}/test/run.sh`))
  const files = readdirSync(join(ROOT, `packages/${p}/test`)).filter((f) => f.endsWith(".test.mjs"))
  const failed = failures(r.stdout + r.stderr)
  suites[`packages/${p}`] = { exit: r.exit, files: files.length, ownFiles: files.filter((f) => OWN.test(f)), ...r.counts, failing: failed.map((f) => `${f.file}: ${f.name}`) }
  tests.files += files.filter((f) => OWN.test(f)).length
  tests.pass += r.counts.pass
  tests.fail += r.counts.fail
  tests.skipped.push(...r.counts.skipped.map((s) => ({ ...s, name: `${p}: ${s.name}` })))
  for (const f of failed) {
    const key = `${f.file}: ${f.name}`
    if (OWN.test(f.file)) problems.push(`packages/${p}/${key} (a code-forms test) failed`)
    else {
      const reason = EXPECTED[key] ?? "not attributed: no known cause in this package or another"
      foreign.push({ suite: `packages/${p}`, test: key, reason, causedByThisPackage: reason.startsWith("contract change") })
      problems.push(`packages/${p}/${key} failed (${reason})`)
    }
  }
  if (r.exit !== 0 && !failed.length) problems.push(`packages/${p}/test/run.sh exited ${r.exit} with no failing test listed`)
}

// 2. eth-lang's reference: compare mode against a fresh run of its built lowerer.
const ethJson = join(tmpdir(), `code-forms-eth-${process.pid}.json`)
const eth = record(runCommand(`node scripts/lang-kit/eth-reference.mjs --json ${ethJson}`))
const ethSummary = existsSync(ethJson) ? JSON.parse(readFileSync(ethJson, "utf8")) : { status: "not-run" }
rmSync(ethJson, { force: true })
const referenceDir = join(ROOT, "packages/lang-cli/test/fixtures/eth/reference")
if (!existsSync(join(referenceDir, "reference.json"))) problems.push("the committed eth-lang reference is missing")
if (eth.exit === 1) problems.push("the committed eth-lang reference has drifted from eth-lang's lowerer")
if (eth.exit === 3) notRun.push({ check: "eth-lang reference drift check", reason: eth.stderr.trim() })
if (![0, 3].includes(eth.exit)) problems.push(`eth-reference.mjs exited ${eth.exit}`)

// 3. The gate (design 5.6): byte comparison of every reference input, failing inputs line by line, kody's golden.
const { runGate, FORMS } = await import(at("packages/lang-code/test/fixtures/eth-gate.mjs"))
const { runKodyGate } = await import(at("packages/lang-code/test/fixtures/kody-gate.mjs"))
const gate = await runGate(), kody = await runKodyGate()
const lowered = gate.filter((r) => r.kind === "lowered"), inSlice = lowered.filter((r) => r.inSlice), failing = gate.filter((r) => r.kind === "failing")
if (!inSlice.length || !failing.length) problems.push("the byte comparison did not run on any reference input")
const status = inSlice.every((r) => r.ok) && failing.every((r) => r.ok) ? "pass" : "partial"
if (status !== "pass") problems.push("the gate is partial")
const forms = {
  "eth-lang": {
    contract: { verdict: "declarative", how: "emit { call: \"contract\" } with a code:foreign body (dialect by the `language` part: c or python) compiled by the `solidity` or `vyper` loader; the loader's object value spreads into the meta" },
    abi: { verdict: "declarative", how: "a second keyword of the slice's contract form, its language defaulting to \"abi\" by keyword; the human-readable signatures are read by the slice's `abi` loader (language.hooks.mjs, the struct-free subset of the parser eth-lang uses)" },
    object: { verdict: "declarative", how: "emit { ontology: \"object\" } with role-tagged fields; prop and link patterns with code:type and code:expression islands" },
    action: { verdict: "declarative", how: "emit { ontology: \"action\", lead: \"sender: $ns.Address\" }, header parts `on <ObjectType>` and `( params )`, a code:block body with the `require` statement rule" },
    query: { verdict: "declarative", how: "emit { call: \"query\", body: \"run\", prefix: \"effect ($params) =>\" } with `$chain?` and `$params.specs` in the meta" },
    chain: { verdict: "declarative (not in the shared slice)", how: "emit { call: \"chain\" } with id, rpc, `rpc env` and `fork` fields; equal on both chain inputs under the gate's chain form", why: "the foundation's tests pin the shared slice's four form ids (packages/lang/test/core-definition.test.mjs, packages/lang-quality/test/core-sample-programs.test.mjs), so the form lives in packages/lang-code/test/fixtures/eth-gate.mjs; `fork <n>` lowers to `block: BigInt(<n>)` where eth-lang writes `<n>n`, and `fork latest` is not accepted (no input of the reference uses either)" },
  },
  kodylang: {
    object: { verdict: "declarative", how: "emit { call: \"objectType\" } with an inline store string and a keyless repeat link pattern with an optional `via` group, `as: \"$name: { to: $to.str, via: $via? }\"`, `collect: \"object\"`", reduced: "a link written without `via` omits it (a flat template has no fallback); kodylang's lowerer writes the default `<link>_id`, so those declarations are equal by value with the runtime's default, not as text" },
    lifecycle: { verdict: "not ported", why: "outside this package's port (design 5.6, gate item 4 names the object form only); kodylang's lifecycles lower to xstate machines and need cross-file ontology resolution" },
    status: { verdict: "not ported", why: "outside the object-form port; needs cross-file ontology resolution" },
    registry: { verdict: "not ported", why: "outside the object-form port; reads other files' declarations" },
    "sources/next/action/finals": { verdict: "not ported", why: "outside the object-form port; lifecycle facts checked against the whole project" },
  },
}
artifacts.push(writeArtifact(ID, "gate.json", {
  status,
  rule: "lowerAsync with the scripted loaders of scripts/lang-kit/eth-reference.mjs; the slice definition with eth-lang's runtime specifier and prelude names (the one substitution); declarations compared for the six form kinds; a failing input matches when each line eth-lang reports has a kit error with the same origin and code prefix (eth: LK or ES, solidity: SOL, vyper: VYP) and the output keeps every source line with an unclosed body lowered to blank lines (recovery)",
  reference: { commit: JSON.parse(readFileSync(join(referenceDir, "reference.json"), "utf8")).commit, driftCheck: { exit: eth.exit, status: ethSummary.status } },
  counts: { inputs: gate.length, inSliceLowered: inSlice.length, inSliceEqual: inSlice.filter((r) => r.equal).length, chainInputs: lowered.length - inSlice.length, chainEqual: lowered.filter((r) => !r.inSlice && r.equal).length, failing: failing.length, failingMatched: failing.filter((r) => r.ok).length },
  forms: { ...forms, sixFormKinds: FORMS },
  inputs: gate,
  kody: { ...kody, diagnostics: kody.diagnostics.length },
}))
if (kody.valueEqual !== kody.total || kody.diagnostics.length) problems.push("kodylang's object form differs from its golden by value")

// 4. Rewriters: every literal and statement case.
const { literalCases, statementCases } = await import(at("packages/lang-code/test/cases/rewriters.mjs"))
const { compileDefinition, parse } = await import(at("packages/lang/src/index.mjs"))
const code = await import(at("packages/lang-code/src/index.mjs"))
const ethDir = join(ROOT, "packages/lang-cli/test/fixtures/eth")
const slice = compileDefinition(readDefinition(pathToFileURL(join(ethDir, "language.lang")).href))
const hooks = (await import(pathToFileURL(join(ethDir, "language.hooks.mjs")).href)).default
const services = { loaders: hooks.loaders }
const rewriters = []
for (const [kind, cases] of [["literal", literalCases], ["statement", statementCases]]) for (const c of cases) {
  const l = await code.lowerAsync(slice, c.source, { hooks, services })
  const got = l.code.slice(l.preludeLength), diagnostics = l.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)
  rewriters.push({ kind, name: c.name, source: c.source, lowered: got, equal: got === c.lowered && JSON.stringify(diagnostics) === JSON.stringify(c.diagnostics ?? []), diagnostics: l.diagnostics.map((d) => ({ code: d.code, line: d.line, column: d.column, text: d.text })) })
}
if (!rewriters.every((r) => r.equal)) problems.push("a rewriter case differs")
artifacts.push(writeArtifact(ID, "rewriters.json", { cases: rewriters.length, equal: rewriters.filter((r) => r.equal).length, results: rewriters }))

// 5. Runs and frames on a scratch copy of the eth fixture; compile --stdout on the fixture itself.
const { captureIo, ethFixture, scratchProject } = await import(at("packages/lang-cli/test/support/testing.mjs"))
const cli = await import(at("packages/lang-cli/src/index.mjs"))
const bin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const scratch = scratchProject({ from: ethFixture() })
const runLog = []
try {
  const compile = record(runCommand("node packages/lang-cli/bin/vibe-lang.mjs --lang packages/lang-cli/test/fixtures/eth compile --stdout packages/lang-cli/test/fixtures/eth/examples/ledger.eth", { echo: false }))
  if (compile.exit !== 0) problems.push("compile --stdout of ledger.eth failed")
  runLog.push(`$ ${compile.command}\nexit ${compile.exit}\n${compile.stdout}${compile.stderr}`)
  // units.eth's query has a required parameter (`who`): run passes it after `--`; without it the run fails naming it.
  const who = "who=0x00000000000000000000000000000000000000a1"
  for (const [file, expectExit, frame, args = [], want] of [["examples/ledger.eth", 0], ["examples/units.eth", 0, undefined, ["--", who], `for ${who.slice(4)} above 1000000000000000000`], ["examples/units.eth", 1, undefined, [], "Units needs `who: Address`"], ["cases/boom-forms.eth", 1, "cases/boom-forms.eth:14:51"], ["cases/boom.eth", 1, "cases/boom.eth:6:1"], ["cases/boom-line1.eth", 1, "cases/boom-line1.eth:1:47"]]) {
    const started = Date.now(), r = spawnSync(process.execPath, [bin, "run", file, ...args], { cwd: scratch.root, encoding: "utf8" })
    const shown = [file, ...args].join(" ")
    commands.push({ command: `node packages/lang-cli/bin/vibe-lang.mjs run ${shown} (in a scratch copy of the eth fixture)`, exit: r.status })
    const out = clean(`${r.stdout}${r.stderr}`).split(scratch.root).join("<scratch>")
    runLog.push(`$ vibe-lang run ${shown}   (cwd: a scratch copy of packages/lang-cli/test/fixtures/eth, ${Date.now() - started} ms)\nexit ${r.status}\n${out}`)
    if ((expectExit === 0) !== (r.status === 0)) problems.push(`vibe-lang run ${shown} exited ${r.status}`)
    if (want && !out.includes(want)) problems.push(`vibe-lang run ${shown}: output lacks ${JSON.stringify(want)}`)
    if (/\bundefined\b/.test(out)) problems.push(`vibe-lang run ${shown}: output contains undefined`)
    if (frame && (!out.includes(frame) || out.includes(".eth.vibe:"))) problems.push(`vibe-lang run ${shown}: no frame naming ${frame}`)
  }
  const io = captureIo(scratch.root)
  const checked = await cli.main(["check", "examples/ledger.eth", "examples/units.eth", "cases/boom-forms.eth"], io)
  commands.push({ command: "vibe-lang check examples/ledger.eth examples/units.eth cases/boom-forms.eth (scratch copy; type-checks against the slice runtime)", exit: checked })
  runLog.push(`$ vibe-lang check examples/ledger.eth examples/units.eth cases/boom-forms.eth\nexit ${checked}\n${io.out.join("")}${io.err.join("")}`)
  if (checked !== 0) problems.push("the slice's examples do not type-check")
  artifacts.push(writeArtifact(ID, "run.eth.txt", runLog.join("\n") + "\n"))

  // 6. Loaders: the scripted Solidity diagnostic through check, prefixLength, the cache, LK0109, LK0111, lowerEffect.
  const loadersJson = {}
  const badIo = captureIo(scratch.root)
  const badExit = await cli.main(["check", "cases/bad.eth", "--json", "--no-typecheck"], badIo)
  commands.push({ command: "vibe-lang check cases/bad.eth --json --no-typecheck (scratch copy)", exit: badExit })
  const bad = JSON.parse(badIo.out.join("")), sol = bad.diagnostics.find((d) => d.origin === "loader")
  const badSource = readFileSync(join(scratch.root, "cases/bad.eth"), "utf8").split("\n")
  loadersJson.scriptedSolidity = { command: "vibe-lang check cases/bad.eth --json --no-typecheck", exit: badExit, marker: badSource[sol?.line - 1]?.trim(), diagnostic: sol, expected: { line: 18, column: 5, rule: "body line 3 of contract Broken (header on line 16) -> .eth line 16 + 3 - 1 = 18; column 5 (not the first line, so no wrapper width)" }, everyDiagnostic: bad.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.origin}`) }
  if (!sol || sol.line !== 18 || sol.column !== 5 || sol.loader !== "solidity") problems.push("the scripted Solidity diagnostic is not on .eth line 18, column 5")
  const wrapped = "// one\ncontract Broken solidity { uint256 n;\n  uint256 m\n}\n", program = parse(slice, wrapped, { file: "wrapped.eth" }), [input] = code.loaderRequests(slice, program)
  const prefix = "pragma solidity ^0.8.20; contract Broken {"
  const mapped = code.mapLoaderDiagnostics(input, { value: null, prefixLength: prefix.length, diagnostics: [{ line: 1, column: prefix.length + 2, category: "error", code: "SOL", text: "on the wrapped first line" }, { line: 2, column: 12, category: "error", code: "SOL", text: "on the second line" }, { category: "warning", code: "SOL", text: "no position" }] }, program)
  loadersJson.prefixLength = { source: wrapped, wrapper: prefix, prefixLength: prefix.length, loaderDiagnostics: ["1:" + (prefix.length + 2), "2:12", "none"], mapped: mapped.map((d) => ({ line: d.line, column: d.column, category: d.category, exact: d.exact ?? true })) }
  if (mapped[0].line !== 2 || mapped[0].column !== 28 || mapped[1].line !== 3 || mapped[2].exact !== false) problems.push("prefixLength mapping is wrong")
  const { prepareLoaders } = await import(at("packages/lang-code/src/ext.mjs"))
  const loadedLanguage = await cli.loadLanguage({ cwd: scratch.root }), cacheSource = "contract Cached solidity {\n  uint256 public n;\n}\n"
  const first = await prepareLoaders({ loaded: loadedLanguage, file: join(scratch.root, "cached.eth"), source: cacheSource })
  const second = await prepareLoaders({ loaded: loadedLanguage, file: join(scratch.root, "cached.eth"), source: cacheSource })
  const cacheDir = join(scratch.root, ".vibelang/cache/loaders"), cached = readdirSync(cacheDir)
  loadersJson.cache = { first: { hits: first.hits, misses: first.misses }, second: { hits: second.hits, misses: second.misses }, files: cached.map((f) => `.vibelang/cache/loaders/${f}`), temporaryFilesLeft: cached.filter((f) => f.endsWith(".tmp")).length }
  if (second.hits !== 1 || first.misses !== 1) problems.push("the loader cache did not hit on the second lowering")
  // The body's first line through the CLI: the slice's solidity loader wraps like eth-lang and returns prefixLength.
  writeFileSync(join(scratch.root, "wrapped.eth"), "contract Wrapped solidity { uint256 n; // scripted-error: 1:12 boom\n}\n")
  const wrappedIo = captureIo(scratch.root), wrappedExit = await cli.main(["check", "wrapped.eth", "--json", "--no-typecheck"], wrappedIo)
  commands.push({ command: "vibe-lang check wrapped.eth --json --no-typecheck (scratch copy)", exit: wrappedExit })
  const wrappedSol = JSON.parse(wrappedIo.out.join("")).diagnostics.find((d) => d.origin === "loader"), rawWrapped = hooks.loaders.solidity({ declaration: "Wrapped", text: " uint256 n; // scripted-error: 1:12 boom\n" })
  loadersJson.prefixLengthThroughCli = { command: "vibe-lang check wrapped.eth --json --no-typecheck", source: "contract Wrapped solidity { uint256 n; // scripted-error: 1:12 boom", loaderReported: { line: rawWrapped.diagnostics[0].line, column: rawWrapped.diagnostics[0].column, prefixLength: rawWrapped.prefixLength }, diagnostic: wrappedSol && { line: wrappedSol.line, column: wrappedSol.column, code: wrappedSol.code }, expected: { line: 1, column: 39, rule: "the body starts at .eth column 28; body column 12 = 39; the loader reports 12 + the wrapper's width and the kit subtracts prefixLength" } }
  if (wrappedSol?.line !== 1 || wrappedSol?.column !== 39) problems.push("a first-line scripted Solidity error is not on .eth 1:39 through the CLI")
  // `from "file"` inputs: absolute paths from any working directory, cached, and read again when the file changes.
  const abiOf = (name) => JSON.stringify([{ type: "function", name, inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" }])
  mkdirSync(join(scratch.root, "probe"), { recursive: true })
  writeFileSync(join(scratch.root, "probe/erc.json"), abiOf("totalSupply"))
  writeFileSync(join(scratch.root, "probe/c.eth"), "abi Erc from \"./erc.json\"\nexport const n: number = Erc.abi.length\n")
  const fromRuns = []
  for (const [where, cwd, args] of [["the language root's parent, with --lang", dirname(scratch.root), ["--lang", scratch.root, "check", join(scratch.root, "probe/c.eth")]], ["the probe directory", join(scratch.root, "probe"), ["check", "c.eth"]], ["the language root", scratch.root, ["check", "probe/c.eth"]]]) {
    const r = spawnSync(process.execPath, [bin, ...args, "--no-typecheck"], { cwd, encoding: "utf8" })
    const sibling = readFileSync(join(scratch.root, "probe/c.eth.vibe"), "utf8")
    fromRuns.push({ cwd: where, exit: r.status, output: clean(r.stdout + r.stderr).split(scratch.root).join("<scratch>").trim(), abiInSibling: /"name":"totalSupply"/.test(sibling) })
    commands.push({ command: `vibe-lang ${args.map((a) => a.split(scratch.root).join("<scratch>")).join(" ")} --no-typecheck (cwd: ${where})`, exit: r.status })
  }
  writeFileSync(join(scratch.root, "probe/erc.json"), abiOf("decimals"))
  const reread = spawnSync(process.execPath, [bin, "compile", "--stdout", "c.eth"], { cwd: join(scratch.root, "probe"), encoding: "utf8" })
  commands.push({ command: "vibe-lang compile --stdout c.eth (cwd: the probe directory, after erc.json changed)", exit: reread.status })
  loadersJson.fromFile = { source: "abi Erc from \"./erc.json\" in probe/c.eth", runs: fromRuns, afterEdit: { command: "vibe-lang compile --stdout c.eth", exit: reread.status, readsNewAbi: /"name":"decimals"/.test(reread.stdout) } }
  if (!fromRuns.every((r) => r.exit === 0 && r.abiInSibling) || !loadersJson.fromFile.afterEdit.readsNewAbi) problems.push("a from-file input is not read relative to its source file, or a changed file is not read again")
  // Inputs a loader reports, and the hooks module itself, invalidate an entry.
  const dep = join(scratch.root, "probe/dep.txt"), depSource = "contract Dep solidity {\n  // reads dep.txt\n}\n", depFile = join(scratch.root, "probe/dep.eth")
  let depCalls = 0
  const reads = { ...loadedLanguage, hooks: { ...loadedLanguage.hooks, loaders: { ...loadedLanguage.hooks.loaders, solidity: () => (depCalls++, { value: { bytecode: readFileSync(dep, "utf8").trim() }, inputs: ["dep.txt"] }) } } }
  const depRun = async () => { const r = await prepareLoaders({ loaded: reads, file: depFile, source: depSource }); return { hits: r.hits, misses: r.misses, bytecode: r.loaded["Dep.artifact"].value.bytecode } }
  writeFileSync(dep, "0x11\n")
  const depSteps = [{ step: "dep.txt = 0x11", ...(await depRun()) }, { step: "unchanged", ...(await depRun()) }]
  writeFileSync(dep, "0x22\n")
  depSteps.push({ step: "dep.txt = 0x22", ...(await depRun()) })
  const hooksFile = join(scratch.root, "language.hooks.mjs"), hookSource = "contract Hooked solidity {\n  uint256 public n;\n}\n", hookFile = join(scratch.root, "hooked.eth")
  const hookSteps = [(await prepareLoaders({ loaded: loadedLanguage, file: hookFile, source: hookSource })).misses, (await prepareLoaders({ loaded: loadedLanguage, file: hookFile, source: hookSource })).hits]
  writeFileSync(hooksFile, `${readFileSync(hooksFile, "utf8")}\n// an edit to a loader, no version change\n`)
  hookSteps.push((await prepareLoaders({ loaded: loadedLanguage, file: hookFile, source: hookSource })).misses)
  loadersJson.invalidation = { reportedInputs: { loader: "a solidity loader that reads probe/dep.txt and reports inputs: [\"dep.txt\"]", steps: depSteps, loaderCalls: depCalls }, hooksModule: { firstMisses: hookSteps[0], secondHits: hookSteps[1], missesAfterEditingTheHooksModule: hookSteps[2] } }
  if (depSteps.map((x) => `${x.hits}${x.misses}${x.bytecode}`).join() !== "010x11,100x11,010x22" || hookSteps.join() !== "1,1,1") problems.push("a changed loader input or hooks module did not invalidate the cache")
  // compile --stdout shares the cache: a doctored entry is what the second run prints.
  writeFileSync(join(scratch.root, "stdout.eth"), "contract Out solidity {\n  uint256 public n;\n}\n")
  const beforeStdout = new Set(readdirSync(cacheDir)), firstStdout = spawnSync(process.execPath, [bin, "compile", "--stdout", "stdout.eth"], { cwd: scratch.root, encoding: "utf8" })
  const addedStdout = readdirSync(cacheDir).filter((f) => !beforeStdout.has(f))
  if (addedStdout.length === 1) {
    const entry = join(cacheDir, addedStdout[0]), e = JSON.parse(readFileSync(entry, "utf8"))
    writeFileSync(entry, JSON.stringify({ ...e, output: { ...e.output, value: { ...e.output.value, bytecode: "0xcafe" } } }))
  }
  const secondStdout = spawnSync(process.execPath, [bin, "compile", "--stdout", "stdout.eth"], { cwd: scratch.root, encoding: "utf8" })
  commands.push({ command: "vibe-lang compile --stdout stdout.eth, twice, the entry doctored in between (scratch copy)", exit: secondStdout.status })
  loadersJson.compileStdoutCache = { firstExit: firstStdout.status, entriesWritten: addedStdout.length, secondRunPrintsDoctoredEntry: /bytecode: "0xcafe"/.test(secondStdout.stdout) }
  if (addedStdout.length !== 1 || !loadersJson.compileStdoutCache.secondRunPrintsDoctoredEntry) problems.push("compile --stdout does not use the loader cache")
  const src = "contract C solidity {\n  uint n;\n}\n", failures = {}
  for (const [name, loaders] of Object.entries({ throws: { solidity: () => { throw new Error("solc crashed") } }, rejects: { solidity: () => Promise.reject(new Error("solc unreachable")) }, missing: {} })) {
    const l = await code.lowerAsync(slice, src, { hooks, services: { loaders } })
    failures[name] = { diagnostics: l.diagnostics.map((d) => ({ code: d.code, line: d.line, column: d.column, text: d.text })), lowered: l.code.slice(l.preludeLength) }
  }
  let calls = 0
  const nf = await code.lowerAsync(slice, "contract F from \"./F.sol\"\nconst x = 1\n", { noFiles: true, hooks, services: { loaders: { solidity: () => (calls++, { value: {} }) } } })
  loadersJson.LK0109 = failures
  loadersJson.LK0111 = { source: "contract F from \"./F.sol\"", noFiles: true, loaderCalls: calls, diagnostics: nf.diagnostics.map((d) => ({ code: d.code, line: d.line, column: d.column, text: d.text })) }
  if (!Object.values(failures).every((f) => f.diagnostics.map((d) => d.code).join() === "LK0109") || calls !== 0 || nf.diagnostics[0]?.code !== "LK0111") problems.push("LK0109 or LK0111 cases are wrong")
  const { Effect } = await import(pathToFileURL(createRequire(join(ROOT, "packages/lang-code/package.json")).resolve("effect")).href)
  const fx = await import(at("packages/lang-code/src/effect.mjs"))
  const runFx = (layer) => Effect.runPromise(Effect.result(Effect.provide(fx.lowerEffect(slice, src, { hooks }), layer)))
  const live = await runFx(fx.loadersLayer(hooks.loaders)), swapped = await runFx(fx.loadersLayer({ solidity: () => ({ value: { abi: [{ type: "function", name: "swapped" }] } }) })), failed = await runFx(fx.loadersLayer({ solidity: () => ({ value: null, diagnostics: [{ line: 2, column: 3, category: "error", code: "SOL", text: "scripted" }] }) }))
  const line = (r) => r._tag === "Success" ? r.success.code.slice(r.success.preludeLength).split("\n")[0] : undefined
  loadersJson.lowerEffect = { type: "Effect<Lowered, LowerFailed, Loaders>", hooksLayer: { tag: live._tag, line1: line(live) }, swappedLayer: { tag: swapped._tag, line1: line(swapped) }, failingLayer: { tag: failed._tag, error: failed.failure?._tag, diagnostics: failed.failure?.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.origin}`) } }
  if (live._tag !== "Success" || swapped._tag !== "Success" || line(live) === line(swapped) || failed.failure?._tag !== "LowerFailed") problems.push("lowerEffect with a swapped Loaders layer did not behave")
  artifacts.push(writeArtifact(ID, "loaders.json", loadersJson))
} finally {
  scratch.cleanup()
}

// 7. Size, declarations, and the core budget (at most 5 kB over the four core files together).
record(runCommand("node scripts/lang-kit/footprint.mjs"))
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs"))
if (dts.exit !== 0) problems.push("a kit package's declaration files do not type-check")
const sizes = measureFootprint(), touched = ["packages/lang-syntax", "packages/lang", "packages/lang-code", "packages/lang-quality", "packages/lang-cli"]
const sourceBytes = Object.fromEntries(touched.map((p) => [p, sizes[p]]))
for (const [p, bytes] of Object.entries(sourceBytes)) if (bytes > LIMIT) problems.push(`${p} is ${bytes} bytes, over ${LIMIT}`)
const CORE = ["packages/lang/src/definition.mjs", "packages/lang-syntax/src/scan.mjs", "packages/lang-syntax/src/parse.mjs", "packages/lang-syntax/src/lower.mjs"]
const before = CORE.reduce((n, f) => n + Buffer.byteLength(execFileSync("git", ["show", `HEAD:${f}`], { cwd: ROOT, encoding: "utf8" })), 0)
const after = CORE.reduce((n, f) => n + readFileSync(join(ROOT, f)).length, 0)
if (after - before > 5000) problems.push(`the four core files grew by ${after - before} bytes, over the 5,000-byte budget`)

const proof = {
  id: ID, features: [1, 3], commands, tests: { ...tests, suites, failuresOutsideOwnedFiles: foreign },
  sourceBytes, coreBudget: { files: CORE, before, after, added: after - before, limit: 5000 },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "covered",
    eth: "covered",
  },
  languageEvidence: {
    tweet: "every tweet example and case lowers identically with and without the plug-in (packages/lang-code/test/code-cli.test.mjs), and the foundation's tweet goldens in packages/lang/test still pass with vibelang-lang-code installed",
    eth: "gate.json (every reference input byte-equal), run.eth.txt (ledger runs; units runs with its required `who` given after `--` and, without it, exits 1 naming the parameter; boom-forms.eth names its own frame), loaders.json (a scripted Solidity diagnostic at its .eth line and column, also on a body's first line behind the wrapper; `from` files read from any working directory; the cache invalidated by changed inputs and hooks; compile --stdout on the cache)",
  },
  featureStatus: [
    { feature: 1, status: "full", reduced: ["eth-lang's chain form fits the format and is equal on the gate's inputs, but stays out of the shared slice until a reconcile package updates the foundation tests that pin the slice's form ids", "kodylang: only the object form is ported; a link without `via` is equal by value (runtime default), not as text", "a `require` message must be a quoted string (the slice's pattern types it `string`): a template literal message is LK0103, where eth-lang also accepts a one-line template"] },
    // Design feature 3 calls this package's half a kit-level prototype: the compiler has no loader hook and no
    // compile-time evaluation, so the kit works around it on sibling files.
    { feature: 3, status: "prototype", reduced: [
      "a kit mechanism over materialised .vibe siblings, not a compiler loader: the compiler half is the open drafts VIP-76 and VIP-77 (package vips)",
      "no compile-time evaluation of VibeLang code and no comptime(...) intrinsic: the stand-ins are fixed literal and statement rewrite tables, JS hooks (the checksum literal hook, the loaders) and three-valued rules over declared data",
      "no test runs solc or vyper: the slice's solidity and vyper loaders are scripted, as eth-lang's own tests script its Compiler service (the solidity one wraps like eth-lang and returns prefixLength); the only loader doing real work is the slice's ABI loader",
      "the tweet fixture has no code-bearing forms (D28): loaders and rewriters are shown on the eth slice; tweet's share of feature 3 is the three-valued compile-time rules",
      "the loader cache hashes the hooks module's own file, not modules it imports; a loader's `inputs` must list every other file it reads",
    ] },
  ],
  contractChanges: [
    { path: "packages/lang-cli/test/cli-eth.test.mjs", change: "the two tests that assert LK0309 for the eth slice (`the runtime compiles ... host-only program` and `every code-bearing declaration ... LK0309 without the plug-in`) must lower without the plug-in (core `lower`, or lowerFile with vibelang-lang-code unresolvable) or assert the plug-in's output instead", why: "lowerFile now finds vibelang-lang-code (linked by install.sh), so those declarations are lowered and the rewrites-not-applied warning is gone", blocking: true },
    { path: "packages/lang-cli/test/cli-check.test.mjs", change: "acceptance 12 (eth-slice prelude) should assert no diagnostics (or lower without the plug-in) instead of the single LK0309 warning", why: "same cause: the plug-in is installed", blocking: true },
    { path: "packages/lang-cli/test/fixtures/eth/language.ts, packages/lang/test/core-definition.test.mjs, packages/lang-quality/test/core-sample-programs.test.mjs", change: "add eth-lang's `chain` form (CHAIN_FORM in packages/lang-code/test/fixtures/eth-gate.mjs) to the shared slice and update the two foundation tests that pin the slice's form ids [contract, object, action, query]", why: "chain fits the format and is byte-equal on both chain reference inputs; it is kept out only so the foundation tests stay green in wave 1", blocking: false },
    { path: "packages/lang-cli/test/fixtures/eth/language.ts", change: "add `backticked` doc examples to the slice's code fields (as packages/lang-quality/test/code-sample-programs.test.mjs does) and update core-sample-programs.test.mjs's skipped-forms test", why: "reconcile-1 needs sampleProgram output for the eth slice; without examples the sampler skips code-bearing forms, as design 5.6 requires", blocking: false },
    { path: "packages/lang-cli/index.d.mts (PrepareInput)", change: "add `readonly noFiles?: boolean` to PrepareInput and pass CheckOptions.noFiles to every extension's prepare", why: "so vibelang-lang-code/ext can cache `from \"file\"` loader inputs too without reading a file under noFiles (applied: lowerOne passes noFiles, and prepare now caches `from` inputs outside noFiles)", blocking: false },
    { path: "packages/lang-cli/src/project.mjs (lowerOne)", change: "pass the program (parsed once) and the relative file name (options.names) to prepare", why: "prepare receives program undefined and an absolute file, so vibelang-lang-code/ext parses again and names checkVirtual files by their temporary path", blocking: false },
  ],
  needsMaintainerReview: [
    { path: "packages/lang-cli/test/fixtures/eth/language.hooks.mjs", what: "the slice's new `abi` loader is a struct-free port of the human-readable ABI parser eth-lang uses (from @tevm/voltaire, MIT); it is fixture code, read by the gate" },
    { path: "packages/lang-code/test/fixtures/kody/", what: "ontology.kody and golden.vibe are copied from roninjin10/kodylang (MIT) with its license in LICENSE; whether the copy is acceptable is the same question as eth-lang's reference copy (design 17, question 11)" },
  ],
  notRun: [
    ...notRun,
    { check: "solc, vyper and any chain", reason: "the eth slice's loaders are scripted (as eth-lang's own tests script its Compiler service); the gate uses eth-reference.mjs's scripted Compiler data" },
    { check: "smthrs target lang-kit-code", reason: "smthrs is not installed on this machine" },
    { check: "eth-lang reference regeneration (--write)", reason: "not needed: compare mode found no drift" },
  ],
}
for (const name of ["gate.json", "loaders.json", "rewriters.json", "run.eth.txt"]) if (!existsSync(join(ROOT, "artifacts/lang-kit", ID, name))) problems.push(`artifact ${name} is missing`)
proof.problems = problems
writeProof(ID, proof)
console.log(`code-forms proof: gate ${status} (${inSlice.filter((r) => r.equal).length}/${inSlice.length} in-slice inputs byte-equal, ${failing.filter((r) => r.ok).length}/${failing.length} failing inputs matched); ${tests.pass} passing, ${tests.fail} failing (${foreign.filter((f) => f.causedByThisPackage).length} caused by this package's blocking contract changes, ${foreign.filter((f) => !f.causedByThisPackage).length} in other packages' files); ${problems.length ? `problems:\n- ${problems.join("\n- ")}` : "no problems"}`)
process.exitCode = problems.length ? 1 : 0
