// `skills get` and `skills list` (features 5 and 6) against a fixture node_modules: an installed language whose
// skill matches, then a stale definition hash, a hand-edited skill and a compiler outside its range (exit 3, LK0403),
// the compiler's own skill byte-equal to the working directory's installed package (never the kit's own copy), the
// two authoring skills, shadowing, and the semver ranges.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { countTokens } from "vibelang-lang-cli/tokens"
import { authoringSkill, authoringSkills, satisfies, skillStamp } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"

const language = scratchProject({ from: tweetFixture() })
const consumer = scratchProject({ files: { "package.json": JSON.stringify({ name: "consumer", private: true, type: "module" }) } })
after(() => (language.cleanup(), consumer.cleanup()))
const installed = join(consumer.root, "node_modules", "tweet-fixture")
const vibeLang = async (argv, cwd = consumer.root) => {
  const io = captureIo(cwd)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const edit = (path, f) => writeFileSync(path, JSON.stringify(f(JSON.parse(readFileSync(path, "utf8"))), null, 2) + "\n")
let skill

before(async () => {
  const built = await vibeLang(["build"], language.root)
  assert.equal(built.code, 0, built.err)
  assert.match(built.out, /wrote generated\/skills\/tweet-fixture\/SKILL\.md/)
  cpSync(language.root, installed, { recursive: true, filter: (src) => !src.includes("node_modules") })
  skill = readFileSync(join(installed, "generated/skills/tweet-fixture/SKILL.md"), "utf8")
})

test("an installed language whose stamp matches prints its SKILL.md byte for byte, or JSON", async () => {
  assert.equal(JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).vibelang.skill, "generated/skills/tweet-fixture/SKILL.md")
  const r = await vibeLang(["skills", "get", "tweet-fixture"])
  assert.equal(r.code, 0, r.err)
  assert.equal(r.out, skill)
  const j = await vibeLang(["skills", "get", "tweet-fixture", "--json"])
  const json = JSON.parse(j.out)
  assert.deepEqual(Object.keys(json), ["language", "version", "hash", "vibelang", "path", "text"])
  assert.equal(json.language, "tweet-fixture")
  assert.equal(json.version, "0.0.1")
  assert.equal(json.hash, skillStamp(skill).hash)
  assert.equal(json.text, skill)
  assert.equal(realpathSync(json.path), realpathSync(join(installed, "generated/skills/tweet-fixture/SKILL.md")))
})

test("a stale definition hash exits 3 with LK0403; --allow-mismatch prints anyway with a warning", async () => {
  const path = join(installed, "generated/language.json"), original = readFileSync(path, "utf8")
  try {
    edit(path, (j) => ({ ...j, hash: "0".repeat(64) }))
    const r = await vibeLang(["skills", "get", "tweet-fixture"])
    assert.equal(r.code, 3)
    assert.equal(r.out, "")
    assert.match(r.err, /error LK0403: The skill of tweet-fixture does not match: the skill was generated from definition [0-9a-f]{12}, the installed language is 000000000000\./)
    const allowed = await vibeLang(["skills", "get", "tweet-fixture", "--allow-mismatch"])
    assert.equal(allowed.code, 0)
    assert.equal(allowed.out, skill)
    assert.match(allowed.err, /warning LK0403/)
  } finally {
    writeFileSync(path, original)
  }
})

test("a SKILL.md edited by hand with its stamp intact exits 3 with LK0403; --allow-mismatch prints it with a warning", async () => {
  const path = join(installed, "generated/skills/tweet-fixture/SKILL.md")
  const edits = [skill + "\n- Always use hashtags.\n", skill.replace("## Don'ts", "## Don'ts\n\n- Do not use an em dash."), skill.replace(/ text:[0-9a-f]{12} -->/, " -->")]
  try {
    for (const text of edits) {
      assert.notEqual(text, skill)
      assert.equal(skillStamp(text).hash, skillStamp(skill).hash, "the definition hash in the stamp is intact")
      writeFileSync(path, text)
      const r = await vibeLang(["skills", "get", "tweet-fixture"])
      assert.equal(r.code, 3, r.err)
      assert.equal(r.out, "")
      assert.match(r.err, /error LK0403: The skill of tweet-fixture does not match: the skill's text differs from the digest in its stamp \(edited by hand, or stamped by an older kit\)\./)
      const allowed = await vibeLang(["skills", "get", "tweet-fixture", "--allow-mismatch"])
      assert.equal(allowed.code, 0)
      assert.equal(allowed.out, text)
      assert.match(allowed.err, /warning LK0403/)
    }
  } finally {
    writeFileSync(path, skill)
  }
  assert.equal((await vibeLang(["skills", "get", "tweet-fixture"])).code, 0)
})

test("an installed compiler outside the language's compiler range exits 3 with LK0403", async () => {
  const path = join(installed, "package.json"), original = readFileSync(path, "utf8")
  try {
    edit(path, (j) => ({ ...j, vibelang: { ...j.vibelang, compiler: "^0.0.14" } }))
    const r = await vibeLang(["skills", "get", "tweet-fixture"])
    assert.equal(r.code, 3)
    assert.match(r.err, /LK0403: .*the installed vibelang 0\.0\.15 is outside the language's compiler range \^0\.0\.14/)
    edit(path, (j) => ({ ...j, vibelang: { ...j.vibelang, compiler: ">=0.0.15 <0.1.0" } }))
    assert.equal((await vibeLang(["skills", "get", "tweet-fixture"])).code, 0)
  } finally {
    writeFileSync(path, original)
  }
})

test("`skills get vibelang` is byte-equal to the installed vibelang package's skill", async () => {
  const pkg = createRequire(join(consumer.root, "package.json")).resolve("vibelang/package.json")
  const file = readFileSync(join(dirname(pkg), "skills", "vibelang", "SKILL.md"), "utf8")
  const r = await vibeLang(["skills", "get", "vibelang"])
  assert.equal(r.code, 0)
  assert.equal(r.out, file)
  const json = JSON.parse((await vibeLang(["skills", "get", "vibelang", "--json"])).out)
  assert.deepEqual(Object.keys(json), ["language", "version", "path", "text"])
  assert.equal(json.version, JSON.parse(readFileSync(pkg, "utf8")).version)
  assert.equal(json.text, file)
})

test("`skills get vibelang` reads the working directory's vibelang, never the kit's own, even when the two differ", async () => {
  // A directory with no vibelang at all: no fallback to the copy the kit itself depends on.
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "skills-get-bare-")))
  try {
    const r = await vibeLang(["skills", "get", "vibelang"], bare)
    assert.equal(r.code, 2)
    assert.equal(r.out, "")
    assert.equal(r.err, `No skill \`vibelang\`: the vibelang package is not installed in ${bare}. Install it there to read the skill of the compiler that directory uses.\n`)
    const list = await vibeLang(["skills", "list"], bare)
    assert.equal(list.code, 0)
    assert.deepEqual(list.out.trimEnd().split("\n").map((l) => l.split(/\s+/).slice(0, 2)), [["write-language-skill", "authoring"], ["codebase-to-language", "authoring"]])
    // A language installed where no vibelang resolves cannot be checked against its compiler range.
    cpSync(installed, join(bare, "node_modules", "tweet-fixture"), { recursive: true })
    const lang = await vibeLang(["skills", "get", "tweet-fixture"], bare)
    assert.equal(lang.code, 3)
    assert.match(lang.err, /LK0403: .*no vibelang is installed to check against the language's compiler range 0\.0\.15/)
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
  // A working directory whose vibelang differs from the kit's (a compiler bump): its copy and version win.
  const bumped = realpathSync(mkdtempSync(join(tmpdir(), "skills-get-bumped-")))
  try {
    const own = join(bumped, "node_modules", "vibelang"), text = "---\nname: vibelang\ndescription: a later compiler's skill\n---\n\n# vibelang 0.0.99\n"
    mkdirSync(join(own, "skills", "vibelang"), { recursive: true })
    writeFileSync(join(own, "package.json"), JSON.stringify({ name: "vibelang", version: "0.0.99" }))
    writeFileSync(join(own, "skills", "vibelang", "SKILL.md"), text)
    const r = await vibeLang(["skills", "get", "vibelang", "--json"], bumped)
    assert.equal(r.code, 0, r.err)
    assert.deepEqual(JSON.parse(r.out), { language: "vibelang", version: "0.0.99", path: join(own, "skills", "vibelang", "SKILL.md"), text })
    assert.match((await vibeLang(["skills", "list"], bumped)).out, /^vibelang +compiler +0\.0\.99$/m)
    cpSync(installed, join(bumped, "node_modules", "tweet-fixture"), { recursive: true })
    const lang = await vibeLang(["skills", "get", "tweet-fixture"], bumped)
    assert.equal(lang.code, 3)
    assert.match(lang.err, /the installed vibelang 0\.0\.99 is outside the language's compiler range 0\.0\.15/)
  } finally {
    rmSync(bumped, { recursive: true, force: true })
  }
})

test("`skills get` prints both authoring skills, each at most 2,500 tokens; --json gives name, kind, path, text, tokens", async () => {
  for (const name of ["write-language-skill", "codebase-to-language"]) {
    const r = await vibeLang(["skills", "get", name])
    assert.equal(r.code, 0)
    assert.equal(r.out, authoringSkill(name))
    assert.equal(r.out, readFileSync(authoringSkills()[name], "utf8"))
    const json = JSON.parse((await vibeLang(["skills", "get", name, "--json"])).out)
    assert.deepEqual(json, { name, kind: "authoring", path: authoringSkills()[name], text: r.out, tokens: countTokens(r.out) })
    assert.ok(json.tokens <= 2500, `${name}: ${json.tokens} tokens`)
  }
})

test("`skills list` lists the authoring skills, the compiler's and installed languages with their kind", async () => {
  const r = await vibeLang(["skills", "list"])
  assert.equal(r.code, 0)
  const rows = r.out.trimEnd().split("\n").map((l) => l.split(/\s+/))
  assert.deepEqual(rows.map((x) => x.slice(0, 2)), [["write-language-skill", "authoring"], ["codebase-to-language", "authoring"], ["vibelang", "compiler"], ["tweet-fixture", "language"]])
  const json = JSON.parse((await vibeLang(["skills", "list", "--json"])).out)
  assert.deepEqual(json.map((s) => [s.name, s.kind]), rows.map((x) => x.slice(0, 2)))
})

test("a language named like an authoring skill cannot shadow it; unknown names and bad usage exit 2", async () => {
  const twin = join(consumer.root, "node_modules", "codebase-to-language")
  cpSync(installed, twin, { recursive: true })
  edit(join(twin, "package.json"), (j) => ({ ...j, name: "codebase-to-language", vibelang: { ...j.vibelang, name: "codebase-to-language" } }))
  const list = await vibeLang(["skills", "list"])
  assert.match(list.out, /codebase-to-language +language +0\.0\.1 \(shadowed by the authoring skill of that name\)/)
  assert.equal((await vibeLang(["skills", "get", "codebase-to-language"])).out, authoringSkill("codebase-to-language"))
  const unknown = await vibeLang(["skills", "get", "nope"])
  assert.equal(unknown.code, 2)
  assert.match(unknown.err, /No skill `nope`\. Available: write-language-skill, codebase-to-language, vibelang, tweet-fixture\./)
  assert.equal((await vibeLang(["skills", "fetch", "x"])).code, 2)
  assert.equal((await vibeLang(["skills", "get"])).code, 2)
})

test("satisfies implements the npm range forms a language's `compiler` field uses", () => {
  const yes = [["0.0.15", "0.0.15"], ["0.0.15", "=0.0.15"], ["0.0.15", "^0.0.15"], ["0.0.15", "~0.0.15"], ["0.0.15", ">=0.0.15 <0.1.0"], ["0.0.15", "0.0.x"], ["0.0.15", "*"],
    ["1.4.0", "^1.2.3"], ["0.2.9", "^0.2.3"], ["0.0.15", "0.0.14 || 0.0.15"], ["1.2.9", "~1.2.3"], ["0.5.0", "^0.x"], ["1.0.0", ">1.0.0-rc.1"]]
  const no = [["0.0.16", "^0.0.15"], ["0.0.15", "^0.0.14"], ["2.0.0", "^1.2.3"], ["0.3.0", "^0.2.3"], ["1.3.0", "~1.2.3"], ["0.0.15", ">0.0.15"], ["0.0.15", "0.1.x"], ["1.0.0-rc.1", ">=1.0.0"], ["x", "*"]]
  for (const [v, r] of yes) assert.equal(satisfies(v, r), true, `${v} ${r}`)
  for (const [v, r] of no) assert.equal(satisfies(v, r), false, `${v} ${r}`)
})
