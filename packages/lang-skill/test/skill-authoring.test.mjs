// The two authoring skills (feature 5): front matter, at most 2,500 tokens, every fence checked against the tweet
// fixture with no failure, lint ids equal to the implemented set, the porting and Eliza content of
// codebase-to-language, and each `SK` lint firing on a page or definition that breaks it.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { kitContext, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { AUTHORING, authoringSkill, authoringSkills, checkMarkdown, extractFences, generateSkill, LINTS, lintPage } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"

const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
let loaded, context, reports, fresh

before(async () => {
  loaded = await loadLanguage({ cwd: project.root })
  context = await kitContext(loaded, { extensions: [] })
  reports = await checkMarkdown(loaded, AUTHORING.map((n) => authoringSkills()[n]), { ...context, requireBlocks: true, budget: 2500 })
  fresh = await generateSkill(loaded, context)
})

test("both authoring skills exist as files, have front matter and are at most 2,500 tokens", () => {
  assert.deepEqual(Object.keys(authoringSkills()), ["write-language-skill", "codebase-to-language"])
  for (const [i, name] of AUTHORING.entries()) {
    const text = authoringSkill(name)
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: ".+"\\n---\\n`))
    assert.ok(reports[i].tokens <= 2500, `${name}: ${reports[i].tokens} tokens`)
    assert.deepEqual(lintPage(loaded, name, text, {}), [], `${name} passes its own page lints`)
  }
  assert.throws(() => authoringSkill("nope"), /No authoring skill nope/)
})

// The `eth` fence (and the `// lowered` block under it) is the eth slice's to check: skill-authoring-languages.test.mjs
// checks it there. Every other fence is checked here.
test("every fence of both skills but the eth slice's is checked against the tweet fixture and none fails", () => {
  for (const r of reports) {
    assert.deepEqual(r.failures, [], r.file)
    const checked = r.blocks.filter((b) => ["ok", "expected-error"].includes(b.status))
    assert.ok(checked.length >= 4, `${r.file}: ${checked.length} checked blocks`)
    const eth = (b, i) => b.fence.lang === "eth" || (b.fence.lang === "vibe" && r.blocks[i - 1]?.fence.lang === "eth")
    assert.deepEqual(r.blocks.filter((b, i) => !["ok", "expected-error"].includes(b.status) && !(eth(b, i) && b.status === "skipped")).map((b) => `${b.fence.line} ${b.fence.lang} ${b.status}`), [], `${r.file}: every block is checked`)
    for (const lang of ["sh", "lang", "tweet"]) assert.ok(r.blocks.some((b) => b.fence.lang === lang && b.status === "ok"), `${r.file} has a checked ${lang} block`)
  }
})

test("the lint ids write-language-skill documents are exactly the ids `skill --lint` implements", () => {
  const documented = [...new Set(authoringSkill("write-language-skill").match(/\bSK\d\d\b/g))].sort()
  assert.deepEqual(documented, Object.keys(LINTS).sort())
  assert.ok(documented.length >= 6)
})

test("codebase-to-language covers the ontology-first order, porting a superset lowerer with a differential, and the Eliza rule", () => {
  const text = authoringSkill("codebase-to-language")
  assert.match(text, /^# Convert a codebase to a language$/m)
  assert.match(text, /- Never clone, install, build or run elizaOS\/eliza or `@elizaos\/\*` code outside a Cloudflare Sandbox\./)
  assert.match(text, /## 2\. Write an ontology-only `language\.lang`/)
  assert.match(text, /code-bearing forms/)
  assert.match(text, /Pin the port with a differential/)
  assert.match(text, /`rewrite unit`/)
  assert.match(text, /`loader`s/)
  for (const command of ["check", "build", "context --focus Thread", "health"]) assert.ok(text.includes(`vibe-lang ${command}`), command)
  const ts = extractFences(text, "x").filter((f) => f.info === "lang language.lang")
  assert.equal(ts.length, 2, "an ontology-only definition and a code-bearing one, both validated")
})

test("lints: SK01 front matter, SK02 a hand-edited generated page, SK06 a fragment", () => {
  const ids = (ds) => ds.map((d) => d.code)
  assert.deepEqual(ids(lintPage(loaded, "a.md", "# no front matter\n", {})), ["SK01"])
  assert.deepEqual(ids(lintPage(loaded, "a.md", `---\nname: a\ndescription: "${"x".repeat(1025)}"\n---\n`, {})), ["SK01"])
  assert.deepEqual(ids(lintPage(loaded, "g.md", fresh.text, { fresh: fresh.text })), [])
  assert.deepEqual(ids(lintPage(loaded, "g.md", fresh.text.replace("## Forms", "## Forms (edited)"), { fresh: fresh.text })), ["SK02"])
  assert.deepEqual(ids(lintPage(loaded, "f.md", "---\nname: f\ndescription: d\n---\n\n```tweet\n// fragment\nvoice {\n```\n", {})), ["SK06"])
})

test("lints: SK03 a pin to a missing declaration, SK04 a form with no example (a warning), SK05 a badly phrased don't", async () => {
  const copy = scratchProject({ from: tweetFixture() })
  try {
    const path = join(copy.root, "language.lang"), text = readFileSync(path, "utf8")
    writeFileSync(path, text.replace('example schedule "examples/launch-thread.tweet#LaunchTuesday"', 'example schedule "examples/launch-thread.tweet#Nowhere"').replace('"Do not write `never hashtags`; list items are quoted strings."', '"never write hashtags"'))
    const example = join(copy.root, "examples/launch-thread.tweet"), program = readFileSync(example, "utf8")
    writeFileSync(example, program.slice(0, program.indexOf("schedule LaunchTuesday")))
    const l = await loadLanguage({ cwd: copy.root })
    const s = await generateSkill(l, await kitContext(l, { extensions: [] }))
    const ds = lintPage(l, "SKILL.md", s.text, { fresh: s.text, examples: s.examples, definitionLints: true })
    assert.deepEqual(ds.map((d) => `${d.code} ${d.category}`), ["SK03 error", "SK04 warning", "SK05 error"])
    assert.match(ds[0].text, /examples\/launch-thread\.tweet#Nowhere/)
    assert.deepEqual(s.warnings, ["the pinned example examples/launch-thread.tweet#Nowhere of form schedule is missing or does not check clean, so it is not used", "form schedule has no example that checks clean under examples/"])
    assert.match(s.text, /### schedule\n\n`schedule Name \{ \.\.\. \}` declares a `Scheduled`\.[^]*No example under examples\/ checks clean yet\./)
  } finally {
    copy.cleanup()
  }
})

test("`skill --check --lint` passes on the fixture's fresh skill and on both authoring skills", async () => {
  const io = captureIo(project.root)
  const code = await main(["skill", "--check", "--lint"], io, { extensions: [extension] })
  assert.equal(code, 0, io.out.join("") + io.err.join(""))
  assert.match(io.out.join(""), /^generated\/skills\/tweet-fixture\/SKILL\.md: 6 blocks ok, 0 failed, 0 not checked, \d+ tokens\ngenerated\/skills\/tweet-fixture\/SKILL\.md: lints clean\n$/)
  const pages = join(project.root, "authoring")
  mkdirSync(pages)
  for (const name of AUTHORING) writeFileSync(join(pages, `${name}.md`), authoringSkill(name))
  const io2 = captureIo(project.root)
  const code2 = await main(["skill", "--check", "--lint", ...AUTHORING.map((n) => `authoring/${n}.md`)], io2, { extensions: [extension] })
  assert.equal(code2, 0, io2.out.join(""))
  assert.match(io2.out.join(""), /authoring\/codebase-to-language\.md: lints clean/)
})
