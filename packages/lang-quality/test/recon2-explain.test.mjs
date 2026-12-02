// reconcile-2 (design 15.4): `vibe-lang explain <rule code>` prints a failing and a passing program on each fixture
// (the foundation's explain command with quality's seededDefects behind it), and both programs are real: checked
// with every extension installed, the failing one reports that rule and the passing one checks clean.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { checkVirtual, loadExtensions, loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"

const BIN = fileURLToPath(new URL("../../lang-cli/bin/vibe-lang.mjs", import.meta.url))
const RULES = { tweet: "TW2201", eth: "ES2101" }

/** The program printed under `heading:`, its two-space indent removed. */
function section(text, heading, next) {
  const start = text.indexOf(`\n${heading}:\n`)
  assert.ok(start >= 0, `explain prints ${heading}:`)
  const body = text.slice(start + heading.length + 3, next ? text.indexOf(`\n${next}:\n`, start + 1) : undefined)
  return body.split("\n").map((l) => l.replace(/^ {2}/, "")).join("\n").trim() + "\n"
}

for (const [lang, from] of Object.entries(fixtures())) {
  const code = RULES[lang]
  test(`${lang}: explain ${code} prints a failing and a passing program, and check agrees with both`, { timeout: 300_000 }, async () => {
    const s = scratchProject({ from })
    try {
      const r = spawnSync(process.execPath, [BIN, "explain", code], { cwd: s.root, encoding: "utf8", timeout: 120_000 })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, new RegExp(`^${code}: `))
      const fails = section(r.stdout, "Fails", "Passes"), passes = section(r.stdout, "Passes")
      assert.notEqual(fails, passes)
      const loaded = await loadLanguage({ cwd: s.root }), extensions = await loadExtensions(s.root)
      const failing = await checkVirtual(loaded, { [`fails${loaded.language.extension}`]: fails }, { extensions })
      assert.equal(failing.ok, false)
      assert.deepEqual([...new Set(failing.diagnostics.filter((d) => d.category === "error").map((d) => d.code))], [code], "the failing program breaks exactly this rule")
      const passing = await checkVirtual(loaded, { [`passes${loaded.language.extension}`]: passes }, { extensions })
      assert.deepEqual(passing.diagnostics.filter((d) => d.category === "error").map((d) => `${d.code} ${d.line}:${d.column}`), [])
      assert.equal(passing.ok, true)
    } finally {
      s.cleanup()
    }
  })
}
