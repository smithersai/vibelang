// reconcile-2 (health's contract change): checkMarkdown's LK0501 for a block that failed to check carries the code
// the block raised as `cause`, on both fixtures, so health reads it instead of matching positions itself.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { kitContext, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { checkMarkdown } from "../src/index.mjs"

const pages = fileURLToPath(new URL("./fixtures/skill/pages/", import.meta.url))
const failures = (r) => r.failures.map((d) => `${d.code} ${d.line}:${d.column} ${d.cause ?? "-"}`)

test("tweet: a broken tweet block is LK0501 with cause LK0102; an expected error that never comes has no cause", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: tweetFixture() })
  try {
    const loaded = await loadLanguage({ cwd: s.root }), context = await kitContext(loaded, { extensions: [] })
    const [broken] = await checkMarkdown(loaded, [join(pages, "broken.md")], { ...context, requireBlocks: true })
    assert.deepEqual(failures(broken), ["LK0501 14:11 LK0102"])
    writeFileSync(join(s.root, "expect.md"), "# t\n\n```tweet\n// expect-error: TW2101\nvoice A {\n  about \"x\"\n}\n```\n")
    const [expect] = await checkMarkdown(loaded, [join(s.root, "expect.md")], { ...context })
    assert.deepEqual(failures(expect), ["LK0501 3:1 -"])
  } finally {
    s.cleanup()
  }
})

test("eth: a `1.5 days` block is LK0501 with cause LK0110, and a vibe block's type error carries its TS code", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: ethFixture() })
  try {
    const loaded = await loadLanguage({ cwd: s.root }), context = await kitContext(loaded, { extensions: [] })
    writeFileSync(join(s.root, "doc.md"), "# eth\n\n```eth\nconst later = 1.5 days\n```\n\n```vibe\nconst n: number = \"s\"\n```\n")
    const [r] = await checkMarkdown(loaded, [join(s.root, "doc.md")], { ...context })
    assert.deepEqual(failures(r), ["LK0501 4:15 LK0110", "LK0501 8:7 TS2322"])
  } finally {
    s.cleanup()
  }
})
