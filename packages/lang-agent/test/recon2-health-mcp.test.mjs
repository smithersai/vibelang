// reconcile-2 (design 15.4): on a scratch copy of each fixture with every extension installed and `vibe-lang build`
// run, `health` passes, and the MCP server's `skill` tool returns exactly generated/skills/<name>/SKILL.md. Also the
// corpus marker is read with the kit's scanner (D26): a `// corpus:` comment after code on line 1 is no marker.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { BIN, startServer } from "./fixtures/mcp/client.mjs"

const vibeLang = (cwd, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", timeout: 300_000 })

for (const [lang, from] of Object.entries(fixtures())) {
  test(`${lang}: health passes on the fully built tree and the MCP skill tool serves the generated SKILL.md`, { timeout: 600_000 }, async () => {
    const s = scratchProject({ from })
    let server
    try {
      const build = vibeLang(s.root, "build")
      assert.equal(build.status, 0, build.stderr)
      assert.equal(vibeLang(s.root, "build", "--check").status, 0)
      const health = vibeLang(s.root, "health", "--json")
      assert.equal(health.status, 0, `${health.stdout}${health.stderr}`)
      const report = JSON.parse(health.stdout)
      assert.equal(report.ok, true)
      assert.deepEqual(report.failures, [])
      assert.ok(report.claims > 0, "health checked claims")

      const { language } = await loadLanguage({ cwd: s.root })
      const skill = readFileSync(join(s.root, "generated/skills", language.name, "SKILL.md"), "utf8")
      server = startServer(s.root, ["--stdio"])
      await server.initialize()
      const r = await server.call("skill")
      assert.ok(!r.isError, JSON.stringify(r.json ?? r.error))
      assert.equal(r.json.text, skill, "the skill tool's text equals the file build wrote")
      assert.ok(r.json.tokens <= r.json.budget)
    } finally {
      if (server) await server.close()
      s.cleanup()
    }
  })
}

test("a corpus file whose `// corpus:` comment follows code on line 1 has no marker (LK0506)", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: fixtures().tweet })
  try {
    const path = join(s.root, "corpus/recon2-trailing.tweet")
    writeFileSync(path, "const n = 1 // corpus: ok\n")
    const health = vibeLang(s.root, "health", "--json")
    const failures = JSON.parse(health.stdout).failures.filter((d) => d.file === "corpus/recon2-trailing.tweet")
    assert.deepEqual(failures.map((d) => d.code), ["LK0506"])
    writeFileSync(path, "// corpus: ok\nconst n = 1\n")
    const marked = JSON.parse(vibeLang(s.root, "health", "--json").stdout).failures.filter((d) => d.file === "corpus/recon2-trailing.tweet")
    assert.deepEqual(marked, [], "a marker on its own line is read")
  } finally {
    s.cleanup()
  }
})
