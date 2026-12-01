// Proof of the `vips` work package (design 14, feature 3; 15.2 rule 4): the two RFP drafts, their README rows, the
// proposals page and the generated VIP pages. Everything below is checked by running or reading the files as they are
// now; nothing is assumed. Exits non-zero when a validation command fails, a draft or page does not have the shape the
// design asks for, or an owned generated page differs from what the site's generator produces.
//
//   node scripts/lang-kit/proof/vips.mjs            # also regenerates the site sources in a scratch copy
//   node scripts/lang-kit/proof/vips.mjs --no-build # skips that copy (recorded under notRun)
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "vips"
const DATE = "2026-11-30"
const commands = [], problems = [], artifacts = [], notRun = [], needsMaintainerReview = []
const record = (r, extra = {}) => (commands.push({ command: scrub(r.command, { ...extra, [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const read = (path) => readFileSync(join(ROOT, path), "utf8")
const check = (ok, message) => { if (!ok) problems.push(message); return ok }

const DRAFTS = {
  76: { file: "docs/design/vips/0076-custom-loaders-open.md", title: "Custom loaders", anchor: "custom-loaders", heading: "Custom loaders" },
  77: { file: "docs/design/vips/0077-compile-time-evaluation-open.md", title: "Compile-time evaluation", anchor: "compile-time-evaluation", heading: "Compile-time evaluation" },
}
const SKELETON = ["Existing rules to reconcile", "The case that exposed it", "Requirements to evaluate", "Candidate models (to design and compare; none decided)", "Open questions", "What this changes"]
const OWNED_GENERATED = (path) => path === "site/vips-sidebar.ts" || path.startsWith("site/src/pages/vips/")

// 1. The validation commands of the plan entry, with their output.
const page = record(runNodeTests(["docs/tools/proposals-page.test.mjs"]))
artifacts.push(writeArtifact(ID, "proposals-page.txt", scrub(page.stdout + page.stderr)))
check(page.exit === 0 && page.counts.fail === 0 && page.counts.pass > 0, `node --test docs/tools/proposals-page.test.mjs exited ${page.exit}`)
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
artifacts.push(writeArtifact(ID, "provenance.txt", scrub(provenance.stdout + provenance.stderr)))
check(provenance.exit === 0, `node docs/tools/check-public-provenance.mjs exited ${provenance.exit}`)
const sync = record(runNodeTests(["site/scripts/sync-spec-docs.test.mjs"]))
artifacts.push(writeArtifact(ID, "sync-spec-docs-test.txt", scrub(sync.stdout + sync.stderr)))
check(sync.exit === 0 && sync.counts.fail === 0 && sync.counts.pass > 0, `node --test site/scripts/sync-spec-docs.test.mjs exited ${sync.exit}`)

// 2. The drafts follow the VIP-54 skeleton: an RFP status, no "Will's words", "Nothing until accepted."
const drafts = {}
for (const [n, d] of Object.entries(DRAFTS)) {
  const ok = check(existsSync(join(ROOT, d.file)), `${d.file} is missing`)
  const text = ok ? read(d.file) : ""
  const h2 = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1])
  const status = /^\*\*Status:\*\* (.*)$/m.exec(text)?.[1] ?? ""
  const changes = text.split("## What this changes\n\n")[1] ?? ""
  const shape = {
    title: text.match(/^# (.+)$/m)?.[1] ?? null,
    status: status.slice(0, 80),
    rfp: status.startsWith(`RFP (request for proposal), ${DATE}.`) && status.includes("changes no compiler behavior until a concrete proposal is accepted"),
    provisionalNumber: status.includes(`the number ${n} is provisional`),
    oneSentence: /^\*\*One sentence\.\*\* /m.test(text),
    oneParagraph: /^\*\*One paragraph\.\*\* /m.test(text),
    headings: h2,
    skeletonInOrder: SKELETON.every((h, i) => h2.indexOf(h) >= 0 && (i === 0 || h2.indexOf(h) > h2.indexOf(SKELETON[i - 1]))),
    willsWords: /^## Will's words/m.test(text),
    nothingUntilAccepted: changes.startsWith("Nothing until accepted."),
  }
  check(shape.title === `VIP-${n}: ${d.title} (RFP)`, `${d.file}: title is "${shape.title}"`)
  for (const k of ["rfp", "provisionalNumber", "oneSentence", "oneParagraph", "skeletonInOrder", "nothingUntilAccepted"]) check(shape[k], `${d.file}: ${k} does not hold`)
  check(!shape.willsWords, `${d.file}: has a Will's words section`)
  drafts[n] = { file: d.file, ...shape }
}
// What each draft must say (plan entry, deliverable 1).
const loader = existsSync(join(ROOT, DRAFTS[76].file)) ? read(DRAFTS[76].file) : ""
const comptime = existsSync(join(ROOT, DRAFTS[77].file)) ? read(DRAFTS[77].file) : ""
const says = {
  loaderContract: loader.includes("`{ text, extension, mappings, diagnostics, inputs }`"),
  loaderTsProjection: loader.includes("`vibelang --ts-projection`"),
  loaderCompilerService: /injected `Compiler` service/.test(loader) && loader.includes("that service made generic"),
  loaderLineOffsetAndPrefix: loader.includes("line offset and the prefix width"),
  loaderSiblings: loader.includes("x.tweet.vibe"),
  comptimeStandIns: /literal and statement rewriters/.test(comptime) && /three-valued/.test(comptime),
  comptimeLimits: /^## What the stand-ins cannot do$/m.test(comptime),
  bothDraftOnly: [loader, comptime].every((t) => t.includes("this draft neither accepts a model nor changes any existing rule")),
}
for (const [k, v] of Object.entries(says)) check(v, `draft content: ${k} does not hold`)

// 3. README: the two rows under "## Open", and the two items gone from the catch-all row.
const readme = read("docs/design/vips/README.md")
const open = readme.split("\n## Open\n")[1]?.split("\n## ")[0] ?? ""
const rows = {
  76: `| [76](0076-custom-loaders-open.md) | Custom loaders | RFP ${DATE} |`,
  77: `| [77](0077-compile-time-evaluation-open.md) | Compile-time evaluation | RFP ${DATE} |`,
}
for (const [n, row] of Object.entries(rows)) check(open.split("\n").includes(row) && readme.split(row).length === 2, `README: the VIP-${n} row is not under ## Open exactly once`)
const catchAll = open.split("\n").find((line) => line.startsWith("| — |")) ?? ""
const catchAllAnchors = [...catchAll.matchAll(/proposals\.mdx#([a-z0-9-]+)/g)].map((m) => m[1])
check(catchAll !== "", "README: the catch-all row under ## Open is missing")
for (const d of Object.values(DRAFTS)) check(!catchAllAnchors.includes(d.anchor), `README: the catch-all row still lists #${d.anchor}`)

// 4. The proposals page: the two sections sit under "## Proposed as VIPs" with unchanged headings, link their drafts,
//    and the summary rows cite the VIPs.
const proposals = read("site/src/pages/proposals.mdx")
const under = {}
let h2 = null
for (const line of proposals.split("\n")) {
  const two = /^## (.+)$/.exec(line), three = /^### (.+)$/.exec(line)
  if (two) h2 = two[1]
  else if (three) (under[three[1]] ??= []).push(h2)
}
const section = (heading) => proposals.split(`\n### ${heading}\n`)[1]?.split(/\n#{2,3} /)[0] ?? ""
const summaryRow = (anchor) => proposals.split("\n").find((line) => line.startsWith(`| [`) && line.includes(`](#${anchor})`)) ?? ""
const proposalsPage = {}
for (const [n, d] of Object.entries(DRAFTS)) {
  const slug = d.file.split("/").at(-1).replace(/\.md$/, "")
  const entry = {
    heading: `### ${d.heading}`,
    sitsUnder: under[d.heading] ?? [],
    linksDraft: section(d.heading).includes(`(/vips/${slug})`),
    summaryRow: summaryRow(d.anchor),
  }
  check(entry.sitsUnder.length === 1 && entry.sitsUnder[0] === "Proposed as VIPs", `proposals.mdx: ### ${d.heading} sits under ${JSON.stringify(entry.sitsUnder)}`)
  check(entry.linksDraft, `proposals.mdx: ### ${d.heading} does not link /vips/${slug}`)
  check(entry.summaryRow.includes(`| VIP-${n} asks for `), `proposals.mdx: the summary row of #${d.anchor} does not cite VIP-${n}`)
  proposalsPage[n] = entry
}
check(!/^### (?:Compile-time evaluation|Custom loaders)$/m.test(proposals.split("\n## No VIP yet\n")[1]?.split("\n## ")[0] ?? ""), "proposals.mdx: a moved section is still under ## No VIP yet")

// 5. Generated pages. (a) The site's own VIP generator, run into a temporary directory and compared byte for byte
//    with the committed site/src/pages/vips/** and site/vips-sidebar.ts.
const { loadVips } = await import(pathToFileURL(join(ROOT, "site/scripts/vip-docs.mjs")).href)
const vips = loadVips(join(ROOT, "docs"))
const sidebarText = `// Generated by scripts/sync-spec-docs.mjs from docs/design/vips. Do not edit.\nimport type { Config } from 'vocs/config'\n\nexport const vipsSidebar = ${JSON.stringify([vips.sidebar], null, 2)} satisfies Config['sidebar']\n`
const sidebarSource = read("site/scripts/sync-spec-docs.mjs")
check(sidebarSource.includes("`// Generated by scripts/sync-spec-docs.mjs from docs/design/vips. Do not edit.\\nimport type { Config } from 'vocs/config'\\n\\nexport const vipsSidebar = ${JSON.stringify([vips.sidebar], null, 2)} satisfies Config['sidebar']\\n`"), "the sidebar template in sync-spec-docs.mjs changed; update this proof")
const committed = readdirSync(join(ROOT, "site/src/pages/vips")).sort()
const generatorDiff = [
  ...[...vips.pages.keys()].filter((f) => !committed.includes(f)).map((f) => `missing: site/src/pages/vips/${f}`),
  ...committed.filter((f) => !vips.pages.has(f)).map((f) => `stale: site/src/pages/vips/${f}`),
  ...[...vips.pages].filter(([f, body]) => committed.includes(f) && read(`site/src/pages/vips/${f}`) !== body).map(([f]) => `differs: site/src/pages/vips/${f}`),
  ...(read("site/vips-sidebar.ts") === sidebarText ? [] : ["differs: site/vips-sidebar.ts"]),
]
check(generatorDiff.length === 0, `generated VIP pages differ from site/scripts/vip-docs.mjs: ${generatorDiff.join(", ")}`)
const generated = {
  vipGenerator: { pages: vips.pages.size, compared: "site/src/pages/vips/** and site/vips-sidebar.ts", differences: generatorDiff },
  draftPages: ["site/src/pages/vips/0076-custom-loaders-open.mdx", "site/src/pages/vips/0077-compile-time-evaluation-open.mdx"].filter((p) => existsSync(join(ROOT, p))),
}

// (b) The command the docs-site-sources target compares against, `bun site/scripts/build-docs.ts --sources`, run in a
//     scratch copy of the checkout (it rewrites every generated page, which other work in this checkout owns). The copy
//     gets its own installs of experiments/ and packages/runtime/ (the kernel law suite needs them); nothing is
//     installed in the checkout.
let fullBuild = { ran: false }
if (process.argv.includes("--no-build")) {
  notRun.push({ check: "bun site/scripts/build-docs.ts --sources (scratch copy)", reason: "skipped with --no-build" })
} else {
  const scratch = mkdtempSync(join(tmpdir(), "vibe-lang-vips-"))
  const copy = join(scratch, "repo"), real = join(realpathSync(scratch), "repo")
  // Bun prints real paths (/private/var/... on macOS), so both spellings are replaced.
  const label = { [real]: "<copy>", [copy]: "<copy>", [realpathSync(scratch)]: "<scratch>", [scratch]: "<scratch>" }
  try {
    const steps = [
      `rsync -a --exclude node_modules --exclude /typescript --exclude /.git --exclude /.cache --exclude /artifacts '${ROOT}/' '${copy}/'`,
      `ln -s '${ROOT}/typescript' '${copy}/typescript'`,
      `ln -s '${ROOT}/docs/tools/node_modules' '${copy}/docs/tools/node_modules'`,
      `cd '${copy}/experiments' && bun install --frozen-lockfile`,
      `cd '${copy}/packages/runtime' && bun install --frozen-lockfile`,
    ]
    let failed
    for (const step of steps) {
      const r = record(runCommand(step), label)
      if (r.exit !== 0) { failed = `${scrub(step, label)} exited ${r.exit}: ${scrub(r.stderr.trim(), label).slice(-400)}`; break }
    }
    if (!failed) {
      // The build first runs the kernel law suite in experiments/, which includes host measurements (F9 measures the
      // recursion depth the host allows) that can fail on a loaded machine. A failed attempt is kept and recorded, and
      // the build is tried once more; both attempts appear in `commands` and in the log.
      const attempts = [], logs = []
      let build
      for (let i = 0; i < 2 && (build === undefined || build.exit !== 0); i++) {
        build = record(runCommand("bun site/scripts/build-docs.ts --sources", { cwd: copy }), label)
        logs.push(`== attempt ${i + 1}: bun site/scripts/build-docs.ts --sources -> exit ${build.exit}\n${build.stdout}${build.stderr}`)
        attempts.push({ attempt: i + 1, exit: build.exit, failedTests: [...(build.stdout + build.stderr).matchAll(/^\(fail\) (.*?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]) })
      }
      artifacts.push(writeArtifact(ID, "build-docs-sources.txt", scrub(logs.join("\n"), label)))
      fullBuild = { attempts }
      if (build.exit !== 0) failed = `bun site/scripts/build-docs.ts --sources exited ${build.exit} on ${attempts.length} attempts (${attempts.flatMap((a) => a.failedTests).join("; ") || "see build-docs-sources.txt"})`
      else {
        const list = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [])
        const pagesA = list(join(copy, "site/src/pages")).map((f) => `site/src/pages/${f}`), pagesB = list(join(ROOT, "site/src/pages")).map((f) => `site/src/pages/${f}`)
        const files = [...new Set([...pagesA, ...pagesB, "site/sidebar.ts", "site/spec-sidebar.ts", "site/vips-sidebar.ts"])].sort()
        const content = (root, f) => { try { return readFileSync(join(root, f)) } catch { return undefined } }
        const differs = files.filter((f) => { const a = content(copy, f), b = content(ROOT, f); return a === undefined || b === undefined ? a !== b : !a.equals(b) })
        const owned = differs.filter(OWNED_GENERATED), other = differs.filter((f) => !OWNED_GENERATED(f))
        fullBuild = { ran: true, command: "bun site/scripts/build-docs.ts --sources", exit: build.exit, attempts, summary: scrub(build.stdout.trim(), label).split("\n"), ownedDifferences: owned, otherDifferences: other }
        check(owned.length === 0, `owned generated files differ from build-docs --sources: ${owned.join(", ")}`)
        if (other.length) needsMaintainerReview.push({ path: "site/src/pages", what: `build-docs --sources differs from the checkout outside this package's paths (another package's work in progress, or drift): ${other.slice(0, 20).join(", ")}`, mergeBlocking: true })
      }
    }
    if (failed) {
      fullBuild = { ...fullBuild, ran: false, reason: failed }
      notRun.push({ check: "bun site/scripts/build-docs.ts --sources (scratch copy)", reason: failed })
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
generated.buildDocsSources = fullBuild
generated.status = generatorDiff.length === 0 && fullBuild.ran && (fullBuild.ownedDifferences ?? []).length === 0
  ? "regenerated: the committed pages equal the output of bun site/scripts/build-docs.ts --sources"
  : generatorDiff.length === 0
    ? "regenerated with site/scripts/vip-docs.mjs only; the full build-docs --sources comparison did not run"
    : "merge-blocking drift"
if (!fullBuild.ran) {
  needsMaintainerReview.push({ path: "site/src/pages/vips, site/vips-sidebar.ts", what: "Regenerate and compare with `bun site/scripts/build-docs.ts --sources` (the docs-site-sources target); this proof could only compare against site/scripts/vip-docs.mjs.", mergeBlocking: true })
}
artifacts.push(writeArtifact(ID, "generated-pages.json", generated))

// 6. Review items and what cannot run here.
needsMaintainerReview.push(
  { path: "docs/design/vips/0076-custom-loaders-open.md", what: "VIP number 76 is provisional (design section 17, question 3: 45 to 52 are an unexplained gap; and whether RFP drafts for the language kit belong in docs/design/vips at all)." },
  { path: "docs/design/vips/0077-compile-time-evaluation-open.md", what: "VIP number 77 is provisional, as for 76." },
)
notRun.push(
  { check: "Acceptance of VIP-76 and VIP-77", reason: "Only Will accepts a VIP (docs/design/vips/README.md#acceptance). Both are open RFP drafts; nothing is implemented in the compiler." },
  { check: "Compiler implementation of custom loaders or compile-time evaluation", reason: "Drafts only by design; a compiler change needs Go, which is not installed, and an accepted VIP." },
  { check: "smthrs target docs-site-sources", reason: "smthrs is not installed; its comparison is reproduced above with bun site/scripts/build-docs.ts --sources in a scratch copy." },
  { check: "Vocs site build, check-site, npm run test:llms and deploy", reason: "Site build and deploy are out of scope on this machine (design section 16)." },
  { check: "bun run docs:check", reason: "Needs jj, which is not installed (design section 16)." },
)

const tests = { files: 2, pass: page.counts.pass + sync.counts.pass, fail: page.counts.fail + sync.counts.fail, skipped: [...page.counts.skipped, ...sync.counts.skipped] }
const proof = {
  id: ID,
  features: [3],
  commands,
  tests,
  sourceBytes: {},
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "not applicable: drafts and site pages, no per-language behaviour",
    eth: "not applicable: drafts and site pages, no per-language behaviour",
  },
  featureStatus: [{ feature: 3, status: "draft", reduced: [
    "VIP-76 and VIP-77 are open RFP drafts: nothing is implemented in the compiler",
    "the VIP numbers are provisional until the maintainers confirm them",
    "the kit-level loaders and rewriters are package code-forms' prototype, not part of this package",
  ] }],
  contractChanges: [],
  needsMaintainerReview,
  notRun,
  validation: {
    proposalsPageTest: { command: "node --test docs/tools/proposals-page.test.mjs", exit: page.exit, pass: page.counts.pass, fail: page.counts.fail },
    provenance: { command: "node docs/tools/check-public-provenance.mjs", exit: provenance.exit, output: scrub(provenance.stdout + provenance.stderr).trim() },
    syncSpecDocsTest: { command: "node --test site/scripts/sync-spec-docs.test.mjs", exit: sync.exit, pass: sync.counts.pass, fail: sync.counts.fail },
  },
  drafts,
  draftContent: says,
  readme: { openRows: Object.values(rows).filter((row) => open.split("\n").includes(row)), catchAllAnchors },
  proposalsPage,
  generatedPages: { status: generated.status, vipGeneratorDifferences: generatorDiff, buildDocsSources: fullBuild },
  problems,
}
writeProof(ID, proof)
process.stderr.write(problems.length ? `vips proof: ${problems.length} problems\n${problems.join("\n")}\n` : `vips proof: ok (${commands.length} commands)\n`)
process.exitCode = problems.length ? 1 : 0
