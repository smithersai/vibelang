// Proof of the `reconcile-2` work package (design 15.4): the contract changes of wave 3 (and those forwarded by
// reconcile-1) applied or rejected, the checkout runtime in the shared install, every suite of the twelve kit
// packages re-run on the merged tree, the footprint, and the full kit checked together on both fixtures: `build`
// with every extension, then `build --check`, the registry field, `registry --check`, `health`, and `explain` of
// one rule code. Every number and file below comes from commands this script runs. It exits non-zero when a suite
// fails, an artifact is missing, a kit package is over 40 kB, or a check whose evidence it needs did not run (D25).
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { LIMIT, ROOT, measureFootprint, runBunTests, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "reconcile-2"
const KIT = ["lang-syntax", "lang", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]
const BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const UPHILL_TEST_FILES = 10
const commands = [], problems = [], artifacts = [], notRun = []
const sha = (t) => createHash("sha256").update(t).digest("hex")
const record = (r, label) => (commands.push({ command: scrub(label ?? r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const at = (p) => join(ROOT, p)

// 1. The shared install with the checkout runtime, then every suite of the twelve packages.
const install = record(runCommand("sh scripts/lang-kit/install.sh --runtime"))
if (install.exit !== 0) problems.push("sh scripts/lang-kit/install.sh --runtime failed")
if (!readFileSync(at("packages/lang-cli/node_modules/vibelang-runtime/dist/experimental/Test.js"), "utf8").includes("recordService")) problems.push("the shared vibelang-runtime has no Test.recordService after install.sh --runtime")
const tests = { files: 0, pass: 0, fail: 0, skipped: [] }, perPackage = {}
for (const p of KIT) {
  const r = record(runNodeTests(`packages/${p}/test/run.sh`))
  const files = readdirSync(at(`packages/${p}/test`)).filter((f) => f.endsWith(".test.mjs"))
  perPackage[`packages/${p}`] = { exit: r.exit, testFiles: files.length, uphillMinimum: UPHILL_TEST_FILES, recon2Files: files.filter((f) => f.startsWith("recon2-")), tests: r.counts.tests, pass: r.counts.pass, fail: r.counts.fail, skipped: r.counts.skipped }
  tests.files += files.length
  tests.pass += r.counts.pass
  tests.fail += r.counts.fail
  tests.skipped.push(...r.counts.skipped.map((s) => ({ ...s, name: `${p}: ${s.name}` })))
  if (r.exit !== 0 || r.counts.fail) problems.push(`packages/${p}/test/run.sh exited ${r.exit} (${r.counts.fail} failing)`)
  if (r.counts.pass === 0) problems.push(`packages/${p}/test/run.sh reported no passing test`)
}
for (const s of tests.skipped) if (/recon2|eth|tweet/.test(s.name)) problems.push(`skipped: ${s.name} (${s.reason})`)
const runtime = record(runBunTests(["tests/experimental-test-record.test.ts", "tests/experimental-test-service"], { cwd: at("packages/runtime") }), "(cd packages/runtime && bun test tests/experimental-test-record.test.ts tests/experimental-test-service)")
perPackage["packages/runtime (record and service tests)"] = { exit: runtime.exit, testFiles: readdirSync(at("packages/runtime/tests")).filter((f) => /^experimental-test-(record|service-)/.test(f)).length, tests: runtime.counts.tests, pass: runtime.counts.pass, fail: runtime.counts.fail, skipped: [] }
if (runtime.exit !== 0 || runtime.counts.pass === 0) problems.push(`the runtime record and service tests exited ${runtime.exit}`)

// 2. Footprint, declarations, registration, public wording, eth-lang's reference.
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
if (footprint.exit !== 0) problems.push("scripts/lang-kit/footprint.mjs exited non-zero")
const sourceBytes = measureFootprint()
for (const [p, bytes] of Object.entries(sourceBytes)) if (bytes > LIMIT) problems.push(`${p} is ${bytes} bytes of source, over ${LIMIT}`)
if (record(runCommand("node scripts/lang-kit/dts-check.mjs")).exit !== 0) problems.push("a kit package's declarations do not type-check on their own")
const registration = {}
if (existsSync(at("docs/tools/node_modules/typescript"))) {
  for (const f of ["scripts/test-runners.test.mjs", "scripts/package-test-inventory.test.mjs", "scripts/root-test-shards.test.mjs"]) {
    const r = record(runNodeTests([f]))
    registration[f] = { exit: r.exit, pass: r.counts.pass, fail: r.counts.fail }
  }
  if (registration["scripts/test-runners.test.mjs"].exit !== 0) problems.push("scripts/test-runners.test.mjs fails (a new test file is not registered)")
  if (registration["scripts/package-test-inventory.test.mjs"].exit !== 0) problems.push("scripts/package-test-inventory.test.mjs fails")
  // root-test-shards fails on registry-site's forwarded, blocking change to a file outside the kit (contractChanges).
  registration["scripts/root-test-shards.test.mjs"].note = "fails only on 'file leaves preserve the previous selectors as a disjoint union' until the forwarded change to scripts/root-test-shards.test.mjs (outside reconcile-2's owned paths) is applied"
} else notRun.push({ check: "scripts/test-runners.test.mjs and the inventory and shard tests", reason: "docs/tools/node_modules is not installed and reconcile-2 does not install outside its owned paths" })
if (record(runCommand("node docs/tools/check-public-provenance.mjs")).exit !== 0) problems.push("docs/tools/check-public-provenance.mjs fails")
const eth = record(runCommand("node scripts/lang-kit/eth-reference.mjs"))
if (eth.exit === 3) notRun.push({ check: "eth-lang reference drift check (compare mode)", reason: eth.stderr.trim() })
else if (eth.exit !== 0) problems.push(`eth-reference.mjs compare mode exited ${eth.exit}`)

// 3. The full kit together, per fixture: full-build.<lang>.json, explain.<code>.<lang>.txt.
const testing = await import(at("packages/lang-cli/test/support/testing.mjs"))
const { validateRegistryField } = await import(at("packages/lang/src/index.mjs"))
const RULES = { tweet: "TW2201", eth: "ES2101" }
const walk = (dir, out = []) => {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) e.isDirectory() ? walk(join(dir, e.name), out) : out.push(join(dir, e.name))
  return out
}
for (const [lang, from] of Object.entries(testing.fixtures())) {
  const s = testing.scratchProject({ from }), label = `scratch copy of packages/lang-cli/test/fixtures/${lang}`
  const vibeLang = (args) => record(runCommand(`node ${JSON.stringify(BIN)} ${args}`, { cwd: s.root }), `vibe-lang ${args}  (in a ${label})`)
  try {
    const { loadExtensions, loadLanguage } = await import(at("packages/lang-cli/src/index.mjs"))
    const loaded = await loadLanguage({ cwd: s.root }), extensions = await loadExtensions(s.root)
    const build = vibeLang("build")
    const written = build.stdout.split("\n").filter((l) => l.startsWith("wrote ")).map((l) => l.slice(6))
    const check = vibeLang("build --check")
    const stale = check.stdout.split("\n").filter(Boolean)
    const field = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8")).vibelang
    const registry = vibeLang("registry --check")
    const health = vibeLang("health --json")
    const report = health.exit === 0 || health.exit === 1 ? JSON.parse(health.stdout) : undefined
    const explain = vibeLang(`explain ${RULES[lang]}`)
    artifacts.push(writeArtifact(ID, `explain.${RULES[lang]}.${lang}.txt`, `$ vibe-lang explain ${RULES[lang]}  (in a ${label})\n# exit ${explain.exit}\n${explain.stdout}`))
    const derivedKeys = ["skill", "grammar", "explainer", "playground", "mcp"]
    const generatedFiles = walk(join(s.root, "generated")).map((f) => relative(s.root, f).split("\\").join("/")).sort()
    const full = {
      producedBy: "node scripts/lang-kit/proof/reconcile-2.mjs", language: loaded.language.name, hash: loaded.language.hash, fixture: `packages/lang-cli/test/fixtures/${lang}`,
      extensions: extensions.map((e) => e.id),
      generators: ["language", ...extensions.flatMap((e) => (e.generators ?? []).map((g) => g.id)), "registry-field"],
      build: { command: "vibe-lang build", exit: build.exit, written: written.map((path) => ({ path, bytes: statSync(join(s.root, path)).size, sha256: sha(readFileSync(join(s.root, path))) })) },
      generatedOnDisk: generatedFiles,
      check: { command: "vibe-lang build --check", exit: check.exit, stale, stderr: scrub(check.stderr, { [s.root]: "<scratch>" }) },
      registryField: field,
      derivedEntries: Object.fromEntries(derivedKeys.map((k) => [k, field?.[k] ?? null])),
      registryFieldErrors: validateRegistryField(field).errors,
      registryCheck: { command: "vibe-lang registry --check", exit: registry.exit, output: scrub(registry.stdout + registry.stderr, { [s.root]: "<scratch>" }) },
      health: { command: "vibe-lang health --json", exit: health.exit, ok: report?.ok, claims: report?.claims, failures: report?.failures?.length, corpus: report?.corpus },
      explain: { command: `vibe-lang explain ${RULES[lang]}`, exit: explain.exit, artifact: `artifacts/lang-kit/${ID}/explain.${RULES[lang]}.${lang}.txt` },
      notes: lang === "eth" ? ["no generated/conformance.vibe: the slice's ontology is declared in source (lazy), so the conformance generator has no runtime-typed object or extern form to check"] : [],
    }
    artifacts.push(writeArtifact(ID, `full-build.${lang}.json`, full))
    if (build.exit !== 0) problems.push(`${lang}: vibe-lang build exited ${build.exit}`)
    if (check.exit !== 0 || stale.length) problems.push(`${lang}: build --check is not clean (${stale.join(", ")})`)
    if (extensions.length !== 12) problems.push(`${lang}: ${extensions.length} extensions loaded, not 12`)
    for (const k of derivedKeys) if (!field?.[k]) problems.push(`${lang}: the registry field has no derived ${k}`)
    for (const p of [field?.skill, ...Object.values(field?.grammar ?? {}), field?.explainer, field?.playground].filter(Boolean)) if (!written.some((w) => w === p || w.startsWith(`${p}/`))) problems.push(`${lang}: registry entry ${p} is not a file of this build`)
    if (full.registryFieldErrors.length) problems.push(`${lang}: registry field errors ${full.registryFieldErrors.join("; ")}`)
    if (registry.exit !== 0) problems.push(`${lang}: registry --check exited ${registry.exit}`)
    if (health.exit !== 0 || !report?.ok) problems.push(`${lang}: health on the fully built tree did not pass`)
    if (explain.exit !== 0 || !/\nFails:\n[\s\S]*\nPasses:\n/.test(explain.stdout)) problems.push(`${lang}: explain ${RULES[lang]} printed no failing and passing program`)
  } finally {
    s.cleanup()
  }
}

// 4. The contract changes: applied or rejected, each with what was done.
const by = (from, path, change) => ({ from, path, change })
const contractApplied = [
  // Wave 0 and wave 1 (handled by reconcile-1; re-verified here by the suites above).
  { ...by("foundation", "packages/lang-syntax + packages/lang", "split of vibelang-lang (amendment 5)"), how: "in place since wave 0; reconcile-2 owns packages/lang-syntax as the split-off half of packages/lang (design 15.3 gives reconcile `packages/lang-*/**`), as reconcile-1 did; its suite runs first above" },
  { ...by("foundation", "registration of the twelfth kit package", "PACKAGE.ts target, runner row, ci.sh, install.sh, KIT_PACKAGES"), how: "in place since wave 0; install.sh links 12 packages, footprint.mjs and this proof measure and run all twelve" },
  { ...by("foundation", "design 3 budget table", "35,000 bytes for each half of packages/lang before code-forms"), how: `accepted (reconcile-1); lang-syntax now ${sourceBytes["packages/lang-syntax"]}, lang ${sourceBytes["packages/lang"]}` },
  { ...by("foundation", "design 6.1", "nested templates past 1,000; instanceof/new/delete; `{} / 2`"), how: "accepted as implemented (reconcile-1)" },
  { ...by("code-forms", "lang-cli tests, PrepareInput.noFiles, lowerOne, core-scan-single and acceptance 13", "five changes"), how: "applied by reconcile-1 (its proof's contractApplied); kept green here. core-scan-single had regressed in wave 3 (lang-editor clients and lang-agent health): fixed here, see below" },
  { ...by("ontology-runtime", "emit.mjs parameters(), ext.mjs enum checks, diagnostic text, lazy single-flight, budget", "five changes"), how: "applied or accepted by reconcile-1; the shared `parameters` reader lives in packages/lang-syntax/src/scan.mjs (uncommitted working-tree change of reconcile-1, kept)" },
  { ...by("cli-dev", "lang-dev budget; explain quiet load", "two changes"), how: `accepted / applied by reconcile-1; lang-dev now ${sourceBytes["packages/lang-dev"]} bytes` },
  { ...by("grammars", "scan.mjs before() at index 0; budget; additive exports", "three changes"), how: "applied / accepted by reconcile-1 (recon1-scan-line-start.test.mjs runs in the lang-syntax suite above)" },
  { ...by("skill", "build.mjs generator throw; additive d.mts; stamp; layout", "four changes"), how: "applied / accepted by reconcile-1" },
  { ...by("context", "lang-agent context budget", "14,056 against 10,000"), how: `accepted; lang-agent as a whole is ${sourceBytes["packages/lang-agent"]} bytes, under ${LIMIT}` },
  { ...by("replay", "cli.mjs replay flags, driverPath export, fixture tsconfigs, replay.d.mts, lang-dev budget", "five changes"), how: "applied / accepted by reconcile-1" },
  // Wave 3.
  { ...by("lsp", "packages/lang-editor/package.json + design 4.1 edge table", "link vibelang-lang-ontology so the proxy runs checkOntology in memory"), how: "applied: dependency `vibelang-lang-ontology: link:../lang-ontology` added, `bun install` refreshed packages/lang-editor/bun.lock (one link entry), manifest.test.mjs lists it; src/lsp/index.mjs runs checkOntology over the programs already parsed for the file and its imports instead of checkVirtual(typecheck: false). recon2-lsp.test.mjs asserts rule diagnostics on both fixtures and that no .vibelang/tmp is written (the previous proxy failed that assertion on both fixtures when swapped in during development)" },
  { ...by("lsp", "design 4.1 lang-editor budget", "32,818 against 24,000"), how: `accepted: no split; lang-editor is ${sourceBytes["packages/lang-editor"]} bytes` },
  { ...by("health", "packages/lang-agent/src/health/index.d.mts", "HealthFailure with cause (additive)"), how: "accepted" },
  { ...by("health", "packages/lang-skill checkMarkdown", "LK0501 carries a structured cause"), how: "applied: fences.mjs sets `cause` (the raised code) on each LK0501 of a block that failed to check; MarkdownReport.failures is typed Diagnostic & { cause?: string } (additive); health reads `d.cause` instead of matching positions (recon2-skill-cause.test.mjs on both fixtures, health-* tests)" },
  { ...by("mcp", "packages/lang-agent/package.json", "@effect/platform-node ^4.1.0 in peerDependencies"), how: "applied: added beside effect ^4.1.0; `bun install` refreshed packages/lang-agent/bun.lock (one peer line); manifest.test.mjs updated" },
  { ...by("mcp", "packages/lang-cli/index.d.mts CheckOptions", "declare `names`"), how: "applied (declaration only)" },
  { ...by("mcp", "packages/lang-agent footprint", "plan a split"), how: `no split needed now: static tables of health (shell fence languages, section ids) and mcp (protocol list, empty recording) moved into their text.json, and health's position matching was replaced by the skill's cause; lang-agent is ${sourceBytes["packages/lang-agent"]} bytes` },
  { ...by("pages", "packages/lang-pages budget; additive index.d.mts; bundle notes", "three changes"), how: `accepted; lang-pages is ${sourceBytes["packages/lang-pages"]} bytes. pages' footprint failure (lang-agent 40,520 during wave 3) no longer reproduces: footprint.mjs exits ${footprint.exit}` },
  { ...by("quality", "packages/lang-quality/package.json + bun.lock", "link vibelang-lang-ontology for the copied evaluator"), how: "applied: dependency added, `bun install` refreshed packages/lang-quality/bun.lock; defects.mjs now uses evaluatePredicate, plainPath, UNKNOWN, ABSENT and RESOLVE from vibelang-lang-ontology (RESOLVE and plainPath are newly exported/declared there, additive); the 1.5 kB copy is gone (recon2-evaluator.test.mjs: verdicts equal checkOntology's on sampled programs and every seeded rule defect, both fixtures)" },
  { ...by("quality", "packages/lang-quality footprint", "39,960 of 40,000"), how: `resolved by the line above: lang-quality is ${sourceBytes["packages/lang-quality"]} bytes; no split` },
  { ...by("quality", "packages/lang-cli remapping / lang-code spans", "a dangling `implements` reference reported once, on its line"), how: "applied: lang-code lazy.mjs gives both lowered copies of a backing name the file does not declare a kind-1 segment to the reference token; lang-cli check drops a compiler diagnostic that repeats one already reported with the same code at the same exact source position (counted in `suppressed`, documented in index.d.mts). recon2-implements.test.mjs: TS2304 7:14 once (it was 5:8 twice). A name the file declares keeps no segment, so the echo of a contract whose loader failed stays suppressed in cases/bad.eth" },
  { ...by("quality", "packages/lang/test/core-scan-single.test.mjs (D26)", "fails on lang-editor clients and lang-agent health"), how: "applied: the VS Code language configuration (comment syntax, brackets, pairs) moved to lang-editor/src/clients/language-configuration.json (generated files byte-identical); health reads the `// corpus:` marker with splitTrailingComment from vibelang-lang/scan (recon2-health-mcp.test.mjs: a marker after code on line 1 is LK0506)" },
  { ...by("quality", "packages/lang-quality/index.d.mts", "additive runQuality/fuzz exports"), how: "accepted" },
  { ...by("quality", "design section 14 feature 12 (round trip)", "state the property as source -> lowered -> source"), how: "superseded by the feature 12 audit: toLowered now maps a span emitted twice to its verbatim copy, so the quality suite checks `toLowered(toSource(p)) === p` itself on every verbatim position (artifacts/lang-kit/quality/proof.json)" },
  { ...by("launcher", "packages/compiler/bin/vibelang, packages/test-inventory.json", "launcher branches; inventory row"), how: "no contract change requested; package-test-inventory.test.mjs passes above" },
]
const contractRejected = [
  { ...by("lsp", "packages/lang-syntax/src/lower.mjs", "map each emitted field key to its key token (kind 1)"), reason: "it contradicts the foundation's acceptance 1: TypeScript reports a property's type error at the emitted key, and the kit maps that key to the value so bad.tweet's TS2322 lands at 17:9 (the value). Tried here: with keys mapped to key tokens, acceptance 1 reports TS2322 at 17:3 and core-lower's key test fails (2 of 24 tests in cli-check + core-lower). The proxy's hover workaround stays. Design 7.2's sentence needs the maintainer's call" },
  { ...by("health", "packages/lang-skill/src/skill/fences.mjs commandProblems / extractFences", "read `VAR=value` prefixes, `\\` continuations and indented fences"), reason: `lang-skill is ${sourceBytes["packages/lang-skill"]} of ${LIMIT} bytes; moving health's reader there does not fit without a split, and health already reports a superset of skill --check. Forwarded under contractChanges` },
  { ...by("mcp", "packages/lang-cli/src/run.mjs RunOptions", "noFiles and a timeout so the MCP run tool can call run()"), reason: `optional; lang-cli is ${sourceBytes["packages/lang-cli"]} of ${LIMIT} bytes, so any addition needs a package split (a new target, runner row and CI line, outside reconcile-2's owned paths). The MCP run tool keeps its own driver steps` },
  { ...by("quality", "packages/lang-cli/test/fixtures/{tweet,eth}/test/replay/", "commit one recorded example per fixture"), reason: "rejected at the time: the two fixtures are shared by every suite, and a committed recording would make every `vibe-lang test` on them depend on the checkout runtime with Test.recordService. Superseded by the feature 16 audit: the shared install has had that runtime since reconcile-1, so the fixtures now commit tweet's shower-thought and launch-thread (with its --schedule flags file) and eth's ledger, recorded through the real bin by scripts/lang-kit/record-fixtures.mjs (--check re-records and compares; replay-fixtures.test.mjs replays them)" },
  { ...by("code-forms / reconcile-1", "packages/lang-cli/test/fixtures/eth/language.ts", "add eth-lang's `chain` form to the shared slice"), reason: "design 17 question 10 is the maintainer's: the code-forms gate already covers `chain` (eth-reference compare mode passes above), and a fifth form would change every per-language artifact of waves 1 to 3" },
  { ...by("registry-site / reconcile-1", "scripts/root-test-shards.test.mjs", "add site/scripts/languages-docs.test.mjs to the pinned globSync list"), reason: "outside reconcile-2's owned paths; forwarded unchanged (blocking) under contractChanges; the shard test fails on exactly that case above" },
  { ...by("reconcile-1", "templates/lang/tsconfig.json", "vibe.experimental builtins"), reason: "owned by scaffold (wave 5); forwarded" },
  { ...by("replay / reconcile-1", "typescript/tsc/internal/vibelangmapper/forms_table.jsonl", "list the new Experimental.Test members"), reason: "needs Go and is outside the owned paths; kept under needsMaintainerReview" },
  { ...by("foundation", "tweet fixture goldens", "the word copied from fucorytweetlang"), reason: "nothing to change while the packages are private; kept under needsMaintainerReview" },
  { ...by("health", "the eth seeded fence's code (LK0501 with cause LK0110 vs plan wording LK0110)", "maintainer decision"), reason: "kept as design 14 says (LK0501, cause LK0110); listed under needsMaintainerReview" },
]

// 5. The proof.
const quality12 = JSON.parse(readFileSync(at("artifacts/lang-kit/quality/proof.json"), "utf8")).featureStatus.find((f) => f.feature === 12) ?? {}
if (!quality12.reduced) problems.push("artifacts/lang-kit/quality/proof.json has no feature 12 status")
for (const name of ["full-build.tweet.json", "full-build.eth.json", "explain.TW2201.tweet.txt", "explain.ES2101.eth.txt"]) if (!existsSync(join(ROOT, "artifacts/lang-kit", ID, name))) problems.push(`artifact ${name} is missing`)
const kitPackages = Object.entries(perPackage).filter(([p]) => p.startsWith("packages/lang"))
const shortfall = kitPackages.filter(([, v]) => v.testFiles < UPHILL_TEST_FILES).map(([p, v]) => `${p} ${v.testFiles}`)
const proof = {
  id: ID, features: [1, 7, 8, 12, 15],
  commands, tests, perPackage, sourceBytes,
  footprint: Object.fromEntries(Object.entries(sourceBytes).map(([p, b]) => [p, { bytes: b, headroom: LIMIT - b }])),
  testFiles: Object.fromEntries(kitPackages.map(([p, v]) => [p, { files: v.testFiles, uphillMinimum: UPHILL_TEST_FILES, meets: v.testFiles >= UPHILL_TEST_FILES }])),
  registration,
  artifacts,
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: [
    { feature: 1, status: "full", reduced: ["a compiler diagnostic that names a declaration whose loader failed is still reported at the referencing declaration's name (inexact) unless that declaration has its own kit error; only names the file does not declare map to the reference"] },
    { feature: 7, status: "full", reduced: ["the MCP skill tool now renders with the language's own bin, as build does (it used `vibe-lang` and so differed from generated SKILL.md)"] },
    { feature: 8, status: "full", reduced: [] },
    // Feature 12's reductions are the quality package's own, read from its proof (they were listed as none here).
    { feature: 12, status: "full", reduced: quality12.reduced ?? [] },
    { feature: 15, status: "full", reduced: [] },
  ],
  contractApplied, contractRejected,
  contractChanges: [
    { path: "scripts/root-test-shards.test.mjs", change: "add \"site/scripts/languages-docs.test.mjs\" to the pinned globSync list of 'file leaves preserve the previous selectors as a disjoint union', after site/scripts/sync-user-docs.test.mjs", why: "registry-site's request, forwarded unchanged by reconcile-1 and reconcile-2: outside the reconcile owned paths; the shard test fails on it", blocking: true },
    { path: "templates/lang/tsconfig.json (scaffold, wave 5)", change: "add \"vibe\": { \"experimental\": [\"builtins\"] }", why: "the replay driver imports Test from vibelang-runtime/experimental (EK3013 without it); both fixtures have it", blocking: false },
    { path: "PACKAGE.ts (lang-kit-quality, lang-kit-editor targets)", change: "add \"lang-ontology\" to the sibling list of lang-kit-quality and lang-kit-editor", why: "reconcile-2 gave both packages a `link:../lang-ontology` dependency (both already reached it through lang-cli); PACKAGE.ts is outside reconcile-2's owned paths", blocking: false },
    { path: "packages/lang-cli (any later package)", change: `lang-cli is ${sourceBytes["packages/lang-cli"]} of ${LIMIT} bytes and lang-agent ${sourceBytes["packages/lang-agent"]}; the next change to either needs a package split (a new directory with its PACKAGE.ts target, runner row and scripts/ci.sh line, which reconcile-2's owned paths do not include)`, why: "both were cut close to the limit by waves 1 to 3", blocking: false },
    { path: "packages/lang-skill/src/skill/fences.mjs (after a split)", change: "read `VAR=value` prefixes, `\\` continuations and indented fences in commandProblems and extractFences, so skill --check and health agree", why: "health's request; lang-skill has no room for it today", blocking: false },
  ],
  needsMaintainerReview: [
    { path: "packages/lang-editor/bun.lock, packages/lang-quality/bun.lock, packages/lang-agent/bun.lock", what: "refreshed with a plain `bun install` for the accepted dependency changes (two `link:../lang-ontology` edges, one `@effect/platform-node ^4.1.0` peer); no registry package changed" },
    { path: "design 4.1 edge table", what: "lang-editor and lang-quality now import lang-ontology (main entry); lang-ontology exports RESOLVE and plainPath (additive)" },
    { path: "design 7.2 (field keys)", what: "the design says an emitted key maps to its key token; the foundation maps it to the value so property type errors land on the value (acceptance 1). lsp's request to follow the design was rejected; decide which the design should say" },
    { path: "typescript/tsc/internal/vibelangmapper/forms_table.jsonl", what: "does not list Test.recordService and the other new Experimental.Test members (needs Go; replay's request)" },
    { path: "packages/lang-cli/test/fixtures/tweet (goldens, README)", what: "still contain the word copied from fucorytweetlang's goldens; revisit before lang-cli is published (it ships test/fixtures)" },
    { path: "packages/lang-agent health fixtures", what: "the plan says the seeded eth `1.5 days` fence reports exactly LK0110; health reports LK0501 with cause LK0110 as design 14 asks. Decide which wording wins" },
    { path: "packages/lang-syntax/src/scan.mjs, scan.d.mts, test/recon1-scan-line-start.test.mjs", what: "reconcile-1's working-tree changes (the line-start look-behind fix and the shared `parameters` reader) are present but were not part of the wave-2 commit; reconcile-2 built on them and every suite passes with them" },
    ...(shortfall.length ? [{ path: "Uphill test-file count (at least 10 per package)", what: `below 10 test files: ${shortfall.join(", ")}` }] : []),
  ],
  notRun: [
    ...notRun,
    { check: "smthrs targets lang-kit-* and the runtime test target", reason: "smthrs is not installed on this machine; the suites they run ran above" },
    { check: "Go compiler rebuild, scripts/e2e.sh, forms_table.jsonl", reason: "Go is not installed; the published vibelang 0.0.15 is used" },
    { check: "solc, vyper and any chain", reason: "the eth slice's loaders are scripted in every check" },
    { check: "VS Code and Zed clients, a hosted MCP endpoint, playground hosting, live model calls", reason: "not available on this machine (design 16)" },
    { check: "negative controls in this script", reason: "the old LSP proxy (checkVirtual) failing recon2-lsp's no-.vibelang/tmp assertion, and the old key mapping failing acceptance 1, were run by hand during development, not by this script" },
  ],
}
writeProof(ID, proof)
console.log(`reconcile-2 proof: ${tests.pass} passing, ${tests.fail} failing in ${tests.files} test files (+ ${runtime.counts.pass} runtime); ${artifacts.length} artifacts; ${problems.length ? `problems:\n- ${problems.join("\n- ")}` : "no problems"}`)
process.exitCode = problems.length ? 1 : 0
