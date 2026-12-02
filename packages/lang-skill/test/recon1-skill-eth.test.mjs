// reconcile-1: the skill on the eth slice (design 15.4, deferred by skill) and the skill against the command table,
// with every wave-1 extension installed. The eth SKILL generates within its budget and passes `skill --check`; each
// generated SKILL's Commands section lists every COMMAND_TABLE row and the fixture's declared commands; both
// authoring skills pass the check against both fixtures; every installed extension's commands equal their table rows;
// `skills get eth-slice` serves the built SKILL from an installed copy.
import assert from "node:assert/strict"
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { COMMAND_TABLE, kitContext, languageCommands, loadExtensions, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { AUTHORING, authoringSkills, checkMarkdown, generateSkill, skillStamp } from "../src/index.mjs"

const eth = scratchProject({ from: ethFixture() }), tweet = scratchProject({ from: tweetFixture() })
after(() => (eth.cleanup(), tweet.cleanup()))
const vibeLang = async (root, ...argv) => {
  const io = captureIo(root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const section = (text, title) => text.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? ""

for (const [label, project] of [["eth", eth], ["tweet", tweet]]) {
  test(`${label}: the Commands section lists every COMMAND_TABLE row and every declared command`, async () => {
    const loaded = await loadLanguage({ cwd: project.root })
    const context = await kitContext(loaded)
    const { text } = await generateSkill(loaded, context)
    const commands = section(text, "Commands")
    assert.ok(commands, "a Commands section")
    for (const row of COMMAND_TABLE) assert.ok(commands.includes(`\`${row.name}`), `${row.name} (${row.home})`)
    const declared = languageCommands(loaded.language)
    assert.equal(declared.length, Object.keys(loaded.language.definition.cli?.commands ?? {}).length)
    for (const c of declared) assert.ok(commands.includes(`\`${c.name}`), c.name)
    if (label === "tweet") assert.ok(declared.length >= 10, "the tweet fixture declares its own commands")
  })
}

test("eth: the SKILL generates within its budget, with one checked example per form, and passes skill --check", async () => {
  const loaded = await loadLanguage({ cwd: eth.root })
  const context = await kitContext(loaded)
  const generated = await generateSkill(loaded, context)
  assert.ok(generated.tokens <= generated.budget, `${generated.tokens} of ${generated.budget} tokens`)
  assert.deepEqual(generated.diagnostics, [])
  assert.deepEqual(Object.keys(generated.examples).sort(), ["action", "contract", "object", "query"])
  assert.match(section(generated.text, "Literals"), /`1000 ether` lowers to `1000000000000000000000n`/)
  assert.equal(skillStamp(generated.text).language, "eth-slice")
  const page = join(eth.root, "generated", "SKILL.check.md")
  writeFileSync(page, generated.text)
  const [report] = await checkMarkdown(loaded, [page], { ...context, requireBlocks: true, budget: generated.budget })
  assert.deepEqual(report.failures, [])
  const blocks = report.blocks.filter((b) => b.fence.lang === "eth")
  assert.equal(blocks.length, 4)
  assert.ok(blocks.every((b) => b.status === "ok"), JSON.stringify(blocks.map((b) => [b.fence.line, b.status])))
  const bin = await vibeLang(eth.root, "skill", "--check", "--lint")
  assert.equal(bin.code, 0, bin.err)
  assert.match(bin.out, /generated\/skills\/eth-slice\/SKILL\.md: \d+ blocks ok, 0 failed/)
})

// The authoring skills hold fences of both fixture languages: each language checks its own fences (and the `// lowered`
// block under them) and skips the other's, so both skills pass against both, with every extension installed.
for (const [label, project, own, other] of [["tweet", tweet, "tweet", "eth"], ["eth", eth, "eth", "tweet"]]) {
  test(`${label}: both authoring skills pass the check, with every extension installed`, async () => {
    const loaded = await loadLanguage({ cwd: project.root })
    const context = await kitContext(loaded)
    const paths = authoringSkills()
    const reports = await checkMarkdown(loaded, AUTHORING.map((n) => paths[n]), { ...context, requireBlocks: true, budget: 2500 })
    for (const r of reports) {
      assert.deepEqual(r.failures, [], r.file)
      const foreign = (b, i) => b.fence.lang === other || (b.fence.lang === "vibe" && r.blocks[i - 1]?.fence.lang === other)
      assert.ok(r.blocks.every((b, i) => ["ok", "expected-error"].includes(b.status) || (foreign(b, i) && b.status === "skipped")), r.file)
    }
    assert.ok(reports.some((r) => r.blocks.some((b) => b.fence.lang === own && b.status === "ok")), `a ${own} block is checked`)
  })
}

test("every installed extension's commands equal their COMMAND_TABLE rows", async () => {
  const extensions = await loadExtensions(eth.root)
  const ids = extensions.map((e) => e.id)
  assert.ok(ids.length >= 7, `the wave-1 extensions are installed (${ids.join(", ")})`)
  const commands = extensions.flatMap((e) => e.commands ?? [])
  assert.ok(commands.length >= 6, commands.map((c) => c.name).join(", "))
  for (const c of commands) {
    const row = COMMAND_TABLE.find((r) => r.name === c.name)
    assert.ok(row, `${c.name} has a row`)
    assert.deepEqual({ name: c.name, usage: c.usage, summary: c.summary, flags: c.flags, home: c.home }, { name: row.name, usage: row.usage, summary: row.summary, flags: row.flags, home: row.home }, c.name)
  }
})

test("eth: build, then `skills get eth-slice` in a consumer project serves the built SKILL byte for byte", async () => {
  const built = await vibeLang(eth.root, "build")
  assert.equal(built.code, 0, built.err)
  assert.equal((await vibeLang(eth.root, "build", "--check")).code, 0)
  const consumer = scratchProject({ files: { "package.json": JSON.stringify({ name: "consumer", private: true, type: "module" }) } })
  try {
    cpSync(eth.root, join(consumer.root, "node_modules", "eth-slice"), { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(".vibelang") })
    const got = await vibeLang(consumer.root, "skills", "get", "eth-slice")
    assert.equal(got.code, 0, got.err)
    assert.equal(got.out, readFileSync(join(eth.root, "generated/skills/eth-slice/SKILL.md"), "utf8"))
  } finally {
    consumer.cleanup()
  }
})
