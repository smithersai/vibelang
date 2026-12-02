// Feature 8 on the eth slice (D28): a fully built scratch copy (README and hand-written SKILL with `eth` fences, the
// corpus with an LK0110 gap) passes; one seeded false claim, an `eth` fence using `1.5 days`, is the only failure, at
// its line, raised by the literal rule as LK0110 inside the fence check.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { join } from "node:path"
import { inspectHealth } from "vibelang-lang-agent/health"
import { copy, HERE, matchSeeded, readJson, seed, unseed, verifySeededLines } from "./fixtures/health/support.mjs"

const spec = readJson(join(HERE, "eth", "seeded.json"))
let project

before(async () => {
  project = await copy("eth", { extensions: spec.extensions })
})
after(() => project?.cleanup())

test("the built eth slice passes, and its fences, commands and corpus were all read", async () => {
  const { loaded, context } = await project.load()
  const { report, claims } = await inspectHealth(loaded, context)
  assert.deepEqual(report.failures, [], report.failures.map((d) => `${d.file}:${d.line} ${d.code} ${d.text}`).join("\n"))
  assert.equal(report.language, "eth-slice")
  const files = (kind) => [...new Set(claims.filter((c) => c.kind === kind).map((c) => c.file))]
  assert.deepEqual(files("fence"), ["README.md", "SKILL.md", "generated/skills/eth-slice/SKILL.md"])
  assert.ok(claims.some((c) => c.kind === "command" && c.text === "eth-slice explain ES2101"), "the language's own bin is read")
  assert.deepEqual(report.corpus, { total: 2, ok: 1, gaps: 1, pending: 0, failing: 1, backlog: [{ code: "LK0110", count: 1, files: ["corpus/gap-days.eth"] }] })
})

test("an eth fence using 1.5 days is reported, alone, at its line, caused by LK0110", async () => {
  seed(project, spec.claims)
  try {
    assert.deepEqual(verifySeededLines(project, spec.claims), [])
    const { loaded, context } = await project.load()
    const { report } = await inspectHealth(loaded, context)
    const m = matchSeeded(report.failures, spec.claims)
    assert.deepEqual(m.missing, [])
    assert.deepEqual(m.unexpected, [])
    const [d] = report.failures
    assert.equal(report.failures.length, 1)
    assert.equal(d.file, "README.md")
    assert.equal(d.line, 10)
    assert.equal(d.column, project.read("README.md").split("\n")[9].indexOf("1.5 days") + 1)
    assert.equal(d.code, "LK0501")
    assert.equal(d.cause, "LK0110", "the code the fence raised")
    assert.match(d.text, /LK0110 1\.5 days is not a whole number of seconds/)
  } finally {
    unseed(project, spec.claims)
  }
})
