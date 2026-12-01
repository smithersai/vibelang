// Planted drift for the checks that regenerate or compile: the site pages and
// the code blocks in the docs, the specification and the agent skill. These
// need bun and the built compiler (docs/tools/README.md).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { checkSiteSources, copyInputs, difference, snapshot } from "./check-site-sources.mjs"

const repository = fileURLToPath(new URL("../../", import.meta.url))

test("a user page edited without regenerating the site fails, and a site page with no source fails, in a temporary checkout", () => {
  // The drift is planted in a copy, so a contributor's edits to the checkout
  // are never overwritten, even if this test is killed part way. The live
  // checkout is never snapshotted: a contributor saving a page there while
  // this runs is not this test's business.
  const checkout = copyInputs()
  try {
    const page = join(checkout, "docs/user/src/setup/alpha.md")
    writeFileSync(page, readFileSync(page, "utf8") + "\nA planted sentence the site does not have.\n")
    writeFileSync(join(checkout, "site/src/pages/setup/planted-orphan.mdx"), "# Planted\n")
    const before = snapshot(checkout)
    const stale = checkSiteSources(checkout)
    assert.deepEqual(difference(before, snapshot(checkout)), [], "the check writes nothing into the checkout it reads")
    assert.deepEqual(stale, ["site/src/pages/setup/alpha.mdx", "site/src/pages/setup/planted-orphan.mdx"])
  } finally {
    rmSync(checkout, { recursive: true, force: true })
  }
})

test("the site check never writes to the checkout it reads", () => {
  // A file a contributor saves under site/src/pages while the check runs
  // stays, byte for byte: the generator runs in a copy.
  const checkout = copyInputs()
  try {
    const mine = join(checkout, "site/src/pages/setup/alpha.mdx")
    writeFileSync(mine, "my unsaved edit\n")
    writeFileSync(join(checkout, "site/src/pages/setup/my-new-page.mdx"), "mine\n")
    const times = () => [...snapshot(checkout).keys()].map(path => path + " " + statSync(join(checkout, path)).mtimeMs).join("\n")
    const before = times()
    const stale = checkSiteSources(checkout)
    // Not even rewritten with the same bytes: a restore would race an edit.
    assert.equal(times(), before)
    assert.ok(stale.includes("site/src/pages/setup/alpha.mdx"), stale.join("\n"))
    assert.equal(readFileSync(mine, "utf8"), "my unsaved edit\n")
    assert.equal(readFileSync(join(checkout, "site/src/pages/setup/my-new-page.mdx"), "utf8"), "mine\n")
  } finally {
    rmSync(checkout, { recursive: true, force: true })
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

// A self-contained skill: its wording is this test's, not the live SKILL.md's.
const skillFixture = body => `---\nname: vibelang\ndescription: A planted skill.\n---\n\n# Planted skill\n\n\`\`\`vibe\nfunction port(raw: string): number { return Number(raw) }\n${body}\n\`\`\`\n`

test("the agent skill's code blocks are checked from their own root, and a call the compiler rejects fails", () => {
  const root = mkdtempSync(join(tmpdir(), "docs-freshness-skill-"))
  try {
    writeFileSync(join(root, "SKILL.md"), skillFixture("export effect function loadPort(raw: string) { return try Effect.try(() => port(raw)) }"))
    const passing = snippets(root)
    assert.equal(passing.status, 0, passing.stdout + passing.stderr)
    writeFileSync(join(root, "SKILL.md"), skillFixture("export effect function loadPort(raw: string) { return try Effect.try(() => port(raw, 1, 2)) }"))
    const failing = snippets(root)
    assert.equal(failing.status, 1, failing.stdout + failing.stderr)
    // TS2554: Expected 1 arguments, but got 3.
    assert.match(failing.stdout + failing.stderr, /TS2554|Expected 1 arguments?, but got 3/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
