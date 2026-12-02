// `vibe-lang build` and `registry --check` (acceptance tests 9 and 10, section 12).
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { build, checkRegistry, loadLanguage, main } from "../src/index.mjs"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "./support/testing.mjs"

const scratches = []
after(() => scratches.forEach((s) => s.cleanup()))
const scratch = (from) => (scratches.push(scratchProject({ from })), scratches.at(-1))
const vibeLang = async (root, ...argv) => {
  const io = captureIo(root)
  const code = await main(argv, io, { extensions: [] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("build then build --check is clean; editing the definition makes the generated files stale (LK0402)", async () => {
  const s = scratch(tweetFixture())
  assert.equal((await vibeLang(s.root, "build")).code, 0)
  assert.equal((await vibeLang(s.root, "build", "--check")).code, 0)
  const path = join(s.root, "language.ts")
  writeFileSync(path, readFileSync(path, "utf8").replace("variants: { type: \"int\", default: 6 }", "variants: { type: \"int\", default: 5 }"))
  const stale = await vibeLang(s.root, "build", "--check")
  assert.equal(stale.code, 1)
  assert.deepEqual(stale.out.trim().split("\n").map((l) => l.split(" - ")[0]), ["generated/language.json:1:1", "package.json:1:1"])
  assert.match(stale.out, /error LK0402/)
})

// Stub extensions: a skill generator derived from examples/ and a grammar generator from the definition.
const stubs = [{
  id: "stub-skill",
  generators: [{ id: "skill", summary: "stub", generate: async ({ loaded }) => [{ path: `generated/skills/${loaded.language.name}/SKILL.md`, content: `<!-- stub -->\n${readFileSync(join(loaded.root, "examples/shower-thought.tweet"), "utf8").length} bytes of examples\n` }] }],
}, {
  id: "stub-grammar",
  generators: [{ id: "lark", summary: "stub", generate: async ({ loaded }) => [{ path: `generated/${loaded.language.name}.lark`, content: `// ${loaded.language.forms.length} forms\n` }] }],
}]

test("registry-field derives its entries from the files of the same build; editing an example makes them stale", async () => {
  const s = scratch(tweetFixture())
  const loaded = await loadLanguage({ cwd: s.root })
  const context = { loaded, io: captureIo(s.root), commands: [], bin: "tweet-fixture", extensions: stubs }
  const first = await build(context, { write: true })
  assert.deepEqual(first.files, ["generated/language.json", "generated/skills/tweet-fixture/SKILL.md", "generated/tweet-fixture.lark", "package.json"])
  const field = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8")).vibelang
  assert.equal(field.skill, "generated/skills/tweet-fixture/SKILL.md")
  assert.deepEqual(field.grammar, { lark: "generated/tweet-fixture.lark" })
  assert.equal(field.health, "generated/health.json", "an author-written entry is kept")
  assert.equal(field.hash, loaded.language.hash)
  assert.deepEqual((await build(context, { write: false })).stale, [])
  // `generated` is every produced file with its content, as written (health names the first differing line from it).
  assert.deepEqual(first.generated.map((f) => f.path), first.files)
  for (const f of first.generated) assert.equal(readFileSync(join(s.root, f.path), "utf8"), f.content, f.path)
  writeFileSync(join(s.root, "examples/shower-thought.tweet"), `${readFileSync(join(s.root, "examples/shower-thought.tweet"), "utf8")}\n// edited\n`)
  assert.deepEqual((await build(context, { write: false })).stale, ["generated/skills/tweet-fixture/SKILL.md"])
})

test("registry --check passes on both fixtures and reports LK0508 for a field naming a missing file", async () => {
  for (const from of [tweetFixture(), ethFixture()]) {
    const s = scratch(from)
    const r = await vibeLang(s.root, "registry", "--check")
    assert.equal(r.code, 0, r.out)
    assert.equal(r.out, "registry field ok\n")
  }
  const s = scratch(tweetFixture())
  const pkg = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8"))
  pkg.vibelang.skill = "generated/skills/missing/SKILL.md"
  writeFileSync(join(s.root, "package.json"), JSON.stringify(pkg, null, 2))
  const r = await vibeLang(s.root, "registry", "--check")
  assert.equal(r.code, 1)
  assert.match(r.out, /LK0508: The `vibelang` field names `generated\/skills\/missing\/SKILL.md`, which does not exist/)
  const loaded = await loadLanguage({ cwd: s.root })
  assert.deepEqual(checkRegistry(loaded).map((d) => d.code), ["LK0508"])
})

test("an invalid registry path is reported once, with one full stop (not `expected path..`)", async () => {
  const s = scratch(tweetFixture())
  const pkg = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8"))
  pkg.vibelang.language = "../language.json"
  writeFileSync(join(s.root, "package.json"), JSON.stringify(pkg, null, 2))
  const r = await vibeLang(s.root, "registry", "--check")
  assert.equal(r.code, 1)
  assert.match(r.out, /LK0508: The `vibelang` field: `vibelang\.language`: expected path\.\n/)
  assert.doesNotMatch(r.out, /\.\.\n/)
})

test("the `health` entry is exempt only as generated/health.json, the one file `health --write` writes", async () => {
  const s = scratch(tweetFixture())
  const pkg = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8"))
  assert.equal(pkg.vibelang.health, "generated/health.json")
  assert.equal((await vibeLang(s.root, "registry", "--check")).code, 0, "not written yet, and not reported")
  pkg.vibelang.health = "generated/nope.json"
  writeFileSync(join(s.root, "package.json"), JSON.stringify(pkg, null, 2))
  const r = await vibeLang(s.root, "registry", "--check")
  assert.equal(r.code, 1)
  assert.match(r.out, /LK0508: The `vibelang` field names `generated\/nope\.json`, which does not exist/)
  writeFileSync(join(s.root, "generated/nope.json"), "{}\n")
  assert.equal((await vibeLang(s.root, "registry", "--check")).code, 0, "a health file that exists elsewhere is fine")
})
