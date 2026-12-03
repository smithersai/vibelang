// The authoring skills against both fixture languages, through the bin (feature 5 audit): every fence of a page is
// checked against the language that can check it, so the skills pass `skill --check` in the eth slice (their `eth`
// fence and its `// lowered` block checked there) and in the tweet fixture (their `tweet` fences checked there).
// A `// lowered` block under another language's block is not checked; one with no language block above still fails.
// `skill --check --json` reports every block, and codebase-to-language's step-2 commands pass when run as written.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { AUTHORING, authoringSkill, authoringSkills, extractFences } from "../src/index.mjs"

const eth = scratchProject({ from: ethFixture() }), tweet = scratchProject({ from: tweetFixture() })
after(() => (eth.cleanup(), tweet.cleanup()))
const vibeLang = async (root, ...argv) => {
  const io = captureIo(root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const checkJson = async (root, files) => {
  const r = await vibeLang(root, "skill", "--check", ...files, "--json")
  return { ...r, report: JSON.parse(r.out) }
}
const statuses = (entry) => entry.blocks.map((b) => `${b.lang}:${b.status}`)

for (const [label, project, own, other] of [["eth", eth, "eth", "tweet"], ["tweet", tweet, "tweet", "eth"]]) {
  test(`${label}: both authoring skills pass \`skill --check --json\`; ${own} fences are checked, ${other} fences skipped`, async () => {
    const paths = authoringSkills()
    const { code, report, err } = await checkJson(project.root, AUTHORING.map((n) => paths[n]))
    assert.equal(code, 0, `${err}\n${JSON.stringify(report.files.map((f) => f.failures), null, 1)}`)
    assert.equal(report.ok, true)
    assert.equal(report.files.length, 2)
    for (const entry of report.files) {
      assert.deepEqual(entry.failures, [], entry.file)
      assert.ok(entry.tokens <= 2500, `${entry.file}: ${entry.tokens} tokens`)
      assert.ok(entry.blocks.every((b) => ["ok", "expected-error", "skipped"].includes(b.status)), statuses(entry).join(" "))
      for (const b of entry.blocks.filter((b) => b.lang === other)) assert.equal(b.status, "skipped", `${entry.file}:${b.line}`)
      for (const b of entry.blocks.filter((b) => ["sh", "ts"].includes(b.lang))) assert.equal(b.status, "ok", `${entry.file}:${b.line}`)
    }
    const c2l = report.files.find((f) => f.file.endsWith("codebase-to-language/SKILL.md"))
    const i = c2l.blocks.findIndex((b) => b.lang === own)
    assert.ok(i >= 0, `codebase-to-language has a ${own} fence`)
    assert.equal(c2l.blocks[i].status, "ok")
    const lowered = c2l.blocks.slice(i + 1).find((b) => b.lang === "vibe")
    assert.equal(lowered.status, "ok", `the // lowered block under the ${own} fence is checked against its lowering`)
  })
}

test("codebase-to-language's eth fence shows require, a unit literal and its lowering, in the porting section", () => {
  const text = authoringSkill("codebase-to-language")
  const porting = text.split("\n## 4. ")[1].split("\n## 5. ")[0]
  const fences = extractFences(porting, "x")
  const at = fences.findIndex((f) => f.lang === "eth")
  assert.ok(at >= 0)
  assert.match(fences[at].text, /require .+ else "/)
  assert.match(fences[at].text, /\d+ (ether|days)/)
  assert.equal(fences[at + 1].lang, "vibe")
  assert.equal(fences[at + 1].directives.lowered, true)
  assert.match(fences[at + 1].text, /throw new __eth\.RequireFailed/)
})

test("a // lowered block under another language's block is skipped; without any language block, or wrong, it fails", async () => {
  const page = (name, body) => {
    const path = join(eth.root, `${name}.md`)
    writeFileSync(path, `---\nname: ${name}\ndescription: d\n---\n\n${body}`)
    return path
  }
  const fence = "```"
  const foreign = page("foreign", `${fence}tweet\nvoice Ada {\n  about "x"\n}\n${fence}\n\n${fence}vibe\n// lowered\nexport const Ada = 1\n${fence}\n\n${fence}sh\nvibe-lang check\n${fence}\n`)
  const r1 = await checkJson(eth.root, [foreign])
  assert.equal(r1.code, 0, JSON.stringify(r1.report))
  assert.deepEqual(statuses(r1.report.files[0]), ["tweet:skipped", "vibe:skipped", "sh:ok"])
  const none = page("none", `${fence}vibe\n// lowered\nexport const Ada = 1\n${fence}\n`)
  const r2 = await checkJson(eth.root, [none])
  assert.equal(r2.code, 1)
  assert.deepEqual(r2.report.files[0].failures.map((d) => d.code), ["LK0501"])
  assert.match(r2.report.files[0].failures[0].text, /needs a language block before it/)
  const wrong = page("wrong", `${fence}eth\nconst week = 7 days\n${fence}\n\n${fence}vibe\n// lowered\nconst week = 7n\n${fence}\n`)
  const r3 = await checkJson(eth.root, [wrong])
  assert.equal(r3.code, 1)
  assert.deepEqual(statuses(r3.report.files[0]), ["eth:ok", "vibe:fail"])
  const right = page("right", `${fence}eth\nconst week = 7 days\n${fence}\n\n${fence}vibe\n// lowered\nconst week = 604800n\n${fence}\n`)
  assert.equal((await checkJson(eth.root, [right])).code, 0)
})

test("`skill --json` prints the skill with its counts; `skill --check --lint --json` gives blocks and lint findings per file", async () => {
  const plain = await vibeLang(tweet.root, "skill", "--json")
  assert.equal(plain.code, 0, plain.err)
  const skill = JSON.parse(plain.out)
  assert.deepEqual(Object.keys(skill), ["tokens", "budget", "sections", "text"])
  assert.match(skill.text, /^---\nname: tweet-fixture/)
  assert.ok(skill.tokens <= skill.budget)
  const path = authoringSkills()["write-language-skill"]
  const both = await vibeLang(tweet.root, "skill", "--check", path, "--lint", "--json")
  assert.equal(both.code, 0, both.err)
  const report = JSON.parse(both.out)
  assert.equal(report.ok, true)
  assert.equal(report.files.length, 1)
  assert.deepEqual(Object.keys(report.files[0]).sort(), ["blocks", "failures", "file", "lints", "tokens"])
  assert.deepEqual(report.files[0].lints, [])
  assert.ok(report.files[0].blocks.length >= 5)
  for (const b of report.files[0].blocks) assert.deepEqual(Object.keys(b), ["line", "lang", "info", "status", "diagnostics"])
  const bad = join(tweet.root, "bad.md")
  writeFileSync(bad, "# no front matter\n\n```sh\nvibe-lang skill --nope\n```\n")
  const failing = await vibeLang(tweet.root, "skill", "--check", bad, "--lint", "--json")
  assert.equal(failing.code, 1)
  const out = JSON.parse(failing.out)
  assert.equal(out.ok, false)
  assert.deepEqual(out.files[0].failures.map((d) => d.code), ["LK0504"])
  assert.deepEqual(out.files[0].lints.map((d) => d.code), ["SK01"])
})

test("codebase-to-language step 2: its commands, run as written on its ontology-only definition, all pass", async () => {
  const text = authoringSkill("codebase-to-language")
  const step = extractFences(text.split("\n## 2. ")[1].split("\n## 3. ")[0], "x")
  const definition = step.find((f) => f.info === "lang language.lang"), commands = step.find((f) => f.lang === "sh")
  const project = scratchProject({ files: { "package.json": JSON.stringify({ name: "chatops", type: "module", private: true, version: "0.0.1" }), "language.lang": definition.text } })
  try {
    for (const line of commands.text.split("\n").filter(Boolean)) {
      const [bin, ...argv] = line.split(/\s+/)
      assert.equal(bin, "vibe-lang")
      const r = await vibeLang(project.root, ...argv)
      assert.equal(r.code, 0, `${line} exited ${r.code}\n${r.out.slice(0, 2000)}${r.err}`)
      if (argv[0] === "health") assert.equal(JSON.parse(r.out).ok, true)
    }
    assert.ok(commands.text.includes("vibe-lang health"), "the step ends with health")
  } finally {
    project.cleanup()
  }
})
