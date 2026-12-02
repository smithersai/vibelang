// Proof of the `registry-site` work package (design 14, feature 13; 15.2 rule 4): the vibelang.sh/languages page,
// its data in site/languages.json, ingestion from the `vibelang` field of a package.json, and the site wiring.
// Every result below comes from running the command or reading the file as it is now; nothing is assumed.
//
//   node scripts/lang-kit/proof/registry-site.mjs
//
// Writes artifacts/lang-kit/registry-site/{languages.mdx,languages.fixture.mdx,ingest.json,sidebar-regen.txt,
// tests.txt,registration.txt,proof.json}. Exits non-zero when a test fails, an artifact is missing, the sync changes
// a file under site/ that is neither this package's nor another wave-1 package's, or a validation command fails for
// any reason. (scripts/root-test-shards.test.mjs pins the release list; it names site/scripts/languages-docs.test.mjs,
// so the registration tests must pass outright.)
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ROOT, runCommand, runNodeTests, scrub as scrubPaths, writeArtifact, writeProof } from "./lib.mjs"

const ID = "registry-site"
// lib.mjs's scrub, plus any other scratch directory a test printed (artifacts hold repo-relative paths only).
const scrub = (text, extra = {}) => scrubPaths(text, extra).split(tmpdir()).join("<tmp>").replace(/(?:\/private)?\/var\/folders\/[^\s'")\]]*/g, "<tmp>")
const commands = [], problems = [], artifacts = [], notRun = [], contractChanges = []
const record = (r, extra = {}) => (commands.push({ command: scrub(r.command, { ...extra, [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const check = (ok, message) => { if (!ok) problems.push(message); return ok }
const read = (path) => readFileSync(join(ROOT, path), "utf8")
const tests = { files: 0, pass: 0, fail: 0, skipped: [] }
const count = (r, files) => {
  tests.files += files; tests.pass += r.counts.pass; tests.fail += r.counts.fail; tests.skipped.push(...r.counts.skipped)
  return r
}

// Paths this package owns (plan entry ownedPaths), and the site paths other wave-1 packages own (`vips`).
const OWNED = [
  /^site\/languages\.json$/, /^site\/scripts\/languages-(docs|markdown)(\.test)?\.mjs$/, /^site\/scripts\/fixtures\/(languages\/.*)?$/,
  /^site\/src\/pages\/languages\.mdx$/, /^site\/sidebar\.ts$/, /^site\/scripts\/sync-user-docs(\.test)?\.mjs$/,
  /^site\/scripts\/build-docs\.ts$/, /^site\/scripts\/llms\.test\.mjs$/, /^site\/vocs\.config\.ts$/, /^site\/package\.json$/,
]
// integration: the change entry it wrote in docs/user/src/setup/release-notes.md reaches the site copy through this sync.
const OTHERS = { vips: [/^site\/src\/pages\/proposals\.mdx$/, /^site\/src\/pages\/vips\/.*$/, /^site\/vips-sidebar\.ts$/], integration: [/^site\/src\/pages\/setup\/release-notes\.mdx$/] }
const owner = (path) => OWNED.some((r) => r.test(path)) ? ID : Object.entries(OTHERS).find(([, rs]) => rs.some((r) => r.test(path)))?.[0] ?? "unexpected"

// 1. The package's own tests.
const own = record(count(runNodeTests(["site/scripts/languages-docs.test.mjs", "site/scripts/languages-markdown.test.mjs"]), 2))
check(own.exit === 0 && own.counts.fail === 0 && own.counts.pass >= 15, `languages tests exited ${own.exit} (${own.counts.pass} pass, ${own.counts.fail} fail)`)
let testLog = `$ ${own.command}\nexit ${own.exit}\n${scrub(own.stdout + own.stderr)}\n`

// 2. The committed page matches its data.
const pageCheck = record(runCommand("node site/scripts/languages-docs.mjs --check"))
check(pageCheck.exit === 0, `languages-docs --check exited ${pageCheck.exit}: ${pageCheck.stderr.trim()}`)

// 3. The sidebar regeneration, and which files under site/ differ from HEAD afterwards.
const SYNCED = ["site/sidebar.ts", "site/src/pages"]
function hashes() {
  const out = new Map()
  const walk = (rel) => {
    const abs = join(ROOT, rel)
    if (!existsSync(abs)) return
    if (statSync(abs).isDirectory()) for (const name of readdirSync(abs).sort()) walk(`${rel}/${name}`)
    else out.set(rel, createHash("sha256").update(readFileSync(abs)).digest("hex"))
  }
  SYNCED.forEach(walk)
  return out
}
const before = hashes()
const sync = record(runCommand("(cd site && node scripts/sync-user-docs.mjs ../docs/user) && git status --porcelain site"))
check(sync.exit === 0, `the sidebar sync exited ${sync.exit}: ${sync.stderr.trim()}`)
const after = hashes()
const rewritten = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p)).sort()
const status = sync.stdout.split("\n").filter((l) => /^.. site\//.test(l)).map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3) }))
const classified = status.map((s) => ({ ...s, owner: owner(s.path) }))
for (const s of classified) check(s.owner !== "unexpected", `the sync left ${s.path} changed, which is not owned by ${ID} or a known wave-1 package`)
for (const p of rewritten) check(owner(p) === ID, `this sync run rewrote ${p}, which ${ID} does not own`)
const sidebarDiff = record(runCommand("git diff -- site/sidebar.ts"))
// The entry is in the file (committed, so the diff against HEAD may be empty).
check(/^\s+"text": "Languages",\n\s+"link": "\/languages"$/m.test(read("site/sidebar.ts")), "site/sidebar.ts has no Languages entry")
artifacts.push(writeArtifact(ID, "sidebar-regen.txt", [
  `$ ${sync.command}`, `exit ${sync.exit}`, scrub(sync.stdout + sync.stderr).trimEnd(), "",
  `Files under ${SYNCED.join(" and ")} whose content this run changed: ${rewritten.length ? rewritten.join(", ") : "none (the sync is idempotent; it was already run with the new SITE_SIDEBAR entry)"}`, "",
  "Every path under site/ that differs from HEAD after the sync, with its owner:",
  ...classified.map((s) => `  ${s.status.padEnd(2)} ${s.path}  [${s.owner}]`), "",
  `Paths of ${ID}: ${classified.filter((s) => s.owner === ID).length}; of other wave-1 packages: ${classified.filter((s) => s.owner !== ID && s.owner !== "unexpected").length}; unexpected: ${classified.filter((s) => s.owner === "unexpected").length}`, "",
  "$ git diff -- site/sidebar.ts", scrub(sidebarDiff.stdout).trimEnd(), "",
].join("\n")))

// 4. Existing site and docs tests this package changed or depends on.
for (const files of [["site/scripts/sync-user-docs.test.mjs"], ["site/scripts/proposal-markdown.test.mjs"], ["docs/tools/page-titles.test.mjs", "docs/tools/guide-structure.test.mjs", "docs/tools/check-public-provenance.test.mjs"]]) {
  const r = record(count(runNodeTests(files), files.length))
  testLog += `\n$ ${r.command}\nexit ${r.exit}\n${scrub(r.stdout + r.stderr)}\n`
  check(r.exit === 0 && r.counts.fail === 0 && r.counts.pass > 0, `${r.command} exited ${r.exit}`)
}
const llmsBun = record(runCommand("cd docs/tools && bun test llms.test.ts"))
const bunPass = Number(/^\s*(\d+) pass$/m.exec(llmsBun.stdout + llmsBun.stderr)?.[1] ?? 0), bunFail = Number(/^\s*(\d+) fail$/m.exec(llmsBun.stdout + llmsBun.stderr)?.[1] ?? 0)
tests.files += 1; tests.pass += bunPass; tests.fail += bunFail
testLog += `\n$ ${llmsBun.command}\nexit ${llmsBun.exit}\n${scrub(llmsBun.stdout + llmsBun.stderr)}\n`
check(llmsBun.exit === 0 && bunPass === 1, `docs/tools llms.test.ts exited ${llmsBun.exit}`)
artifacts.push(writeArtifact(ID, "tests.txt", testLog))

// 5. Public wording.
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
check(provenance.exit === 0, `check-public-provenance exited ${provenance.exit}: ${provenance.stderr.trim()}`)
check(/"site\/src\/pages\/languages\.mdx"/.test(read("docs/tools/check-public-provenance.mjs")), "the page is not a provenance source")

// 6. Registration: the runner test and the root shard test (whose pinned release list names the new test file).
const install = record(runCommand("cd docs/tools && bun install --frozen-lockfile"))
check(install.exit === 0, `docs/tools install exited ${install.exit}`)
const registration = record(runNodeTests(["scripts/test-runners.test.mjs", "scripts/root-test-shards.test.mjs"]))
const failingNames = [...new Set([...(registration.stdout + registration.stderr).matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]))]
const regLog = `$ ${registration.command}\nexit ${registration.exit}\nfailing: ${JSON.stringify(failingNames)}\n${scrub(registration.stdout + registration.stderr)}\n`
check(registration.exit === 0 && failingNames.length === 0, `registration tests exited ${registration.exit}: ${failingNames.join("; ")}`)
check(read("scripts/root-test-shards.test.mjs").includes('"site/scripts/languages-docs.test.mjs"'), "scripts/root-test-shards.test.mjs does not pin site/scripts/languages-docs.test.mjs")
artifacts.push(writeArtifact(ID, "registration.txt", regLog))

// 7. Ingestion evidence: real --add runs on scratch registries, and the links each entry resolves to.
const { entryLinks, linksToSource, renderLanguagesPage } = await import(pathToFileURL(join(ROOT, "site/scripts/languages-docs.mjs")).href)
const CASES = [
  { name: "tweet fixture (bare: no repository, not published; flagged example)", pkg: "packages/lang-cli/test/fixtures/tweet/package.json", flags: ["--example"] },
  { name: "eth slice (bare)", pkg: "packages/lang-cli/test/fixtures/eth/package.json", flags: [] },
  { name: "scaffold-shaped package (repository case)", pkg: "site/scripts/fixtures/languages/scaffold/package.json", flags: [] },
  { name: "scaffold-shaped package (published case; npm answers from site/scripts/fixtures/languages/npm.json)", pkg: "site/scripts/fixtures/languages/scaffold/package.json", flags: ["--published"], npm: "site/scripts/fixtures/languages/npm.json" },
  { name: "scaffold-shaped package marked published, which npm does not serve (rejected)", pkg: "site/scripts/fixtures/languages/scaffold/package.json", flags: ["--published"], npm: "<scratch>/empty-npm.json", expectExit: 1 },
  { name: "invalid field (rejected)", pkg: "site/scripts/fixtures/languages/invalid/package.json", flags: [], expectExit: 1 },
]
// Each link, and whether it opens the file's source rather than the page (an HTML file in a repository).
const annotated = (entry) => Object.fromEntries(Object.entries(entryLinks(entry)).map(([k, l]) => [k, linksToSource(entry, l.value) ? { ...l, opens: "source" } : l]))
const ingest = []
const scratch = mkdtempSync(join(tmpdir(), "vibelang-registry-site-"))
try {
  for (const [i, c] of CASES.entries()) {
    const registry = join(scratch, `r${i}.json`), page = join(scratch, `p${i}.mdx`)
    const npm = c.npm?.replace("<scratch>", scratch)
    if (npm?.startsWith(scratch)) writeFileSync(npm, "{}\n")
    const env = npm ? `VIBELANG_LANGUAGES_NPM_FILE=${npm} ` : ""
    const r = record(runCommand(`${env}node site/scripts/languages-docs.mjs --add ${c.pkg} ${c.flags.join(" ")} --registry ${registry} --page ${page}`.replace(/  +/g, " ")), { [scratch]: "<scratch>" })
    check(r.exit === (c.expectExit ?? 0), `--add ${c.pkg} exited ${r.exit}`)
    const entry = r.exit === 0 ? JSON.parse(readFileSync(registry, "utf8")).languages[0] : undefined
    ingest.push({
      case: c.name, command: scrub(r.command, { [scratch]: "<scratch>" }), exit: r.exit,
      ...(entry ? { entry, links: annotated(entry) } : { stderr: scrub(r.stderr, { [scratch]: "<scratch>" }).trim().split("\n") }),
    })
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
const links = (i) => ingest[i].links ?? {}
check(Object.values(links(0)).every((l) => l.href === null) && Object.keys(links(0)).length > 0, "the bare case resolved a link")
check(Object.values(links(2)).every((l) => l.href?.startsWith("https://github.com/example-org/demo-lang/blob/HEAD/lang/")), "the repository case did not resolve to blob URLs")
check(Object.values(links(3)).every((l) => l.href?.startsWith("https://unpkg.com/demo-lang@0.1.0/")), "the published case did not resolve to unpkg")
check(ingest[2].entry?.badge?.message === "passing", "the health badge was not snapshotted")
check(ingest[2].links?.explainer?.opens === "source" && ingest[2].links?.playground?.opens === "source", "the repository case's HTML links are not marked as source")
check(ingest[1].entry?.vibelang?.health === "generated/health.json", "the eth slice's field names no health file")
check(/npm has no demo-lang@0\.1\.0/.test(ingest[4].stderr?.join("\n") ?? ""), "a published claim npm does not serve was not rejected")

// The committed example entry: a built copy of the tweet fixture, ingested now, must equal site/languages.json's.
const example = record(runCommand("node scripts/lang-kit/languages-example.mjs --check"))
check(example.exit === 0, `languages-example --check exited ${example.exit}: ${(example.stdout + example.stderr).trim()}`)
const committedExample = JSON.parse(read("site/languages.json")).languages.find((e) => e.example)
check(["skill", "explainer", "playground", "mcp", "grammar"].every((k) => committedExample?.vibelang?.[k] !== undefined) && committedExample?.badge, "the committed example entry lacks the files a build derives or its badge")
const fixed = JSON.parse(read("site/scripts/fixtures/languages/registry.json"))
const httpsCase = fixed.languages.find((e) => e.package === "@acme/order-lang")
artifacts.push(writeArtifact(ID, "ingest.json", {
  cases: ingest,
  httpsCase: { note: "from site/scripts/fixtures/languages/registry.json: https values link as written; mcp.url is a link, mcp.command is code", package: httpsCase.package, links: annotated(httpsCase) },
}))

// 8. The rendered pages.
artifacts.push(writeArtifact(ID, "languages.mdx", read("site/src/pages/languages.mdx")))
artifacts.push(writeArtifact(ID, "languages.fixture.mdx", renderLanguagesPage(fixed)))

// 9. What cannot run here.
const siteModules = existsSync(join(ROOT, "site/node_modules"))
notRun.push(
  { check: "bun site/scripts/build-docs.ts (with or without --sources)", reason: "needs kernel facts from experiments/node_modules and rewrites site/src/pages/spec, which another package's sources feed; not run in the shared checkout. Its languages step (languages-docs.mjs --write, or --refresh in a site build) is covered by --check above and by the --refresh tests." },
  { check: "npm run test:llms (in site/)", reason: `needs a built site (site/dist/public)${siteModules ? "" : " and site/node_modules, which is not installed"}; its languages-markdown test is run directly above and llms.test.mjs is run against generated Markdown by docs/tools/llms.test.ts.` },
  { check: "the Vocs build (npm run build in site/), MDX compilation of languages.mdx, check-site", reason: "site/node_modules is not installed here and the build needs the full docs pipeline; the page is plain Markdown tables, lists and links with MDX characters escaped by docs-markdown.mjs." },
  { check: "deploy of vibelang.sh", reason: "deploys are out of scope for this work (no credentials, never deployed by agents)." },
  { check: "a refresh that changes an entry against the live npm registry", reason: "no published package has a vibelang field yet, so there is nothing for --refresh to read; it is tested against npm answer tables (site/scripts/fixtures/languages/npm.json and the tests' own), and the committed registry holds only the example entry, which --refresh never reads." },
  { check: "smthrs targets (release shard leaf for site/scripts/languages-docs.test.mjs, docs-site-sources)", reason: "smthrs is not installed on this machine." },
)

const needsMaintainerReview = [
  { path: "root-test-shards.ts", what: "Protected file: \"site/scripts/languages-docs.test.mjs\" added to releasePatterns, so the test gets a release leaf like sync-user-docs.test.mjs." },
  { path: "scripts/test-runners.test.mjs", what: "Two runs rows: languages-docs.test.mjs (root-test-shards.ts) and languages-markdown.test.mjs (site/package.json test:llms)." },
  { path: "site/package.json", what: "test:llms also runs scripts/languages-markdown.test.mjs (scripts/deploy-docs.sh runs test:llms)." },
  { path: "site/sidebar.ts", what: "Regenerated by sync-user-docs.mjs: a Languages entry after Proposals (generated file; its source SITE_SIDEBAR changed)." },
  { path: "site/vocs.config.ts", what: "topNav gains Languages (/languages) before GitHub." },
  { path: "site/src/pages/languages.mdx", what: "Public page listing only the tweet fixture as an example entry (ingested from a built copy by scripts/lang-kit/languages-example.mjs); which real languages go in first is open question 9." },
  { path: "scripts/root-test-shards.test.mjs", what: "The pinned release list of 'file leaves preserve the previous selectors as a disjoint union' names site/scripts/languages-docs.test.mjs (the contract change this package requested)." },
  { path: "site/scripts/build-docs.ts", what: "A site build (not --sources) runs languages-docs.mjs --refresh, which reads registry.npmjs.org and unpkg.com for each listed entry, the way the build already resolves the release from npm." },
  { path: "packages/lang-cli/test/fixtures/eth/package.json", what: "The eth slice's vibelang field names generated/health.json, as the tweet fixture's and the scaffold template's do." },
]

const proof = {
  id: ID, features: [13],
  commands, tests,
  sourceBytes: {},
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "not applicable: the page has no per-language behaviour; the tweet fixture's package.json is ingested in the tests and is the committed example entry",
    eth: "not applicable: the page has no per-language behaviour; the eth slice's package.json is ingested in the tests",
  },
  featureStatus: [{ feature: 13, status: "full", reduced: ["no published package has a vibelang field, so the page lists one example entry from a built copy of the tweet fixture, whose files are shown as paths (it is neither published nor in a repository with its generated files)", "the npm refresh and the --published check are tested against answer tables, not against a published language", "the site build, MDX compilation with the site's plugins and deploy were not run here, so nothing is live at vibelang.sh/languages"] }],
  contractChanges,
  needsMaintainerReview,
  notRun,
  validation: {
    registrationTests: { exit: registration.exit, failing: failingNames },
  },
  problems,
}
for (const a of ["languages.mdx", "ingest.json", "sidebar-regen.txt", "tests.txt", "registration.txt"]) check(existsSync(join(ROOT, "artifacts/lang-kit", ID, a)), `missing artifact ${a}`)
proof.problems = problems
writeProof(ID, proof)
process.stderr.write(problems.length ? `registry-site proof: ${problems.length} problems\n${problems.join("\n")}\n` : `registry-site proof: ok (${tests.pass} tests passed; ${contractChanges.length} contract changes)\n`)
process.exitCode = problems.length ? 1 : 0
