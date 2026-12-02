// Feature 8: health detects drift, and only drift. The seeded fixture (design 14) holds seven false claims, one of
// each kind health checks; the report must contain exactly those failures at the seeded lines, and once they are
// removed and the language is rebuilt the report passes.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { join } from "node:path"
import { health, inspectHealth } from "vibelang-lang-agent/health"
import { copy, HERE, matchSeeded, readJson, seed, unseed, verifySeededLines } from "./fixtures/health/support.mjs"

const spec = readJson(join(HERE, "seeded", "seeded.json"))
let project

before(async () => {
  project = await copy("tweet", { overlay: join(HERE, "seeded", spec.overlay), extensions: spec.extensions })
})
after(() => project?.cleanup())

test("seeded.json lists one claim of each kind, with distinct codes for the seven kinds of drift", () => {
  assert.deepEqual(spec.claims.map((c) => c.id), ["stale-example-fence", "removed-flag", "undeclared-command", "stale-marked-region", "stale-generated-file", "stale-corpus-gap", "invalid-registry-path"])
  assert.deepEqual([...new Set(spec.claims.map((c) => c.expect))].sort(), ["LK0402", "LK0501", "LK0504", "LK0505", "LK0506", "LK0508"])
})

test("the clean base passes: every claim it makes is true", async () => {
  const { loaded, context } = await project.load()
  const { report, claims } = await inspectHealth(loaded, context)
  assert.deepEqual(report.failures, [], report.failures.map((d) => `${d.file}:${d.line} ${d.code} ${d.text}`).join("\n"))
  assert.equal(report.ok, true)
  // The base's own true claims are really read: domain commands in inline spans, the enums region, the README fences.
  assert.ok(claims.some((c) => c.kind === "command" && c.text.startsWith("tweet-fixture draft")))
  assert.ok(claims.some((c) => c.kind === "region" && c.text === "enums"))
  assert.ok(claims.some((c) => c.kind === "fence" && c.file === "README.md" && c.line === 7))
})

test("the seeded copy reports exactly the seeded failures at the seeded lines", async () => {
  seed(project, spec.claims)
  try {
    assert.deepEqual(verifySeededLines(project, spec.claims), [], "each seeded text is on its declared line")
    const { loaded, context } = await project.load()
    const report = await health(loaded, context)
    const m = matchSeeded(report.failures, spec.claims)
    assert.deepEqual(m.missing, [], "every seeded claim is reported")
    assert.deepEqual(m.unexpected, [], "nothing else is reported")
    assert.equal(report.failures.length, spec.claims.length)
    assert.equal(report.ok, false)
    assert.deepEqual(report.badge, { schemaVersion: 1, label: "health", message: `${spec.claims.length} failing`, color: "red" })
    // The removed flag is reported at the flag, the undeclared command at the command word.
    const col = (id) => m.matched.find((x) => x.id === id).failure.column
    const line = (id) => project.read("README.md").split("\n")[spec.claims.find((c) => c.id === id).line - 1]
    assert.equal(col("removed-flag"), line("removed-flag").indexOf("--watch") + 1)
    assert.equal(col("undeclared-command"), line("undeclared-command").indexOf("tweet-storm`") + 1)
  } finally {
    unseed(project, spec.claims)
  }
})

test("after the seeded claims are removed and the language is rebuilt, the report passes", async () => {
  const built = await project.build()
  assert.ok(built.files.includes("generated/language.json"))
  const { loaded, context } = await project.load()
  const report = await health(loaded, context)
  assert.deepEqual(report.failures, [])
  assert.equal(report.ok, true)
  assert.deepEqual(report.badge, { schemaVersion: 1, label: "health", message: "passing", color: "brightgreen" })
  assert.equal(report.corpus.backlog.length, 1, "the fixture's own LK0102 gap stays in the backlog")
})
