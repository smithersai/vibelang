// Proof of the `skill` work package (features 4, 5, 6; design 15.2 rule 4): runs the package's suite and the bin,
// generates the tweet fixture's SKILL.md, checks it and both authoring skills, exercises `skills get` / `skills list`
// against a fixture node_modules (including the exit-3 cases), and writes artifacts/lang-kit/skill/** from what ran.
// Exits non-zero when a test fails, an artifact is missing, packages/lang-skill is over 40 kB, or evidence is vacuous.
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { artifactDir, LIMIT, measureFootprint, ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "skill"
const BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const commands = [], problems = [], artifacts = [], notRun = []
const sha = (t) => createHash("sha256").update(t).digest("hex")
const record = (r, label) => (commands.push({ command: scrub(label ?? r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const skill = await import(join(ROOT, "packages/lang-skill/src/index.mjs"))
const cli = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const { countTokens } = await import(join(ROOT, "packages/lang-cli/src/tokens.mjs"))
const { scratchProject, tweetFixture } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
/** Runs the real bin in `cwd`; `label` is what the transcript shows. */
const vibeLang = (cwd, args, label) => record(runCommand(`node ${JSON.stringify(BIN)} ${args}`, { cwd, echo: true }), `vibe-lang ${args}${label ? `  (in ${label})` : ""}`)

// 1. Setup and the package's own suite.
const install = record(runCommand("sh scripts/lang-kit/install.sh"))
if (install.exit !== 0) problems.push("scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-skill/test/run.sh"))
const testFiles = readdirSync(join(ROOT, "packages/lang-skill/test")).filter((f) => f.endsWith(".test.mjs"))
const tests = { files: testFiles.length, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped }
if (suite.exit !== 0) problems.push(`packages/lang-skill/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
if (suite.counts.pass === 0) problems.push("the suite ran no test")
if (tests.skipped.length) problems.push(`the suite skipped ${tests.skipped.length} test(s)`)

// 2. The generated skill of the tweet fixture, through the bin, in a scratch copy (fixtures are never written).
const lang = scratchProject({ from: tweetFixture() })
const printed = vibeLang(lang.root, "skill", "a scratch copy of the tweet fixture")
const skillText = printed.stdout
if (printed.exit !== 0 || !skillText.startsWith("---\nname: tweet-fixture")) problems.push(`\`vibe-lang skill\` exited ${printed.exit}`)
artifacts.push(writeArtifact(ID, "SKILL.tweet.md", skillText))
const golden = readFileSync(join(ROOT, "packages/lang-skill/test/fixtures/skill/SKILL.tweet.md"), "utf8")
if (skillText !== golden) problems.push("the generated tweet skill differs from the committed golden")
const checkRun = vibeLang(lang.root, "skill --check --lint", "the same copy")
if (checkRun.exit !== 0) problems.push(`\`vibe-lang skill --check --lint\` exited ${checkRun.exit}`)
const loaded = await cli.loadLanguage({ cwd: lang.root })
const context = await cli.kitContext(loaded, { extensions: [] })
const generated = await skill.generateSkill(loaded, context)
const page = join(lang.root, ".vibelang", "proof-SKILL.md")
writeFileSync(page, generated.text)
const [report] = await skill.checkMarkdown(loaded, [page], { ...context, requireBlocks: true, budget: generated.budget })
const blocks = report.blocks.map((b) => ({ line: b.fence.line, language: b.fence.lang, directives: b.fence.directives, status: b.status, diagnostics: b.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text.split("\n")[0]}`) }))
const languageBlocks = blocks.filter((b) => b.language === "tweet")
// What the design's full layout (14, feature 4) would add on this fixture, measured, so the reductions say what they buy.
const sectionOf = (form) => generated.text.split(`### ${form}\n`)[1]?.split("\n## ")[0].split("\n### ")[0] ?? ""
const lowered = Object.entries(generated.examples).filter(([form]) => !sectionOf(form).includes("```vibe\n// lowered"))
const designLayout = {
  loweredBlockPerForm: Object.fromEntries(lowered.map(([form, e]) => [form, countTokens(`\n\n\`\`\`vibe\n// lowered\n${e.lowered}\n\`\`\``)])),
  dontPerRuleMessage: countTokens(loaded.language.rules.map((r) => `- Do not break ${r.code}: ${r.message}`).join("\n")),
  fullHashInStamp: countTokens(loaded.language.hash) - countTokens(loaded.language.hash.slice(0, 12)),
}
designLayout.total = generated.tokens + Object.values(designLayout.loweredBlockPerForm).reduce((a, b) => a + b, 0) + designLayout.dontPerRuleMessage + designLayout.fullHashInStamp
const skillReport = {
  language: "tweet-fixture", file: "generated/skills/tweet-fixture/SKILL.md (artifact: SKILL.tweet.md)", sha256: sha(skillText), bytes: Buffer.byteLength(skillText),
  tokens: generated.tokens, budget: generated.budget, underBudget: generated.tokens <= generated.budget, tokenizer: "js-tiktoken 1.0.21 o200k_base", sections: generated.sections,
  examples: Object.fromEntries(Object.entries(generated.examples).map(([form, e]) => [form, { file: e.file, name: e.name, references: e.names.filter((n) => n !== e.name), pinned: !!loaded.language.definition.skill?.examples?.[form] }])),
  warnings: generated.warnings, equalToGolden: skillText === golden, blocks, failures: report.failures,
  designLayout: { ...designLayout, note: `token cost of the design's full layout on this fixture: a lowered block for every form, a don't per rule message and the full hash bring it to ${designLayout.total} tokens (a field table adds more), over the 1,800-token budget design 5.3 fixes for it; D16 forbids trimming, so the generator uses the compact layout listed under reduced` },
  bin: { command: "vibe-lang skill --check --lint", exit: checkRun.exit, stdout: scrub(checkRun.stdout).trimEnd().split("\n") },
}
if (!skillReport.underBudget || report.failures.length || languageBlocks.length !== loaded.language.forms.length || !languageBlocks.every((b) => b.status === "ok")) problems.push("the generated skill is over budget, has a failing block, or lacks one checked example per form")
artifacts.push(writeArtifact(ID, "skill-report.json", skillReport))

// 3. The authoring skills: checked through the bin (`skill --check <files> --json`) in a scratch copy of each fixture
// language, so each language checks its own fences (and the `// lowered` block under them) and skips the other's; then
// codebase-to-language's step 2 run as written on its definition; then served by `skills get` / `skills list`.
const { ethFixture } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const paths = skill.authoringSkills(), eth = scratchProject({ from: ethFixture() })
const files = skill.AUTHORING.map((n) => JSON.stringify(paths[n])).join(" ")
const checks = {}
for (const [language, root] of [["tweet", lang.root], ["eth", eth.root]]) {
  const r = record(runCommand(`node ${JSON.stringify(BIN)} skill --check ${files} --lint --json`, { cwd: root }), `vibe-lang skill --check <both authoring skills> --lint --json  (in a scratch copy of the ${language} fixture)`)
  checks[language] = { exit: r.exit, report: r.exit <= 1 && r.stdout ? JSON.parse(r.stdout) : undefined, stderr: scrub(r.stderr) }
  if (r.exit !== 0 || !checks[language].report?.ok) problems.push(`\`vibe-lang skill --check\` on the authoring skills exited ${r.exit} in the ${language} fixture`)
}
eth.cleanup()
const of = (language, name) => checks[language].report?.files.find((f) => f.file.endsWith(`${name}/SKILL.md`))
// Step 2 of codebase-to-language says it ends with checks that pass: run its sh fence, line by line, on its definition.
const c2lText = skill.authoringSkill("codebase-to-language"), step2 = skill.extractFences(c2lText.split("\n## 2. ")[1].split("\n## 3. ")[0], "step-2")
const chatops = scratchProject({ files: { "package.json": JSON.stringify({ name: "chatops", type: "module", private: true, version: "0.0.1" }), "language.ts": step2.find((f) => f.info === "ts language.ts").text } })
const step2Runs = step2.find((f) => f.lang === "sh").text.split("\n").filter(Boolean).map((line) => {
  const r = record(runCommand(`node ${JSON.stringify(BIN)} ${line.replace(/^vibe-lang /, "")}`, { cwd: chatops.root }), `${line}  (codebase-to-language step 2, in a scratch project holding its chatops definition)`)
  return { command: line, exit: r.exit, ...(line.includes("health --json") && r.stdout ? { healthOk: JSON.parse(r.stdout).ok } : {}) }
})
chatops.cleanup()
if (step2Runs.some((r) => r.exit !== 0)) problems.push(`codebase-to-language step 2 does not pass as written: ${step2Runs.filter((r) => r.exit).map((r) => r.command).join(", ")}`)
const authoring = {
  checkedAgainst: { tweet: "tweet-fixture (a scratch copy)", eth: "eth-slice (a scratch copy)", how: "vibe-lang skill --check <files> --lint --json, through packages/lang-cli/bin/vibe-lang.mjs; a fence of the other fixture language, and the // lowered block under it, is skipped" },
  lintIds: { implemented: Object.keys(skill.LINTS), documented: [...new Set(skill.authoringSkill("write-language-skill").match(/\bSK\d\d\b/g))].sort() },
  codebaseToLanguageStep2: step2Runs, skills: {},
}
for (const name of skill.AUTHORING) {
  const get = vibeLang(ROOT, `skills get ${name}`, "the repository root"), json = vibeLang(ROOT, `skills get ${name} --json`, "the repository root")
  const parsed = json.exit === 0 ? JSON.parse(json.stdout) : undefined, byLanguage = {}
  for (const language of ["tweet", "eth"]) {
    const f = of(language, name)
    byLanguage[language] = f ? { tokens: f.tokens, failures: f.failures, lints: f.lints, blocks: f.blocks.map((b) => ({ line: b.line, language: b.lang, info: b.info, status: b.status })) } : { missing: true }
  }
  authoring.skills[name] = {
    path: `packages/lang-skill/skills/${name}/SKILL.md`, tokens: byLanguage.tweet.tokens, limit: 2500, check: byLanguage,
    skillsGet: { exit: get.exit, byteEqualToFile: get.stdout === skill.authoringSkill(name), bytes: Buffer.byteLength(get.stdout) },
    skillsGetJson: parsed ? { exit: json.exit, keys: Object.keys(parsed), kind: parsed.kind, tokens: parsed.tokens, path: scrub(parsed.path) } : { exit: json.exit, stderr: scrub(json.stderr) },
  }
  const bad = Object.values(byLanguage).some((c) => c.missing || c.tokens > 2500 || c.failures.length || c.lints.length || c.blocks.some((b) => !["ok", "expected-error", "skipped"].includes(b.status)))
  if (bad || get.exit !== 0 || get.stdout !== skill.authoringSkill(name)) problems.push(`authoring skill ${name} fails its checks or is not served byte for byte`)
}
// Each fixture language checks at least one fence of its own, a // lowered block among them, in codebase-to-language.
for (const language of ["tweet", "eth"]) {
  const blocks = authoring.skills["codebase-to-language"].check[language].blocks ?? [], at = blocks.findIndex((b) => b.language === language)
  if (at < 0 || blocks[at].status !== "ok" || blocks.slice(at + 1).find((b) => b.language === "vibe")?.status !== "ok") problems.push(`codebase-to-language has no ${language} fence with a // lowered block checked against the ${language} fixture`)
}
const list = vibeLang(ROOT, "skills list", "the repository root"), listJson = vibeLang(ROOT, "skills list --json", "the repository root")
authoring.skillsList = { exit: list.exit, stdout: scrub(list.stdout).trimEnd().split("\n"), json: listJson.exit === 0 ? JSON.parse(listJson.stdout).map((s) => ({ ...s, path: s.path && scrub(s.path) })) : { exit: listJson.exit } }
if (JSON.stringify(authoring.lintIds.implemented.slice().sort()) !== JSON.stringify(authoring.lintIds.documented)) problems.push("documented and implemented lint ids differ")
if (!skill.AUTHORING.every((n) => list.stdout.includes(n))) problems.push("`skills list` does not list both authoring skills")
artifacts.push(writeArtifact(ID, "authoring-skills.json", authoring))

// 4. `skills get` against a fixture node_modules: match, stale hash (exit 3), compiler out of range (exit 3), vibelang.
const transcript = []
const show = (r, cwdLabel, note = "") => {
  const out = r.stdout, lines = out.split("\n")
  transcript.push(`$ ${r.label}${cwdLabel ? `    # in ${cwdLabel}` : ""}${note ? `  # ${note}` : ""}`, `exit ${r.exit}`)
  if (out) transcript.push(lines.length > 8 ? [...lines.slice(0, 6), `... (stdout truncated in this transcript: ${Buffer.byteLength(out)} bytes, ${lines.length} lines, sha256 ${sha(out)})`].join("\n") : out.trimEnd())
  if (r.stderr) transcript.push(`[stderr]\n${scrub(r.stderr, { [consumer.root]: "<consumer>" }).trimEnd()}`)
  transcript.push("")
}
const run = (cwd, args) => ({ ...vibeLang(cwd, args, cwd === ROOT ? "the repository root" : "a consumer project"), label: `vibe-lang ${args}` })
const built = vibeLang(lang.root, "build", "the scratch copy of the tweet fixture")
if (built.exit !== 0) problems.push("`vibe-lang build` failed in the scratch tweet fixture")
// `skill --check` without files checks the committed skill: fresh after build, LK0402 after a hand edit.
const committedPath = join(lang.root, "generated/skills/tweet-fixture/SKILL.md"), committedText = readFileSync(committedPath, "utf8")
const committedOk = vibeLang(lang.root, "skill --check", "the built copy")
writeFileSync(committedPath, committedText.replace("## Enums", "## Enums (edited by hand)"))
const committedEdited = vibeLang(lang.root, "skill --check", "the built copy, after a hand edit of generated/skills/tweet-fixture/SKILL.md")
writeFileSync(committedPath, committedText)
skillReport.committedCheck = { fresh: { exit: committedOk.exit, stdout: scrub(committedOk.stdout).trimEnd().split("\n") }, handEdited: { exit: committedEdited.exit, stdout: scrub(committedEdited.stdout).trimEnd().split("\n") } }
writeArtifact(ID, "skill-report.json", skillReport)
if (committedOk.exit !== 0 || committedEdited.exit !== 1 || !/LK0402/.test(committedEdited.stdout)) problems.push("`skill --check` does not check the committed skill (fresh must pass, a hand edit must fail with LK0402)")
const consumer = scratchProject({ files: { "package.json": JSON.stringify({ name: "consumer", private: true, type: "module" }) } })
const installed = join(consumer.root, "node_modules", "tweet-fixture")
cpSync(lang.root, installed, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(".vibelang") })
const installedSkill = readFileSync(join(installed, "generated/skills/tweet-fixture/SKILL.md"), "utf8")
transcript.push("# skills get, run with the real bin (packages/lang-cli/bin/vibe-lang.mjs) in a consumer project whose", "# node_modules/tweet-fixture is the tweet fixture after `vibe-lang build` (its SKILL.md, language.json and registry field).", "")
const ok = run(consumer.root, "skills get tweet-fixture")
show(ok, "<consumer>", `byte-equal to node_modules/tweet-fixture/generated/skills/tweet-fixture/SKILL.md: ${ok.stdout === installedSkill}`)
const okJson = run(consumer.root, "skills get tweet-fixture --json")
const okParsed = JSON.parse(okJson.stdout)
show({ ...okJson, stdout: JSON.stringify({ ...okParsed, path: scrub(okParsed.path, { [consumer.root]: "<consumer>" }), text: `<${Buffer.byteLength(okParsed.text)} bytes, sha256 ${sha(okParsed.text)}>` }, null, 2) }, "<consumer>")
const languageJson = join(installed, "generated/language.json"), pristine = readFileSync(languageJson, "utf8")
writeFileSync(languageJson, JSON.stringify({ ...JSON.parse(pristine), hash: "0".repeat(64) }, null, 2) + "\n")
const stale = run(consumer.root, "skills get tweet-fixture")
show(stale, "<consumer>", "after setting generated/language.json's hash to 64 zeros")
const allowed = run(consumer.root, "skills get tweet-fixture --allow-mismatch")
show(allowed, "<consumer>", "the same stale hash")
writeFileSync(languageJson, pristine)
const manifestPath = join(installed, "package.json"), manifest = readFileSync(manifestPath, "utf8")
writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(manifest), vibelang: { ...JSON.parse(manifest).vibelang, compiler: "^0.0.14" } }, null, 2) + "\n")
const range = run(consumer.root, "skills get tweet-fixture")
show(range, "<consumer>", "after setting the registry field's compiler range to ^0.0.14")
writeFileSync(manifestPath, manifest)
// A hand edit that leaves the stamp intact: the stamp's text digest no longer matches (feature 6 audit).
const installedSkillPath = join(installed, "generated/skills/tweet-fixture/SKILL.md")
writeFileSync(installedSkillPath, installedSkill + "\n- Always use hashtags.\n")
const edited = run(consumer.root, "skills get tweet-fixture")
show(edited, "<consumer>", "after appending a line to the installed SKILL.md, its stamp left intact")
const editedAllowed = run(consumer.root, "skills get tweet-fixture --allow-mismatch")
show({ ...editedAllowed, stdout: `<${Buffer.byteLength(editedAllowed.stdout)} bytes: the edited file${editedAllowed.stdout === installedSkill + "\n- Always use hashtags.\n" ? "" : " NOT"}>\n` }, "<consumer>", "the same edit")
writeFileSync(installedSkillPath, installedSkill)
const vibelangPkg = createRequire(join(consumer.root, "package.json")).resolve("vibelang/package.json")
const vibelangSkill = readFileSync(join(dirname(vibelangPkg), "skills/vibelang/SKILL.md"), "utf8")
const compilerSkill = run(consumer.root, "skills get vibelang")
show(compilerSkill, "<consumer>", `byte-equal to node_modules/vibelang/skills/vibelang/SKILL.md (vibelang ${JSON.parse(readFileSync(vibelangPkg, "utf8")).version}): ${compilerSkill.stdout === vibelangSkill}`)
const listed = run(consumer.root, "skills list")
show(listed, "<consumer>")
const unknown = run(consumer.root, "skills get nope")
show(unknown, "<consumer>")
// A directory with no vibelang installed: the kit never falls back to the vibelang it depends on itself.
const bare = realpathSync(mkdtempSync(join(tmpdir(), "skill-proof-bare-")))
transcript.push("# The same bin in an empty directory (no package.json, no node_modules).", "")
const bareGet = { ...vibeLang(bare, "skills get vibelang", "an empty directory"), label: "vibe-lang skills get vibelang" }
show({ ...bareGet, stderr: bareGet.stderr.replaceAll(bare, "<empty>") }, "<empty>")
const bareList = { ...vibeLang(bare, "skills list", "an empty directory"), label: "vibe-lang skills list" }
show(bareList, "<empty>")
rmSync(bare, { recursive: true, force: true })
artifacts.push(writeArtifact(ID, "skills-get.txt", scrub(transcript.join("\n"), { [consumer.root]: "<consumer>", [lang.root]: "<language>" })))
const expect = [[ok, 0, ok.stdout === installedSkill], [stale, 3, /error LK0403/.test(stale.stderr)], [allowed, 0, allowed.stdout === installedSkill && /warning LK0403/.test(allowed.stderr)], [range, 3, /outside the language's compiler range \^0\.0\.14/.test(range.stderr)], [compilerSkill, 0, compilerSkill.stdout === vibelangSkill], [unknown, 2, true],
  [edited, 3, /error LK0403: .*the skill's text differs from the digest in its stamp/.test(edited.stderr)], [editedAllowed, 0, /warning LK0403/.test(editedAllowed.stderr)],
  [bareGet, 2, /the vibelang package is not installed in/.test(bareGet.stderr)], [bareList, 0, !/^vibelang /m.test(bareList.stdout)]]
for (const [r, code, extra] of expect) if (r.exit !== code || !extra) problems.push(`\`${r.label}\` exited ${r.exit} (expected ${code}) or printed the wrong text`)
consumer.cleanup()
lang.cleanup()

// 5. The validation commands of the plan, and the footprint.
const c2l = record(runCommand(`node packages/lang-cli/bin/vibe-lang.mjs skills get codebase-to-language`))
if (c2l.exit !== 0 || c2l.stdout !== skill.authoringSkill("codebase-to-language")) problems.push("`vibe-lang skills get codebase-to-language` from the repository root failed or differs from the file")
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const sourceBytes = { "packages/lang-skill": measureFootprint()["packages/lang-skill"] }
if (sourceBytes["packages/lang-skill"] > LIMIT) problems.push(`packages/lang-skill is ${sourceBytes["packages/lang-skill"]} bytes, over ${LIMIT}`)
const others = scrub(footprint.stdout).split("\n").filter((l) => l.includes("OVER") && !l.includes("lang-skill "))
if (footprint.exit !== 0 && others.length) notRun.push({ check: "node scripts/lang-kit/footprint.mjs exit 0", reason: `it exits ${footprint.exit} because of package(s) this work package does not own (other wave-1 work in progress): ${others.map((l) => l.trim().replace(/\s+/g, " ")).join("; ")}. packages/lang-skill measures ${sourceBytes["packages/lang-skill"]} bytes, under ${LIMIT}.` })
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenance.exit !== 0) problems.push("docs/tools/check-public-provenance.mjs failed (packages/lang-skill/README.md is a repository page)")
for (const a of ["SKILL.tweet.md", "skill-report.json", "authoring-skills.json", "skills-get.txt"]) if (!existsSync(join(artifactDir(ID), a))) problems.push(`artifact ${a} is missing`)

// 6. The proof.
const proof = {
  id: ID, features: [4, 5, 6], commands, tests, sourceBytes, limit: LIMIT, budget: { "packages/lang-skill": 26000 },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "deferred: reconcile-1 (the eth slice's SKILL, its Literals section examples and `skills get eth-slice` need the island parser code-forms adds in the same wave)" },
  featureStatus: [
    { feature: 4, status: "full", reduced: [`one record example per language shows its lowering (every record form lowers the same way); the other record examples are shown and checked without a lowered block, so the tweet fixture fits its 1,800-token budget (the design's full layout measures at least ${designLayout.total} tokens there: skill-report.json designLayout)`, "rules are listed once, in ## Rules; ## Don'ts holds the derived and declared don'ts", "fields are a bullet list (key, type, list/repeatable, required or default, then the field's doc when the definition has one), not the field table with a doc column; the tweet fixture's fields have no docs, so its skill shows none", "the eth slice's skill is reconcile-1's half"] },
    { feature: 5, status: "full", languages: { tweet: "covered", eth: "covered" }, evidence: "skill/authoring-skills.json: both skills pass `vibe-lang skill --check --lint --json` in the tweet fixture and in the eth slice, each checking its own fences (codebase-to-language has one with a // lowered block in each)", reduced: [] },
    { feature: 6, status: "prototype", reduced: ["the kit's `vibe-lang skills get`; the `vibe skills get` spelling is the launcher package's (wave 3)"] },
  ],
  contractChanges: [
    { path: "packages/lang-skill (budget, design 4.1)", change: `vibelang-lang-skill measures ${sourceBytes["packages/lang-skill"]} bytes against its 26,000-byte budget (skill/** 22 kB, ext.mjs 4 kB), under the 40,000-byte limit. Message and prose templates are already in src/skill/text.json (data). If reconcile-1 needs room for the eth half, src/skill/get.mjs (skills get/list and the semver ranges, about 5 kB) can move to its own package or to lang-cli.`, why: "The fence checker (language, vibe, lowered, shell and language.ts blocks), harvesting, rendering, lints and skills get together need more than the planned 26 kB.", blocking: false },
    { path: "packages/lang-cli/src/build.mjs (design 10.2 build)", change: "Catch a generator's thrown error in the `build` command and exit 1 with the message (the skill generator prints LK0503 with its per-section table to stderr and throws when over budget); today the throw escapes main and the bin exits with an uncaught stack.", why: "Over budget must fail `build` (D16); a thrown Error is the only failure channel the Generator interface has.", blocking: false },
    { path: "packages/lang-skill/index.d.mts (design 10.7, additive)", change: "Fence.info; Example.names, Example.blocks, Example.filled; generateSkill's result adds examples, warnings, diagnostics; renderSection's context adds an optional literals; new exports synopsis, commandProblems, literalExamples, AUTHORING, LINTS, lintPage, skillList, getSkill, satisfies.", why: "The ext, the proof and the health/mcp/pages packages of wave 3 need them; no foundation signature changed.", blocking: false },
    { path: "design 14 feature 4 (stamp)", change: "The stamp carries the first 12 hex characters of the definition hash (hash:<12 hex>), and `skills get` compares it as a prefix of the installed generated/language.json hash.", why: "The full 64-character hash costs about 30 tokens of the tweet fixture's 1,800-token budget; 12 characters are what the sibling footers already use.", blocking: false },
    { path: "design 14 features 4 and 6 (stamp text digest, additive)", change: "The stamp ends with text:<12 hex>, the sha256 of the page without its stamp; `skills get <lang>` exits 3 with LK0403 when the page no longer matches it (a hand edit with the stamp left intact), or when the stamp has no digest. skillStamp returns it as `text`. To pay for its tokens, the skill's top notice no longer repeats the definition hash the stamp carries (`<!-- Generated by vibe-lang build from language.ts. Do not edit. -->`); other generated files keep the full notice.", why: "Feature 6 audit: the definition hash and compiler range alone let a hand-edited SKILL.md be served as version-matched with exit 0. The fucorytweetlang definition (design 5.3) has a budget of 1,800 tokens and its skill on the real examples was within 6 of it.", blocking: false },
    { path: "design 14 feature 6 (`skills get vibelang` source)", change: "The kit resolves `vibelang` only from the working directory (and, for a language's compiler range, from the language's own directory); it no longer falls back to the vibelang the kit depends on. With none installed, `skills get vibelang` exits 2 naming the directory, `skills list` leaves vibelang out, and a language with a compiler range gets LK0403.", why: "Feature 6 audit: the fallback served the kit's own copy with no sign that it did not come from the working directory, which the design names as the source.", blocking: false },
    { path: "packages/lang-cli/src/command-table.json (`skill` row, design 11.2, additive)", change: "`skill` gains `--json`: plain `skill --json` prints { tokens, budget, sections, text }; with --check and/or --lint it prints { ok, files: [{ file, stale?, tokens, blocks: [{ line, lang, info, status, diagnostics }], failures, lints }] } and keeps the exit code. Applied (feature 5 audit); lang-cli's section-11.2 flag test lists it.", why: "So the authoring skills' block statuses in authoring-skills.json come from a command a user can run, not from a test harness.", blocking: false },
    { path: "packages/lang/src/registry.mjs (design 10.1, additive)", change: "`satisfies(version, range)` moved from vibelang-lang-skill's get.mjs to vibelang-lang (exported, declared in index.d.mts); vibelang-lang-skill re-exports it unchanged.", why: "vibelang-lang-skill was at 39,977 of 40,000 bytes; the move frees the room the --json mode and the foreign-language // lowered rule need (design 3 item 5: move or split, never cut).", blocking: false },
    { path: "packages/lang-cli/src/command-table.json (`skill` row usage)", change: "None needed: `skill --check [files...]` is parsed as the boolean --check plus positional files, which is how the ext reads it.", why: "Recorded so reconcile-1 does not look for a string flag.", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun: [
    ...notRun,
    { check: "eth half of features 4 and 6: generateSkill on the eth slice, `skill --check` on it, `skills get eth-slice`", reason: "deferred to reconcile-1 (design 15.2 rule 7): code-forms adds the island parser in the same wave; the authoring skills' eth fences (feature 5) are checked here, in section 3" },
    { check: "whether an agent following an authoring skill produces a working language", reason: "needs a live model or agent run; the convert-repo flow's DraftOntology and PortSlice agents are scripted in its tests" },
    { check: "`vibe-lang skills get <authoring skill>` for users outside this checkout", reason: "the skills ship in the private, unpublished vibelang-lang-skill package; publishing is Will's decision" },
    { check: "`vibe skills get vibelang` through the launcher", reason: "package launcher (wave 3); this package tests the kit's `vibe-lang skills get vibelang` against the installed vibelang 0.0.15" },
    { check: "whether an agent writes better source with the generated skill than without it", reason: "needs a live model run; no evaluation of skill quality ran" },
    { check: "smthrs target lang-kit-skill", reason: "smthrs is not installed; packages/lang-skill/test/run.sh, which the target runs, ran directly" },
  ],
  codeForms: "specified, verified by reconcile-1",
  problems,
}
writeProof(ID, proof)
console.log(`skill proof: ${tests.pass} passed, ${tests.fail} failed across ${tests.files} test files; ${problems.length ? `${problems.length} problem(s):\n- ${problems.join("\n- ")}` : "no problems"}`)
process.exitCode = problems.length ? 1 : 0
