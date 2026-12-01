// vibelang-lang-skill/ext: its commands equal their COMMAND_TABLE rows, `skill` prints and writes the generated
// skill, and the `skill` generator joins `build` so that the registry field names the skill and `build --check` is clean.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { after, before, test } from "node:test"
import { COMMAND_TABLE, kitContext, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { generateSkill } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"

const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
const vibeLang = async (argv) => {
  const io = captureIo(project.root)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}
let loaded, expected

before(async () => {
  loaded = await loadLanguage({ cwd: project.root })
  expected = (await generateSkill(loaded, await kitContext(loaded, { extensions: [] }))).text
})

test("each command of the extension equals its COMMAND_TABLE row", () => {
  assert.deepEqual(extension.commands.map((c) => c.name), ["skill", "skills"])
  for (const c of extension.commands) {
    const { run, ...spec } = c
    assert.equal(typeof run, "function")
    assert.deepEqual(spec, COMMAND_TABLE.find((r) => r.name === c.name))
  }
  assert.equal(COMMAND_TABLE.find((r) => r.name === "skills").needsLanguage, false)
})

test("the bin finds this extension through the kit's links (EXTENSION_MODULES entry vibelang-lang-skill/ext)", async () => {
  const resolved = createRequire(join(project.root, "package.json")).resolve("vibelang-lang-skill/ext")
  const mod = await import(pathToFileURL(resolved).href)
  assert.deepEqual(mod.extension.commands.map((c) => c.name), ["skill", "skills"])
  assert.deepEqual(mod.extension.generators.map((g) => g.id), ["skill"])
})

test("`skill` prints the generated skill; `skill --write` writes generated/skills/<name>/SKILL.md", async () => {
  const printed = await vibeLang(["skill"])
  assert.equal(printed.code, 0, printed.err)
  assert.equal(printed.out, expected)
  assert.equal(printed.err, "")
  const written = await vibeLang(["skill", "--write"])
  assert.equal(written.code, 0)
  assert.match(written.out, /^wrote generated\/skills\/tweet-fixture\/SKILL\.md \(\d+ of 1800 tokens\)\n$/)
  assert.equal(readFileSync(join(project.root, "generated/skills/tweet-fixture/SKILL.md"), "utf8"), expected)
})

test("`build` runs the skill generator, the registry field names the skill, and `build --check` and `registry --check` pass", async () => {
  const built = await vibeLang(["build"])
  assert.equal(built.code, 0, built.err)
  assert.match(built.out, /wrote generated\/skills\/tweet-fixture\/SKILL\.md/)
  assert.equal(readFileSync(join(project.root, "generated/skills/tweet-fixture/SKILL.md"), "utf8"), expected)
  const field = JSON.parse(readFileSync(join(project.root, "package.json"), "utf8")).vibelang
  assert.equal(field.skill, "generated/skills/tweet-fixture/SKILL.md")
  const checked = await vibeLang(["build", "--check"])
  assert.equal(checked.code, 0, checked.out)
  assert.equal((await vibeLang(["registry", "--check"])).code, 0)
})

test("the generator is pure: two builds produce the same skill bytes", async () => {
  const [g] = extension.generators
  const context = { loaded, io: captureIo(project.root), commands: (await kitContext(loaded, { extensions: [] })).commands, bin: "tweet-fixture", extensions: [extension], files: [] }
  const a = await g.generate(context), b = await g.generate(context)
  assert.deepEqual(a, b)
  assert.deepEqual(a.map((f) => f.path), ["generated/skills/tweet-fixture/SKILL.md"])
  assert.equal(a[0].content, expected)
})
