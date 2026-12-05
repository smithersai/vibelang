// Run: node --test docs/tools/check-placeholders.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { checkPlaceholders, findPlaceholders } from "./check-placeholders.mjs"

const script = fileURLToPath(new URL("./check-placeholders.mjs", import.meta.url))

function site(files) {
  const root = mkdtempSync(join(tmpdir(), "placeholders-"))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}

test("finds a token in a table cell of a built page", () => {
  const root = site({ "trust/index.html": "<td>Result</td>\n<td>@@FUZZ_SUMMARY@@</td>" })
  assert.deepEqual(checkPlaceholders([root]).map(e => e.replace(/^.*index\.html/, "index.html")),
    ["index.html:2: @@FUZZ_SUMMARY@@"])
})

test("finds tokens in .md and .mdx sources and every token on a line", () => {
  assert.equal(findPlaceholders("| a | @@CMP_SUMMARY@@ | @@PKG_SUMMARY@@ |", "x.md").length, 2)
  const root = site({ "a.mdx": "@@LIMITS@@\n", "b.md": "ok\n" })
  assert.equal(checkPlaceholders([root]).length, 1)
})

test("ignores diff hunk headers, e-mail-like text, and lowercase", () => {
  for (const text of ["@@ -1,3 +1,4 @@", "user@@host", "@@lower@@", "@@ A @@", "@@_X@@"]) {
    assert.deepEqual(findPlaceholders(text, "x"), [], text)
  }
})

test("the command fails on a placeholder and passes on a clean site", () => {
  const dirty = site({ "index.html": "<p>@@ACC_SUMMARY@@</p>" })
  const clean = site({ "index.html": "<p>4,144 pass</p>" })
  const bad = spawnSync(process.execPath, [script, dirty], { encoding: "utf8" })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /unfilled placeholder .*@@ACC_SUMMARY@@/)
  assert.equal(spawnSync(process.execPath, [script, clean], { encoding: "utf8" }).status, 0)
})
