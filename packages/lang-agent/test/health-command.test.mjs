// The `health [--json] [--backlog] [--write]` command of vibelang-lang-agent/ext/health (design 11.2), run through the
// real dispatcher on a built scratch copy of the tweet fixture.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { COMMAND_TABLE, EXTENSION_MODULES, main } from "vibelang-lang-cli"
import { captureIo } from "vibelang-lang-cli/testing"
import { health, healthJson, healthText } from "vibelang-lang-agent/health"
import { extension } from "vibelang-lang-agent/ext/health"
import { copy } from "./fixtures/health/support.mjs"

let project
const run = async (...argv) => {
  const io = captureIo(project.root)
  const code = await main(argv, io, { extensions: [...project.extensions, extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

before(async () => {
  project = await copy("tweet")
})
after(() => project?.cleanup())

test("the extension's one command equals its COMMAND_TABLE row, and it has no generator", () => {
  const row = COMMAND_TABLE.find((c) => c.name === "health")
  assert.equal(extension.commands.length, 1)
  const { run: _run, ...spec } = extension.commands[0]
  assert.deepEqual(spec, row)
  assert.equal(row.usage, "health [--json] [--backlog] [--write]")
  assert.equal(row.home, "vibelang-lang-agent")
  assert.equal(extension.generators, undefined, "health runs build --check, so a health generator would recurse (section 12)")
  assert.ok(EXTENSION_MODULES.includes("vibelang-lang-agent/ext/health"))
})

test("health on a built language exits 0 and prints its summary", async () => {
  const r = await run("health")
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^health tweet-fixture: passing; \d+ claims checked; corpus 2 \(1 ok, 1 gaps, 0 pending, 1 failing\)\n$/)
})

test("--json prints the same report as health(), and --backlog lists the backlog", async () => {
  const json = await run("health", "--json")
  assert.equal(json.code, 0)
  const { loaded, context } = await project.load()
  const report = await health(loaded, { ...context, extensions: [...project.extensions, extension] })
  assert.deepEqual(JSON.parse(json.out), report)
  assert.deepEqual(Object.keys(report), ["ok", "language", "hash", "claims", "failures", "corpus", "badge"])
  const backlog = await run("health", "--backlog")
  assert.equal(backlog.out, healthText(report, { backlog: true }))
  assert.match(backlog.out, /backlog: 1 failing corpus program\(s\) by code\n {2}LK0102 {5}1 {2}corpus\/gap-unquoted\.tweet\n$/)
})

test("--write writes generated/health.json without timestamps; build --check and registry --check stay clean", async () => {
  const path = join(project.root, "generated", "health.json")
  assert.equal(existsSync(path), false)
  assert.equal((await run("health", "--write")).code, 0)
  const first = readFileSync(path, "utf8")
  assert.equal((await run("health", "--write")).code, 0)
  assert.equal(readFileSync(path, "utf8"), first, "deterministic")
  const json = JSON.parse(first)
  assert.match(json["//"], /^Written by `tweet-fixture health --write` from language\.lang \([0-9a-f]{12}\)\. Do not edit\.$/)
  assert.deepEqual(json.badge, { schemaVersion: 1, label: "health", message: "passing", color: "brightgreen" })
  const { loaded } = await project.load()
  assert.equal(first, healthJson(loaded, (({ "//": _n, ...r }) => r)(json), "tweet-fixture"))
  assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}T\d{2}:|"(time|date|at|generatedAt)"\s*:/)
  assert.ok(!first.includes(project.root))
  const check = await run("build", "--check")
  assert.equal(check.code, 0, check.out + check.err)
  assert.equal((await run("registry", "--check")).code, 0)
})

test("a false claim makes health exit 1 with the diagnostic at its line; --write still writes the failing report", async () => {
  const readme = project.read("README.md")
  project.write("README.md", `${readme}\nRun \`tweet-fixture publish-due --now\`.\n`)
  try {
    const r = await run("health", "--write")
    const line = readme.split("\n").length + 1
    assert.equal(r.code, 1)
    assert.match(r.out, new RegExp(`^README\\.md:${line}:\\d+ - error LK0504: \`publish-due\` has no flag \`--now\`\\.\\n`))
    assert.match(r.out, /health tweet-fixture: 1 failing;/)
    const json = JSON.parse(project.read("generated/health.json"))
    assert.equal(json.ok, false)
    assert.deepEqual(json.badge, { schemaVersion: 1, label: "health", message: "1 failing", color: "red" })
  } finally {
    project.write("README.md", readme)
  }
})

test("usage errors exit 2, and without the extension the command names its home package", async () => {
  const bad = await run("health", "--fix")
  assert.equal(bad.code, 2)
  assert.match(bad.err, /Unknown flag --fix for `health`/)
  const io = captureIo(project.root)
  assert.equal(await main(["health"], io, { extensions: [] }), 2)
  assert.match(io.err.join(""), /"health" needs vibelang-lang-agent\. Install it and retry\./)
})
