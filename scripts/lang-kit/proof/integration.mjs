// Proof of the `integration` work package (wave 7, design 15.6): the sixteen-row feature status table of the language
// kit, built from every other package's proof.json, together with the end-to-end run of scripts/lang-kit/e2e.mjs, the
// suites of the twelve kit packages and the scaffold, launcher, convert-repo and runtime tests re-run on the final
// tree, the footprint and test-file count of every kit package, the repo docs registration, and the merged notRun,
// needsMaintainerReview (merge-blocking first) and open contractChanges of every package.
//
//   node scripts/lang-kit/proof/integration.mjs [--no-suites]
//
// Reads artifacts/lang-kit/integration/e2e.json (run `node scripts/lang-kit/e2e.mjs` first) and writes
// artifacts/lang-kit/integration/{report.json, proof.json}. Exits non-zero when a feature has no contributing proof,
// a proof file the table lists is missing, a package's proof is missing, a deferred half has no reconcile artifact,
// an end-to-end step failed, a suite failed, or a kit package is over 40 kB.
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { LIMIT, ROOT, measureFootprint, runBunTests, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "integration"
const at = (p) => join(ROOT, p)
const read = (p) => readFileSync(at(p), "utf8")
const json = (p) => JSON.parse(read(p))
const sha = (t) => createHash("sha256").update(t).digest("hex")
const problems = [], commands = [], notRunHere = []
const record = (r, label) => (commands.push({ command: scrub(label ?? r.command), exit: r.exit, ms: r.ms }), r)
const KIT = ["lang-syntax", "lang", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]
const PACKAGES = ["foundation", "code-forms", "ontology-runtime", "cli-dev", "grammars", "skill", "context", "replay", "vips", "registry-site", "reconcile-1", "lsp", "health", "mcp", "pages", "quality", "launcher", "reconcile-2", "scaffold", "convert-repo"]
const WAVE = { foundation: 0, "code-forms": 1, "ontology-runtime": 1, "cli-dev": 1, grammars: 1, skill: 1, context: 1, replay: 1, vips: 1, "registry-site": 1, "reconcile-1": 2, lsp: 3, health: 3, mcp: 3, pages: 3, quality: 3, launcher: 3, "reconcile-2": 4, scaffold: 5, "convert-repo": 6 }

// ── 1. Every package's proof ────────────────────────────────────────────────────────────────────────────────────
const proofs = {}
for (const id of PACKAGES) {
  const p = `artifacts/lang-kit/${id}/proof.json`
  if (!existsSync(at(p))) problems.push(`${p} is missing`)
  else proofs[id] = json(p)
}

// ── 2. The end-to-end run ───────────────────────────────────────────────────────────────────────────────────────
const E2E = "artifacts/lang-kit/integration/e2e.json"
const e2e = existsSync(at(E2E)) ? json(E2E) : undefined
if (!e2e) problems.push(`${E2E} is missing: run node scripts/lang-kit/e2e.mjs first`)
else {
  for (const part of ["A", "B", "C", "D", "E"]) {
    const steps = e2e.steps.filter((s) => s.part === part)
    if (!steps.length && !e2e.notRun.some((n) => n.check.startsWith(`part ${part}`))) problems.push(`e2e part ${part} has no step and no notRun entry`)
  }
  for (const lang of ["tweet", "eth"]) if (!e2e.steps.some((s) => s.part === "A" && s.language === lang)) problems.push(`e2e part A did not run on ${lang}`)
  for (const s of e2e.steps.filter((s) => !s.ok)) problems.push(`e2e ${s.part} ${s.language}: ${s.command} failed (${(s.problems ?? []).join("; ")})`)
}

// ── 3. The suites on the final tree, the footprint, registration and docs checks ─────────────────────────────────
const suites = {}
if (!process.argv.includes("--no-suites")) {
  for (const p of KIT) {
    const r = record(runNodeTests(`packages/${p}/test/run.sh`))
    suites[`packages/${p}`] = { command: `sh packages/${p}/test/run.sh`, exit: r.exit, tests: r.counts.tests, pass: r.counts.pass, fail: r.counts.fail, skipped: r.counts.skipped.length }
    if (r.exit !== 0 || r.counts.fail || !r.counts.pass) problems.push(`packages/${p}/test/run.sh exited ${r.exit} (${r.counts.fail} failing)`)
  }
  const others = [
    ["scaffold", ["packages/create-vibelang/test/lang-scaffold.test.mjs"], {}],
    ["convert-repo", [".smithers/flows/convert-repo/test/steps.test.mjs", ".smithers/flows/convert-repo/test/flow.test.mjs"], {}],
  ]
  const native = (await import(pathToFileURL(createRequire(at("packages/lang-cli/package.json")).resolve("vibelang/binary")).href)).findBinary()
  others.push(["launcher", ["packages/compiler/test/lang-launcher.test.mjs"], native ? { env: { VIBELANG_BINARY: native } } : {}])
  for (const [id, files, options] of others) {
    const r = record(runNodeTests(files, options), `${options.env ? "VIBELANG_BINARY=<published 0.0.15 binary> " : ""}node --test ${files.join(" ")}`)
    suites[id] = { command: `node --test ${files.join(" ")}`, exit: r.exit, tests: r.counts.tests, pass: r.counts.pass, fail: r.counts.fail, skipped: r.counts.skipped.length }
    if (r.exit !== 0 || r.counts.fail || !r.counts.pass) problems.push(`${id} tests exited ${r.exit} (${r.counts.fail} failing)`)
  }
  const runtime = record(runBunTests(["tests/experimental-test-record.test.ts", "tests/experimental-test-service"], { cwd: at("packages/runtime") }), "(cd packages/runtime && bun test tests/experimental-test-record.test.ts tests/experimental-test-service)")
  suites["packages/runtime (record and service tests)"] = { exit: runtime.exit, tests: runtime.counts.tests, pass: runtime.counts.pass, fail: runtime.counts.fail }
  if (runtime.exit !== 0 || !runtime.counts.pass) problems.push(`the runtime record and service tests exited ${runtime.exit}`)
} else notRunHere.push({ check: "the suites of the twelve kit packages and the scaffold, convert-repo, launcher and runtime tests", reason: "--no-suites was passed" })

const footprintRun = record(runCommand("node scripts/lang-kit/footprint.mjs --json"))
if (footprintRun.exit !== 0) problems.push("scripts/lang-kit/footprint.mjs exited non-zero")
const sourceBytes = measureFootprint()
const footprint = Object.fromEntries(KIT.map((p) => {
  const dir = at(`packages/${p}/test`), files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.test\.mjs$/.test(f)) : []
  const bytes = sourceBytes[`packages/${p}`]
  if (bytes > LIMIT) problems.push(`packages/${p} is ${bytes} bytes of source, over ${LIMIT}`)
  return [`packages/${p}`, { bytes, limit: LIMIT, headroom: LIMIT - bytes, testFiles: files.length, uphillTestFileMinimum: 10, meetsTestFileMinimum: files.length >= 10 }]
}))
const runners = record(runNodeTests(["scripts/test-runners.test.mjs"]))
if (runners.exit !== 0) problems.push("scripts/test-runners.test.mjs fails")
const provenanceRun = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenanceRun.exit !== 0) problems.push("docs/tools/check-public-provenance.mjs fails")
const changes = record(runCommand("node docs/tools/release-changes.mjs --check"))
if (changes.exit !== 0) problems.push("docs/tools/release-changes.mjs --check fails")
// The two tests the open, blocking contract changes are about: their outcome is recorded, not required.
const shards = record(runNodeTests(["scripts/root-test-shards.test.mjs"]))
const archives = record(runNodeTests(["scripts/release/make-packages-archives.test.mjs"]))

// ── 4. Repo docs: the change entry and the generated root docs ──────────────────────────────────────────────────
const ENTRY = "docs/user/changes/language-kit.md"
const { provenance } = await import(pathToFileURL(at("docs/tools/check-public-provenance.mjs")).href)
const entry = existsSync(at(ENTRY)) ? read(ENTRY) : ""
const entryProblems = [...(entry ? provenance(ENTRY, entry) : ["missing"]), ...(/a durable conversion flow/.test(entry) ? [] : ["does not say 'a durable conversion flow'"]), ...(/smithers flow/i.test(entry) ? ["says 'Smithers flow'"] : []), ...(entry.trim().split("\n").length === 1 ? [] : ["is not one paragraph"])]
if (entryProblems.length) problems.push(`${ENTRY}: ${entryProblems.join("; ")}`)
// The docs generator alone (not the docs:generate chain, design 15.6); it is deterministic, so a second run rewrites
// the same bytes, and the freshness check below compares .smithers/generated.json with every input and output.
const smithersInstall = record(runCommand("bun install --frozen-lockfile", { cwd: at(".smithers") }), "(cd .smithers && bun install --frozen-lockfile)")
const generate = smithersInstall.exit === 0 ? record(runCommand("bun run flows/docs/generate.ts", { cwd: at(".smithers") }), "(cd .smithers && bun run flows/docs/generate.ts)") : undefined
if (smithersInstall.exit !== 0 || generate?.exit !== 0) problems.push(`the docs generator did not run (install exit ${smithersInstall.exit}, generate exit ${generate?.exit}); the generated root docs are stale and merge-blocking`)
const manifest = json(".smithers/generated.json")
const fresh = [...manifest.inputs.filter((i) => i.path.startsWith(".smithers/")).map((i) => ({ path: i.path, want: i.sha256, have: sha(read(i.path)) })), ...Object.entries(manifest.outputs).map(([path, o]) => ({ path, want: o.sha256, have: sha(read(path)) }))]
const stale = fresh.filter((f) => f.want !== f.have).map((f) => f.path)
if (stale.length) problems.push(`.smithers/generated.json does not match ${stale.join(", ")}: run cd .smithers && bun run flows/docs/generate.ts`)
const contributing = read("CONTRIBUTING.md"), projectTs = read(".smithers/flows/docs/project.ts")
const rows = KIT.map((p) => ({ path: `packages/${p}/`, inProject: projectTs.includes(`["\`packages/${p}/\`"`), inContributing: contributing.includes(`| \`packages/${p}/\` |`) }))
for (const r of rows.filter((r) => !r.inProject || !r.inContributing)) problems.push(`the docs table has no row for ${r.path} (project.ts ${r.inProject}, CONTRIBUTING.md ${r.inContributing})`)
const docsCheck = record(runCommand("bun test --timeout 60000 ./flows/docs/check.test.ts", { cwd: at(".smithers") }), "(cd .smithers && bun test --timeout 60000 ./flows/docs/check.test.ts)")
if (docsCheck.exit !== 0) problems.push(".smithers/flows/docs/check.test.ts fails")
const status = runCommand("git status --porcelain", { echo: false }).stdout.split("\n").filter(Boolean)
const OWNED = [/^scripts\/lang-kit\/e2e\.mjs$/, /^scripts\/lang-kit\/proof\/integration\.mjs$/, /^docs\/user\/changes\//, /^\.smithers\/flows\/docs\/project\.ts$/, /^\.smithers\/generated\.json$/, /^(AGENTS|CONTRIBUTING|MAINTAINERS|README)\.md$/, /^templates\/app\/AGENTS\.md$/, /^artifacts\/lang-kit\/integration\//]
// reconcile-1's lang-syntax changes were long uncommitted; they count as committed once git tracks all three files
// (a later edit to scan.mjs in the working tree is a different change and does not undo that).
const RECON1 = ["packages/lang-syntax/src/scan.mjs", "packages/lang-syntax/src/scan.d.mts", "packages/lang-syntax/test/recon1-scan-line-start.test.mjs"]
const recon1Committed = runCommand(`git ls-files --error-unmatch ${RECON1.join(" ")}`, { echo: false }).exit === 0 && !status.some((line) => /^\?\?/.test(line) && RECON1.includes(line.slice(3)))
const worktree = status.map((line) => ({ status: line.slice(0, 2).trim(), path: line.slice(3) })).map((f) => ({ ...f, owner: OWNED.some((r) => r.test(f.path)) ? "integration" : /^packages\/lang-syntax\//.test(f.path) && !recon1Committed ? "reconcile-1 (uncommitted working-tree change, present before integration started)" : "not integration's" }))

// ── 5. The sixteen-row feature table ────────────────────────────────────────────────────────────────────────────
const RANK = { full: 3, prototype: 2, draft: 1, "not-run": 0 }
const weakest = (list) => list.reduce((w, s) => (RANK[s] < RANK[w] ? s : w), "full")
const TABLE = [
  [1, "`vibe lang` from one definition", ["foundation", "code-forms", "cli-dev", "grammars", "lsp", "scaffold", "launcher"], ["foundation/conformance.json", "foundation/scan-fuzz.json", "foundation/run.tweet.txt", "foundation/run.eth.txt", "code-forms/gate.json", "cli-dev/format.tweet.json", "reconcile-1/cli-dev/format.eth.json", "grammars/tree-sitter-parse.tweet.txt", "reconcile-1/grammars/tree-sitter-parse.eth.txt", "lsp/lsp-transcript.tweet.json", "lsp/lsp-transcript.eth.json", "scaffold/scaffold.json", "launcher/launcher-transcript.txt"], ["`vibe lang` exists only in the checkout launcher and needs the unpublished kit", "VS Code and Zed clients untested", "`bun create` flag forwarding untested"]],
  [2, "ontology as a first-class layer", ["foundation", "ontology-runtime"], ["ontology-runtime/rules-differential.json", "ontology-runtime/durable-task.json", "reconcile-1/ontology-runtime/lazy.eth.json"], ["no `service` lowering"]],
  [3, "custom loaders and comptime", ["vips", "code-forms"], ["vips/proof.json", "code-forms/gate.json", "code-forms/loaders.json"], ["VIPs are drafts", "loaders and rewriters are a kit mechanism over sibling files, not a compiler loader", "solc and vyper are scripted in tests"]],
  [4, "generated SKILL.md", ["skill"], ["skill/SKILL.tweet.md", "skill/skill-report.json", "reconcile-1/skill/SKILL.eth.md"], []],
  [5, "two authoring skills", ["skill", "convert-repo"], ["skill/authoring-skills.json"], ["no live measurement of skill quality"]],
  [6, "the compiler serves its own skill", ["skill", "launcher"], ["skill/skills-get.txt", "launcher/launcher-transcript.txt"], ["`vibe skills get <lang>` needs the unpublished kit; `vibe skills get vibelang` does not"]],
  [7, "MCP server and playground", ["mcp", "pages"], ["mcp/mcp-transcript.tweet.jsonl", "mcp/mcp-transcript.eth.jsonl", "pages/playground.tweet.html", "pages/playground.eth.html", "pages/pages.json"], ["nothing hosted", "WASM type-check tier unverified", "HTTP transport local only (127.0.0.1, no auth)", "no real MCP host connected"]],
  [8, "`vibe health`", ["health"], ["health/health.before.json", "health/health.after.json", "health/health.eth.json"], ["prose-only claims are not checked"]],
  [9, "`vibe context --focus`", ["context"], ["context/context.tweet.json", "reconcile-1/context/context.eth.json"], []],
  [10, "diagnostics for repair loops", ["foundation", "cli-dev"], ["foundation/diagnostics-bad.json", "foundation/diagnostics-bad.terse.txt", "foundation/diagnostics-bad.eth.json", "foundation/diagnostics-bad.eth.terse.txt", "cli-dev/explain.txt", "cli-dev/explain.eth.txt"], ["`TS` codes explain with TypeScript's message template only", "`--terse` keeps the first sentence; repair hints are in the default and `--json` output", "compiler diagnostics have no end position", "the eth slice's solc is scripted"]],
  [11, "grammar export for constrained decoding", ["grammars"], ["grammars/differential.json", "grammars/soundness.json", "grammars/tweet.lark.manifest.json", "grammars/eth.lark.manifest.json", "reconcile-1/grammars/eth.lark.manifest.json"], ["exactness only for small forms by default", "code is read as the kit's scanner reads it, not parsed as VibeLang; the manifest lists what the grammar refuses that the kit accepts", "no profile for host code between declarations", "no decoding with a model and its tokenizer"]],
  [12, "generated quality suite", ["quality"], ["quality/fuzz-report.json", "quality/defects.tweet.json", "quality/defects.eth.json", "quality/bench.json", "quality/eval-replay.json"], ["agent eval replayed from a scripted model; no real-model run"]],
  [13, "registry page", ["foundation", "registry-site", "scaffold"], ["registry-site/languages.mdx", "registry-site/ingest.json", "scaffold/scaffold.json"], ["no published package has the field", "npm refresh at deploy time not built", "site build not run"]],
  [14, "convert my repo", ["convert-repo"], ["convert-repo/proof.json", "convert-repo/run/report.md"], ["prototype: hosted engine, commit step, PR and live agent not run"]],
  [15, "generated explainer page", ["pages"], ["pages/explainer.tweet.html", "pages/explainer.eth.html"], ["visual review not automated"]],
  [16, "record and replay", ["replay", "scaffold"], ["replay/service-record.json", "replay/test-hook.txt", "reconcile-1/replay/replay.eth.json"], ["file-backed Durable Store out of scope", "needs a `vibelang-runtime` release containing `Test.recordService`"]],
]
// The end-to-end steps that exercise each feature (by part and step name).
const E2E_FEATURES = {
  1: [/^(build|build --check|compile --stdout|compile --out-dir|check --json|check --terse|run |fmt --check|test$|test --update)/, /^vibe lang check/, /^(create-vibelang|bun run build|bun run test|vibe-lang run)/],
  2: [/^check --json/, /^explain (TW|ES)/],
  3: [/^compile --stdout/, /^(eth-reference|code-forms gate|kody port)/],
  4: [/^skill --check/, /^vibe skills get (?!vibelang)/],
  6: [/^vibe skills get/],
  7: [/^mcp --stdio/, /^playground --write/],
  8: [/^health --write/, /^vibe health/, /^health --json/],
  9: [/^context --focus/, /^vibe context/],
  10: [/^check --(json|terse)/, /^explain /, /^vibe explain/],
  11: [/^grammar --lark/],
  12: [/^quality/],
  13: [/^registry --check/, /^build$/, /^bun run build/],
  15: [/^explainer --write/],
  16: [/^replay/, /^test$/, /^bun run test/],
}
// A proof's feature row may state its own languages (a package that covers one feature's eth half itself while another
// feature's eth half is reconcile-1's); otherwise the proof's package-wide `languages` apply.
const coverage = (id, lang, seen = new Set(), feature) => {
  const v = proofs[id]?.featureStatus?.find((f) => f.feature === feature)?.languages?.[lang] ?? proofs[id]?.languages?.[lang]
  if (typeof v !== "string") return { state: "uncovered", why: `${id} has no languages.${lang}` }
  if (v.startsWith("covered")) return { state: "covered", via: id }
  if (v.startsWith("not applicable")) return { state: "n/a", why: v }
  const target = /^deferred: ([\w-]+)/.exec(v)?.[1]
  if (!target || seen.has(target)) return { state: "uncovered", why: `${id}: ${v}` }
  if (target.startsWith("reconcile-")) {
    const dir = at(`artifacts/lang-kit/${target}/${id}`)
    const files = existsSync(dir) ? readdirSync(dir) : []
    return files.length ? { state: "covered", via: `${target}/${id}`, files: files.map((f) => `${target}/${id}/${f}`) } : { state: "missing-half", why: `${id} deferred ${lang} to ${target}, and artifacts/lang-kit/${target}/${id}/ is ${existsSync(dir) ? "empty" : "absent"}` }
  }
  const next = coverage(target, lang, new Set([...seen, id]))
  return next.state === "covered" ? { state: "covered", via: `${id} -> ${target}` } : { state: "uncovered", why: `${id}: ${v}` }
}
const durable = existsSync(at("artifacts/lang-kit/ontology-runtime/durable-task.json")) ? json("artifacts/lang-kit/ontology-runtime/durable-task.json") : undefined
const features = TABLE.map(([feature, title, tablePackages, proofFiles, fixed]) => {
  // Contributors: the table's packages, and every package whose proof reports a status for this feature (the
  // reconcile packages, which produce deferred halves and re-verify the merged tree).
  const contributors = [...new Set([...tablePackages, ...PACKAGES.filter((id) => proofs[id]?.featureStatus?.some((f) => f.feature === feature))])]
  const rowsOf = contributors.flatMap((id) => (proofs[id]?.featureStatus ?? []).filter((f) => f.feature === feature).map((f) => ({ id, ...f })))
  const rowProblems = []
  if (!rowsOf.length) rowProblems.push(`feature ${feature} has no contributing proof`)
  for (const id of tablePackages) if (!proofs[id]?.featureStatus?.some((f) => f.feature === feature)) rowProblems.push(`${id} is a listed package of feature ${feature} but its proof has no status row for it`)
  const files = proofFiles.map((p) => ({ path: `artifacts/lang-kit/${p}`, exists: existsSync(at(`artifacts/lang-kit/${p}`)) }))
  for (const f of files.filter((f) => !f.exists)) rowProblems.push(`${f.path} is missing`)
  const languages = {}, reduced = new Set()
  for (const lang of ["tweet", "eth"]) {
    const per = Object.fromEntries(contributors.filter((id) => proofs[id]).map((id) => [id, coverage(id, lang, undefined, feature)]))
    for (const [id, c] of Object.entries(per)) if (c.state === "missing-half") rowProblems.push(c.why)
    const states = Object.values(per).map((c) => c.state)
    const gaps = Object.entries(per).filter(([, c]) => c.state !== "covered" && c.state !== "n/a")
    languages[lang] = { state: gaps.length ? "uncovered" : states.every((s) => s === "n/a") ? "not applicable" : "covered", byPackage: Object.fromEntries(Object.entries(per).map(([id, c]) => [id, c.via ? `covered (${c.via})` : c.state === "n/a" ? c.why : `${c.state}: ${c.why}`])) }
    for (const [id, c] of gaps) reduced.add(`${lang} not covered by ${id}: ${c.why}`)
  }
  for (const r of rowsOf) for (const x of r.reduced ?? []) reduced.add(`${r.id}: ${x}`)
  for (const x of fixed) reduced.add(x)
  if (feature === 2) reduced.add(`durable-task.json status: ${durable?.status ?? "missing"}`)
  if (feature === 2 && !durable) rowProblems.push("artifacts/lang-kit/ontology-runtime/durable-task.json is missing")
  if (feature === 16) reduced.add("runtime release needed: vibelang-runtime with Test.recordService (the checkout build is used here; the scaffold template names 0.0.16)")
  let status = rowsOf.length ? weakest(rowsOf.map((r) => r.status)) : "not-run"
  const statusRule = [`weakest of ${rowsOf.map((r) => `${r.id} ${r.status}`).join(", ")}`]
  // The rule keeps the weakest status even when it is a wave-0 report whose reduction names later packages.
  const wave0 = rowsOf.find((r) => r.id === "foundation" && r.status === status && status !== "full")
  if (wave0) statusRule.push(`foundation's ${wave0.status} is its wave-0 report (${(wave0.reduced ?? []).join("; ")}); the later packages of this feature report ${rowsOf.filter((r) => r.id !== "foundation").map((r) => `${r.id} ${r.status}`).join(", ")}, and the rule of design 15.6 still keeps the weakest`)
  if (languages.eth.state === "uncovered" && RANK[status] > RANK.prototype) status = "prototype", statusRule.push("capped at prototype: the eth slice is not covered")
  const e2eSteps = (e2e?.steps ?? []).filter((s) => (E2E_FEATURES[feature] ?? []).some((r) => r.test(s.step)))
  const byLanguage = {}
  for (const s of e2eSteps) (byLanguage[s.language] ??= { steps: 0, ok: 0 }), byLanguage[s.language].steps++, s.ok && byLanguage[s.language].ok++
  problems.push(...rowProblems)
  return {
    feature, title, packages: contributors, tablePackages, proofFiles: files, languages,
    e2e: Object.fromEntries(Object.entries(byLanguage).map(([l, c]) => [l, `${c.ok}/${c.steps} steps ok`])),
    status, statusRule, byPackage: rowsOf.map((r) => ({ package: r.id, status: r.status })), reduced: [...reduced], problems: rowProblems,
  }
})

// ── 6. Merged lists ─────────────────────────────────────────────────────────────────────────────────────────────
const notRun = [
  ...PACKAGES.flatMap((id) => (proofs[id]?.notRun ?? []).map((n) => ({ from: id, check: n.check, reason: n.reason }))),
  ...(e2e?.notRun ?? []).map((n) => ({ from: "integration (e2e)", ...n })),
  ...notRunHere.map((n) => ({ from: "integration", ...n })),
  { from: "integration", check: "smthrs targets (lang-kit-*, lang-kit-scaffold, lang-kit-convert-flow), bun run docs:check and the full docs:generate chain", reason: "smthrs and jj are not installed; their suites ran directly above, and only flows/docs/generate.ts was run, as design 15.6 says" },
  { from: "integration", check: "Go compiler rebuild, scripts/e2e.sh, forms_table.jsonl regeneration", reason: "Go is not installed; the published vibelang 0.0.15 binary is used" },
  { from: "integration", check: "the `vibe` spellings from a published compiler and the kit for users", reason: "no compiler release contains the launcher branches and the kit packages are private; part B uses the checkout launcher with the linked kit" },
  { from: "integration", check: "solc, vyper, any chain, live model calls, hosted MCP or playground, VS Code and Zed", reason: "not available on this machine (design 16); the eth slice's loaders are scripted" },
]
const nmrOf = (id, x) => ({ from: id, path: x.path ?? x.item ?? "", what: x.what ?? x.detail ?? [x.change, x.why].filter(Boolean).join(" -- "), mergeBlocking: !!x.mergeBlocking })
const integrationReview = [
  { from: "integration", path: ".smithers/flows/docs/project.ts", what: "protected source of the generated root docs: twelve rows added to the `layout` table ('Find your way around'), one per kit package, lang-syntax included (foundation's contract change); regenerated with `cd .smithers && bun run flows/docs/generate.ts` (CONTRIBUTING.md and .smithers/generated.json changed; AGENTS.md, MAINTAINERS.md, templates/app/AGENTS.md and the README footer are byte-identical)", mergeBlocking: false },
  { from: "integration", path: "docs/user/changes/language-kit.md", what: "the single change entry for the language kit; it describes private packages and an unreleased runtime addition, so whether it belongs in the next release notes is the maintainer's call", mergeBlocking: false },
  ...recon1Committed ? [] : [{ from: "integration", path: "packages/lang-syntax/src/scan.mjs, scan.d.mts, test/recon1-scan-line-start.test.mjs", what: "reconcile-1's working-tree changes (the before() line-start fix and the shared `parameters` reader that lang-code and lang-ontology use) are still uncommitted: they are not in the wave-2 to wave-6 commits. Every suite and the end-to-end run pass with them; they must be committed with this work", mergeBlocking: true }],
]
const needsMaintainerReview = [...PACKAGES.flatMap((id) => (proofs[id]?.needsMaintainerReview ?? []).map((x) => nmrOf(id, x))), ...integrationReview].sort((a, b) => Number(b.mergeBlocking) - Number(a.mergeBlocking))

// Open contract changes: those reconcile-2 forwarded and those of waves 5 and 6 (no reconcile follows them). Each is
// checked against the tree, so an item applied since is reported as applied.
const has = (path, text) => existsSync(at(path)) && read(path).includes(text)
const VERIFY = [
  [/root-test-shards\.test\.mjs/, () => has("scripts/root-test-shards.test.mjs", "site/scripts/languages-docs.test.mjs"), `node --test scripts/root-test-shards.test.mjs exits ${shards.exit} (${shards.counts.fail} failing)`],
  [/templates\/lang\/tsconfig\.json/, () => /"experimental":\s*\[\s*"builtins"\s*\]/.test(read("templates/lang/tsconfig.json")), ""],
  [/^PACKAGE\.ts/, () => /"lang-kit-quality".*"lang-ontology"/.test(read("PACKAGE.ts")) && /"lang-kit-editor".*"lang-ontology"/.test(read("PACKAGE.ts")), ""],
  [/make-packages-fixture\.mjs/, () => has("scripts/release/make-packages-fixture.mjs", "templates/lang"), `node --test scripts/release/make-packages-archives.test.mjs exits ${archives.exit} (${archives.counts.fail} failing)`],
  [/create\.test\.mjs/, () => has("packages/create-vibelang/test/create.test.mjs", "--lang"), ""],
  [/starter-templates\.test\.ts/, () => has("docs/tools/starter-templates.test.ts", "templates/lang"), ""],
  [/durable-host\.test\.mjs/, () => has(".smithers/flows/test/durable-host.test.mjs", "convert-repo"), ""],
  [/flows\/host\.ts/, () => has(".smithers/flows/host.ts", "convert-repo"), ""],
  [/forms_table\.jsonl/, () => has("typescript/tsc/internal/vibelangmapper/forms_table.jsonl", "recordService"), ""],
]
const openContractChanges = ["reconcile-2", "scaffold", "convert-repo"].flatMap((id) => (proofs[id]?.contractChanges ?? []).map((c) => {
  const v = VERIFY.find(([r]) => r.test(c.path))
  const applied = v ? v[1]() : undefined
  return { from: id, wave: WAVE[id], path: c.path, change: c.change, why: c.why, blocking: !!c.blocking, state: applied === true ? "applied since (found in the tree)" : applied === false ? "open (checked: not in the tree)" : "open (a decision or a later split; nothing to check in the tree)", ...(v?.[2] ? { evidence: v[2] } : {}) }
})).sort((a, b) => Number(b.blocking) - Number(a.blocking))

// The contract changes handed to integration: each applied or rejected, with the reason.
const r2 = proofs["reconcile-2"]
const D = (from, change, disposition, reason) => ({ from, change, disposition, reason })
const contractDispositions = [
  D("foundation", "packages/lang-syntax split (amendment 5)", "already applied", "wave 0; reconcile-2 contractApplied; the lang-syntax suite runs first above"),
  D("foundation", "list lang-syntax wherever the kit packages are listed", "applied here", "the docs table has twelve rows (lang-syntax included), and the footprint and suite lists of this proof name all twelve packages"),
  D("foundation", "design 3 budget table: 35,000 bytes for each half of packages/lang", "accepted (reconcile-1)", `measured now: lang-syntax ${sourceBytes["packages/lang-syntax"]}, lang ${sourceBytes["packages/lang"]}; both under ${LIMIT}`),
  D("foundation", "design 6.1 scanner details", "accepted (reconcile-1)", "as implemented; the lang-syntax and lang suites pass"),
  D("foundation", "the word copied from fucorytweetlang in the tweet fixture", "rejected here", "packages/lang-cli/test/fixtures is outside integration's owned paths and the packages are private; kept under needsMaintainerReview (reconcile-2) for before lang-cli is published"),
  D("code-forms", "lang-cli cli-eth / cli-check tests, PrepareInput.noFiles, lowerOne", "already applied (reconcile-1)", "reconcile-1 contractApplied; the lang-cli suite passes above"),
  D("code-forms", "add eth-lang's chain form to the shared eth slice", "rejected (reconcile-2), kept rejected", "design 17 question 10 is the maintainer's; the gate already covers chain (part D: chain-only inputs equal)"),
  D("code-forms", "core-scan-single on lang-grammar and lang-skill files; cli-check acceptance 13", "already applied (reconcile-1, reconcile-2)", "the lang suite passes above"),
  D("ontology-runtime", "one parameter reader; enum checks for npm runtimes; diagnostic text; lazy single-flight; budget", "already applied (reconcile-1)", `the shared reader is \`parameters\` in packages/lang-syntax/src/scan.mjs${recon1Committed ? " (committed)" : ", which is an uncommitted working-tree change (needsMaintainerReview, merge-blocking)"}`),
  D("cli-dev", "lang-dev budget; explain quiet load", "already applied (reconcile-1)", `lang-dev is ${sourceBytes["packages/lang-dev"]} bytes`),
  D("grammars", "scan.mjs before() at index 0; budget; additive exports; registration", "already applied (reconcile-1)", `recon1-scan-line-start.test.mjs passes in the lang-syntax suite${recon1Committed ? " (committed)" : " (uncommitted, see needsMaintainerReview)"}`),
  D("skill", "build.mjs generator throw; additive d.mts; stamp; layout; budget", "already applied or accepted (reconcile-1)", `lang-skill is ${sourceBytes["packages/lang-skill"]} bytes`),
  D("context", "lang-agent context budget", "accepted (reconcile-1)", `lang-agent is ${sourceBytes["packages/lang-agent"]} bytes`),
  D("replay", "replay flags, driverPath export, fixture tsconfigs, replay.d.mts, budgets, runtime bytes", "already applied or accepted (reconcile-1)", "part A replays on both fixtures"),
  D("replay", "forms_table.jsonl lists the new Experimental.Test members", "rejected here", "needs Go and is outside integration's owned paths; open"),
  D("registry-site", "scripts/root-test-shards.test.mjs pinned list", "rejected here (outside owned paths)", `still open and blocking: ${shards.exit === 0 ? "the shard test now passes" : `node --test scripts/root-test-shards.test.mjs exits ${shards.exit} (${shards.counts.fail} failing)`}`),
  D("reconcile-1", "root-test-shards; templates/lang tsconfig; lang-cli near the limit; forms_table; lang-syntax ownership; chain form", "see openContractChanges", "templates/lang/tsconfig.json was applied by scaffold (verified); the rest is open or the maintainer's"),
  D("lsp", "map field keys to key tokens (design 7.2)", "rejected (reconcile-2), kept rejected", "it moves bad.tweet's TS2322 from 17:9 to 17:3 (acceptance 1, which part A asserts on the CLI)"),
  D("lsp", "lang-editor links lang-ontology; lang-editor budget", "already applied (reconcile-2)", `lang-editor is ${sourceBytes["packages/lang-editor"]} bytes`),
  D("health", "HealthFailure cause; checkMarkdown cause; footprint; eth fence wording", "already applied (reconcile-2) or the maintainer's", "the fence-wording question stays under needsMaintainerReview"),
  D("health", "skill fences.mjs reads VAR=value, continuations and indented fences", "rejected (reconcile-2), kept rejected", `lang-skill is ${sourceBytes["packages/lang-skill"]} of ${LIMIT} bytes; needs a split; open`),
  D("mcp", "@effect/platform-node peer; CheckOptions.names; footprint", "already applied (reconcile-2)", ""),
  D("mcp", "RunOptions noFiles and timeout", "rejected (reconcile-2), kept rejected", `lang-cli is ${sourceBytes["packages/lang-cli"]} of ${LIMIT} bytes`),
  D("pages", "budget; additive exports; bundle notes; footprint failure", "accepted (reconcile-2)", `footprint.mjs exits ${footprintRun.exit} now`),
  D("quality", "implements reported once; core-scan-single; ontology link; footprint; d.mts", "already applied (reconcile-2)", ""),
  D("reconcile-2", "root-test-shards; templates/lang tsconfig; PACKAGE.ts siblings; package splits; fences; forms_table; design 7.2", "rejected here (outside owned paths)", "listed in openContractChanges with what the tree shows now"),
  D("scaffold", "make-packages-fixture.mjs copies templates/lang (blocking)", "rejected here (outside owned paths)", `still open and blocking: node --test scripts/release/make-packages-archives.test.mjs exits ${archives.exit} (${archives.counts.fail} failing)`),
  D("scaffold", "create.test.mjs --help line; starter-templates.test.ts", "rejected here (outside owned paths)", "open"),
  D("convert-repo", "durable-host.test.mjs flow ids; host.ts names convert-repo", has(".smithers/flows/test/durable-host.test.mjs", "convert-repo") && has(".smithers/flows/host.ts", "convert-repo") ? "applied (by convert-repo)" : "rejected here (outside owned paths)", has(".smithers/flows/host.ts", "convert-repo") ? "convert-repo's proof runs the flow on the durable host and the durable-host suite" : "open; .smithers/flows/test and host.ts are not integration's"),
]
if (!r2?.contractApplied?.length) problems.push("reconcile-2's proof has no contractApplied list")

// ── 7. The report ───────────────────────────────────────────────────────────────────────────────────────────────
const commit = runCommand("git rev-parse HEAD", { echo: false }).stdout.trim()
const report = {
  id: ID, producedBy: "node scripts/lang-kit/proof/integration.mjs", commit,
  ok: problems.length === 0, problems,
  e2e: e2e ?? null,
  features,
  featureSummary: Object.fromEntries(features.map((f) => [f.feature, `${f.status}; tweet ${f.languages.tweet.state}, eth ${f.languages.eth.state}`])),
  languages: {
    tweet: e2e ? `end to end: ${e2e.summary["A/tweet"]?.ok}/${e2e.summary["A/tweet"]?.steps} part A steps, ${e2e.summary["B/tweet"]?.ok}/${e2e.summary["B/tweet"]?.steps} part B; real repository docs in part E` : "e2e not run",
    eth: e2e ? `end to end: ${e2e.summary["A/eth"]?.ok}/${e2e.summary["A/eth"]?.steps} part A steps, ${e2e.summary["B/eth"]?.ok}/${e2e.summary["B/eth"]?.steps} part B; eth-lang's lowerer and the gate in part D` : "e2e not run",
    demo: e2e ? `scaffolded: ${e2e.summary["C/demo"]?.ok}/${e2e.summary["C/demo"]?.steps} part C steps` : "e2e not run",
  },
  suites, footprint, commands,
  docs: { changeEntry: { path: ENTRY, provenance: entryProblems.length ? entryProblems : "clean" }, rows, generatedFresh: stale.length === 0, generatedChecked: fresh.map((f) => f.path), worktree },
  notRun, needsMaintainerReview, openContractChanges, contractDispositions,
}
writeArtifact(ID, "report.json", report)
writeProof(ID, {
  id: ID, features: TABLE.map(([f]) => f), commands,
  tests: { files: Object.values(footprint).reduce((n, f) => n + f.testFiles, 0), pass: Object.values(suites).reduce((n, s) => n + (s.pass ?? 0), 0), fail: Object.values(suites).reduce((n, s) => n + (s.fail ?? 0), 0), skipped: [] },
  sourceBytes,
  artifacts: ["report.json", "e2e.json", "health.real.before.json", "health.real.after.json", ...(e2e?.artifacts ?? []).map((a) => a.replace(/^artifacts\/lang-kit\/integration\//, ""))].filter((a, i, all) => all.indexOf(a) === i).map((a) => `artifacts/lang-kit/integration/${a}`).filter((a) => existsSync(at(a))),
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: features.map((f) => ({ feature: f.feature, status: f.status, reduced: f.reduced })),
  contractChanges: openContractChanges.filter((c) => !c.state.startsWith("applied")).map(({ path, change, why, blocking, from }) => ({ path, change, why: `${why} (from ${from})`, blocking })),
  needsMaintainerReview: integrationReview.map(({ path, what, mergeBlocking }) => ({ path, what, mergeBlocking })),
  notRun: notRun.filter((n) => n.from.startsWith("integration")).map(({ check, reason }) => ({ check, reason })),
})
process.stderr.write(`integration proof: ${features.map((f) => `${f.feature}:${f.status}`).join(" ")}; ${problems.length ? `${problems.length} problem(s):\n- ${problems.join("\n- ")}` : "no problems"}\n`)
process.exitCode = problems.length ? 1 : 0
