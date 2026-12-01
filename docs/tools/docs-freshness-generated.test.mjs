// Planted drift for the checks that regenerate or compile: the site pages and
// the code blocks in the docs, the specification and the agent skill. These
// need bun and the built compiler (docs/tools/README.md).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { checkSiteSources, difference, snapshot } from "./check-site-sources.mjs"

const repository = fileURLToPath(new URL("../../", import.meta.url))

test("a user page edited without regenerating the site fails, and the check leaves the tree as it found it", () => {
  const source = join(repository, "docs/user/src/setup/alpha.md")
  const original = readFileSync(source, "utf8")
  const before = snapshot()
  try {
    writeFileSync(source, original + "\nA planted sentence the site does not have.\n")
    assert.deepEqual(checkSiteSources(), ["site/src/pages/setup/alpha.mdx"])
    assert.deepEqual(difference(before, snapshot()), [])
  } finally {
    writeFileSync(source, original)
  }
})

const snippets = root => spawnSync("bun", [join(repository, "docs/tools/check-snippets.ts"), "--root", root], { cwd: repository, encoding: "utf8", timeout: 300_000 })

test("a code block that no longer compiles fails the snippet check, as the docs, the specification and SKILL.md run it", () => {
  const root = mkdtempSync(join(tmpdir(), "docs-freshness-snippets-"))
  try {
    writeFileSync(join(root, "page.md"), "# Page\n\n```vibe\nexport effect function ok() { return 1 }\n```\n")
    const passing = snippets(root)
    assert.equal(passing.status, 0, passing.stdout + passing.stderr)
    // A type error: the form a page teaches no longer compiles. (A missing
    // name alone marks a fragment, as docs/tools/README.md describes.)
    writeFileSync(join(root, "page.md"), "# Page\n\n```vibe\nexport effect function broken(): number { return \"text\" }\n```\n")
    const failing = snippets(root)
    assert.equal(failing.status, 1, failing.stdout + failing.stderr)
    assert.match(failing.stdout + failing.stderr, /fail/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the agent skill's code blocks are checked from their own root", () => {
  const skill = readFileSync(join(repository, "packages/compiler/skills/vibelang/SKILL.md"), "utf8")
  const root = mkdtempSync(join(tmpdir(), "docs-freshness-skill-"))
  try {
    writeFileSync(join(root, "SKILL.md"), skill.replace("export effect function loadPort(raw: string) { return try Effect.try(() => port(raw)) }", "export effect function loadPort(raw: string) { return try Effect.try(() => port(raw, 1, 2)) }"))
    const failing = snippets(root)
    assert.equal(failing.status, 1, failing.stdout + failing.stderr)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
