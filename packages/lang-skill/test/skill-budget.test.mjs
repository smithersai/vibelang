// Over budget is an error, never a trim (D16): padding the tweet fixture's don'ts past its 1800-token budget gives
// LK0503 with per-section counts from generateSkill, from `skill`, from `skill --write` and from the build generator.
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { build, kitContext, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { generateSkill } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"

const padding = Array.from({ length: 40 }, (_, i) => `Do not write \`padding ${i}\`; this line exists only to push the skill past its token budget.`)
const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
let loaded, skill

before(async () => {
  const path = join(project.root, "language.lang"), text = readFileSync(path, "utf8")
  const marker = 'dont "Do not write `never hashtags`; list items are quoted strings."'
  assert.ok(text.includes(marker))
  writeFileSync(path, text.replace(marker, [marker, ...padding.map((d) => `dont ${JSON.stringify(d)}`)].join("\n    ")))
  loaded = await loadLanguage({ cwd: project.root })
  skill = await generateSkill(loaded, await kitContext(loaded, { extensions: [] }))
})

test("generateSkill reports LK0503 with a per-section table and trims nothing", () => {
  assert.ok(skill.tokens > skill.budget)
  assert.equal(skill.budget, 1800)
  assert.equal(skill.diagnostics.length, 1)
  const [d] = skill.diagnostics
  assert.equal(d.code, "LK0503")
  assert.equal(d.file, "generated/skills/tweet-fixture/SKILL.md")
  assert.match(d.text, new RegExp(`^The skill is ${skill.tokens} tokens; the budget is 1800\\. Nothing was trimmed\\.`))
  for (const s of skill.sections) assert.ok(d.text.includes(`\n${s.id}: ${s.tokens}`), s.id)
  for (const line of padding) assert.ok(skill.text.includes(`- ${line}`), "every padded don't is still in the text")
})

test("`skill` and `skill --write` exit 1 with LK0503 on stderr and write nothing", async () => {
  for (const argv of [["skill"], ["skill", "--write"]]) {
    const io = captureIo(project.root)
    assert.equal(await main(argv, io, { extensions: [extension] }), 1, argv.join(" "))
    assert.equal(io.out.join(""), "")
    assert.match(io.err.join(""), /error LK0503: The skill is \d+ tokens; the budget is 1800\./)
    assert.match(io.err.join(""), /\n {2}donts: \d+/)
  }
  assert.equal(existsSync(join(project.root, "generated/skills/tweet-fixture/SKILL.md")), false)
})

test("the build generator fails instead of writing an over-budget skill", async () => {
  const io = captureIo(project.root)
  await assert.rejects(build({ loaded, io, commands: (await kitContext(loaded, { extensions: [] })).commands, bin: "tweet-fixture", extensions: [extension] }, { write: true }), /LK0503/)
  assert.match(io.err.join(""), /LK0503/)
  assert.equal(existsSync(join(project.root, "generated/skills/tweet-fixture/SKILL.md")), false)
})

test("the unpadded fixture is under budget (the padding is what fails)", async () => {
  const clean = scratchProject({ from: tweetFixture() })
  try {
    const l = await loadLanguage({ cwd: clean.root })
    const s = await generateSkill(l, await kitContext(l, { extensions: [] }))
    assert.ok(s.tokens <= s.budget)
    assert.ok(skill.tokens - s.tokens > 0)
  } finally {
    clean.cleanup()
  }
})
