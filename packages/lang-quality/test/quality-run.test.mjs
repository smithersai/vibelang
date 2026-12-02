// runQuality (design 10.10) on scratch copies of both fixture languages with recorded examples: no fuzz finding, every
// property ok, every seeded defect confirmed by `check`, every recorded example replayed; the corpus is on disk.
import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { passed, runQuality } from "../src/index.mjs"
import { estree, formatIdempotent, lowerTypecheck, rename, roundTrip } from "../src/quality.mjs"

const EXAMPLES = { tweet: ["shower-thought.tweet", "launch-thread.tweet"], eth: ["ledger.eth"] }

for (const name of ["tweet", "eth"]) {
  test(`${name}: runQuality passes, replays every recorded example, and keeps its corpus under test/corpus/fuzz`, async () => {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      for (const example of EXAMPLES[name]) {
        const io = captureIo(p.root)
        assert.equal(await main(["replay", `examples/${example}`, "--record", "--live"], io), 0, io.err.join(""))
      }
      const loaded = await loadLanguage({ cwd: p.root }), r = await runQuality(loaded, { seed: 3, executions: 150, programs: 4 })
      assert.deepEqual(r.fuzz.findings, [])
      assert.equal(r.fuzz.executions, 450)
      for (const [property, x] of Object.entries(r.properties)) assert.ok(x.ok && x.runs > 0, `${property}: ${JSON.stringify(r.problems[property])}`)
      assert.deepEqual(Object.keys(r.properties).sort(), ["format-idempotent", "line-count", "lower-typecheck", "never-throws", "offsets-in-range", "position-round-trip", "scanner-classification", "segments-ordered"])
      assert.deepEqual(r.defects.filter((d) => !d.ok), [])
      assert.deepEqual(r.replays.map((x) => x.example).sort(), EXAMPLES[name].map((e) => `examples/${e}`).sort())
      assert.ok(r.replays.every((x) => x.ok), JSON.stringify(r.replays))
      assert.deepEqual(r.skipped, [])
      assert.ok(passed(r))
      const corpus = join(p.root, "test", "corpus", "fuzz")
      assert.ok(existsSync(corpus) && readdirSync(corpus).length === 2, "one corpus directory per target")
    } finally {
      p.cleanup()
    }
  })
}

test("a recorded example whose stdout no longer matches fails the report", async () => {
  const p = scratchProject({ from: fixtures().tweet })
  try {
    assert.equal(await main(["replay", "examples/shower-thought.tweet", "--record", "--live"], captureIo(p.root)), 0)
    const { writeFileSync } = await import("node:fs")
    writeFileSync(join(p.root, "test", "replay", "shower-thought.stdout.txt"), "something else\n")
    const r = await runQuality(await loadLanguage({ cwd: p.root }), { seed: 1, executions: 20, programs: 1 })
    assert.deepEqual(r.replays.map((x) => [x.example, x.ok]), [["examples/launch-thread.tweet", true], ["examples/shower-thought.tweet", false]])
    assert.equal(passed(r), false)
  } finally {
    p.cleanup()
  }
})

test("the whole-program properties on their own: typecheck, format, round trip", async () => {
  for (const name of ["tweet", "eth"]) {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      const loaded = await loadLanguage({ cwd: p.root }), format = await import("vibelang-lang-dev/format")
      const tc = await lowerTypecheck(loaded, { seed: 11, programs: 5 })
      assert.ok(tc.ok && tc.runs === 5, JSON.stringify(tc.problems))
      const fmt = formatIdempotent(loaded, format, { seed: 11, programs: 5 })
      assert.ok(fmt.ok && fmt.runs === 10, JSON.stringify(fmt.problems))
      const rt = await roundTrip(loaded, { seed: 11, programs: 3 })
      assert.ok(rt.ok && rt.runs > 100, JSON.stringify(rt.problems))
    } finally {
      p.cleanup()
    }
  }
})

test("lower-then-typecheck's fast parse oracle: `--estree` reports a lowering the compiler cannot parse", () => {
  assert.deepEqual(estree("ok.tweet.vibe", "export const ok = { name: \"x\" }\n"), [])
  const bad = estree("bad.tweet.vibe", "export const broken = )( 1\n")
  assert.equal(bad.length, 1)
  assert.match(bad[0], /^bad\.tweet\.vibe --estree: .*Expression expected/)
})

test("position round trip is exact: toLowered(toSource(p)) === p on every verbatim position, a declaration's name included", async () => {
  const loaded = await loadLanguage({ cwd: fixtures().tweet }), rt = await roundTrip(loaded, { seed: 1, programs: 2 })
  assert.ok(rt.ok, JSON.stringify(rt.problems))
  const { lowerFile } = await import("vibelang-lang-cli"), { toLowered, toSource } = await import("vibelang-lang")
  const low = await lowerFile(loaded, `${loaded.root}/rt.tweet`, "voice Will {\n  about \"x\"\n}\n", { noFiles: true }), at = low.code.indexOf("const Will") + 6
  assert.equal(toLowered(low, toSource(low, at).offset).offset, at, "the constant's name, not the quoted `name` field")
})

test("rename suffixes whole identifiers only", async () => {
  const loaded = await loadLanguage({ cwd: fixtures().tweet })
  assert.equal(rename(loaded.language, 'voice V {\n  about "V"\n}\nvoice VV {\n  about "x"\n}\n', "a"), 'voice V_a {\n  about "V_a"\n}\nvoice VV_a {\n  about "x"\n}\n')
})
