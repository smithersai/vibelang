// `vibe-lang test` (design 11.2, 13.4): goldens of every example and test case, then every extension's `tests` hook,
// exercised with a stub extension in a scratch copy of the tweet fixture.
import assert from "node:assert/strict"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { COMMAND_TABLE, main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { extension } from "../src/ext/dev.mjs"

const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
const vibeLang = async (argv, extensions = [extension]) => {
  const io = captureIo(project.root)
  const code = await main(argv, io, { extensions })
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const golden = (name) => join(project.root, "test", "cases", `${name}.golden.json`)

test("the extension's commands equal their rows of the command table", () => {
  assert.deepEqual(extension.commands.map((c) => c.name), ["fmt", "test"])
  for (const c of extension.commands) {
    const row = COMMAND_TABLE.find((r) => r.name === c.name)
    assert.deepEqual({ name: c.name, usage: c.usage, flags: c.flags, home: c.home }, { name: row.name, usage: row.usage, flags: row.flags, home: "vibelang-lang-dev" })
    assert.equal(typeof c.run, "function")
  }
})

test("a missing golden fails; --update writes it; then the goldens pass", async () => {
  const missing = await vibeLang(["test"])
  assert.equal(missing.code, 1)
  assert.match(missing.out, /FAIL examples\/shower-thought\.tweet\n {2}no golden test\/cases\/shower-thought\.golden\.json/)
  const update = await vibeLang(["test", "--update"])
  assert.equal(update.code, 0, update.out + update.err)
  for (const name of ["shower-thought", "launch-thread", "with-main"]) assert.ok(existsSync(golden(name)), name)
  const g = JSON.parse(readFileSync(golden("shower-thought"), "utf8"))
  assert.deepEqual(Object.keys(g), ["lowered", "declarations", "diagnostics"])
  assert.match(g.lowered, /export const ParkingLines: __tweetfixture\.TweetSpec = \{ name: "ParkingLines"/)
  assert.deepEqual(g.declarations.map((d) => d.name), ["Will", "Parking", "ParkingLines"])
  assert.deepEqual(g.diagnostics, [])
  assert.ok(!readFileSync(golden("shower-thought"), "utf8").includes(project.root))
  const pass = await vibeLang(["test"])
  assert.equal(pass.code, 0, pass.out + pass.err)
  assert.match(pass.out, /^ok {3}examples\/shower-thought\.tweet$/m)
  assert.match(pass.out, /test: 3 goldens passed, 0 failed; 0 extension steps passed, 0 failed\./)
})

test("editing an example makes its golden fail with a diff of the lowered text; --update accepts the change", async () => {
  await vibeLang(["test", "--update"])
  const file = join(project.root, "examples", "shower-thought.tweet"), before = readFileSync(file, "utf8")
  writeFileSync(file, before.replace("max 240", "max 250"))
  try {
    const r = await vibeLang(["test"])
    assert.equal(r.code, 1)
    assert.match(r.out, /FAIL examples\/shower-thought\.tweet\n {2}differs from test\/cases\/shower-thought\.golden\.json:\n {2}lowered:/)
    assert.match(r.out, /^ {2}- .*max: 240,/m)
    assert.match(r.out, /^ {2}\+ .*max: 250,/m)
    assert.match(r.out, /^ok {3}examples\/launch-thread\.tweet$/m)
  } finally {
    writeFileSync(file, before)
  }
  assert.equal((await vibeLang(["test"])).code, 0)
})

test("test cases under test/cases are checked too, with their diagnostics in the golden", async () => {
  const bad = join(project.root, "test", "cases", "seeded.tweet")
  writeFileSync(bad, 'voice V {\n  about "x"\n  colour "red"\n}\n')
  try {
    assert.equal((await vibeLang(["test"])).code, 1)
    assert.equal((await vibeLang(["test", "--update"])).code, 0)
    const g = JSON.parse(readFileSync(golden("seeded"), "utf8"))
    assert.deepEqual(g.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["LK0101 3:3"])
    assert.equal((await vibeLang(["test"])).code, 0)
  } finally {
    rmSync(bad)
    rmSync(golden("seeded"), { force: true })
  }
})

test("every extension's tests hook runs after the goldens; a failing or throwing step fails the command", async () => {
  await vibeLang(["test", "--update"])
  const calls = [], state = { fail: false, throw: false }
  const stub = {
    id: "stub",
    async tests(input) {
      calls.push({ update: input.update, live: input.live, root: input.loaded.root, io: typeof input.io.stdout })
      if (state.throw) throw new Error("stub exploded")
      return [{ id: "stub:replay one", ok: true }, { id: "stub:replay two", ok: !state.fail, detail: state.fail ? "- old line\n+ new line" : undefined }]
    },
  }
  const pass = await vibeLang(["test"], [extension, stub])
  assert.equal(pass.code, 0, pass.out)
  assert.match(pass.out, /^ok {3}stub:replay one$/m)
  assert.match(pass.out, /2 extension steps passed, 0 failed\./)
  assert.ok(pass.out.indexOf("examples/with-main.tweet") < pass.out.indexOf("stub:replay one"), "hooks run after the goldens")
  state.fail = true
  const fail = await vibeLang(["test"], [extension, stub])
  assert.equal(fail.code, 1)
  assert.match(fail.out, /^FAIL stub:replay two\n {2}- old line\n {2}\+ new line$/m)
  assert.match(fail.out, /3 goldens passed, 0 failed; 1 extension step passed, 1 failed\./)
  state.throw = true
  const threw = await vibeLang(["test"], [extension, stub])
  assert.equal(threw.code, 1)
  assert.match(threw.out, /^FAIL stub: tests\n {2}Error: stub exploded/m)
  state.throw = state.fail = false
  assert.equal((await vibeLang(["test", "--update", "--live"], [extension, stub])).code, 0)
  assert.deepEqual(calls.map((c) => [c.update, c.live]), [[false, false], [false, false], [false, false], [true, true]])
  assert.ok(calls.every((c) => c.root === project.root && c.io === "function"))
})

test("two files that would share one golden are a usage error", async () => {
  const twin = join(project.root, "test", "cases", "with-main.tweet")
  writeFileSync(twin, readFileSync(join(project.root, "examples", "with-main.tweet"), "utf8"))
  try {
    const r = await vibeLang(["test"])
    assert.equal(r.code, 2)
    assert.match(r.err, /share the golden test\/cases\/with-main\.golden\.json/)
  } finally {
    rmSync(twin)
  }
})
