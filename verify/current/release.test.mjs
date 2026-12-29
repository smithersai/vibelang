import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { assembleReleaseNotes, changesDir, foldChanges, notesPath, parseChange, readReleaseNotes } from "../../docs/tools/release-changes.mjs"
import { predictions } from "../native/release.mjs"

const history = "## 0.0.16\n\n### Bugs fixed since 0.0.15\n\n- A shipped fix.\n"
const notes = version => "# Release notes\n\n## " + version + " (unreleased)\n\n### Bugs fixed since 0.0.16\n\n" + history

function temporary(t, version) {
  const root = mkdtempSync(join(tmpdir(), "changes-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "docs/user/src/setup"), { recursive: true })
  mkdirSync(join(root, changesDir))
  writeFileSync(join(root, notesPath), notes(version))
  writeFileSync(join(root, changesDir, "README.md"), "Keep\n")
  return root
}

test("stable and development releases accept sorted entries only in their unreleased section", () => {
  const changes = [parseChange("beta.md", "Second fix."), parseChange("alpha.md", "First fix.")]
  for (let i = 0; i < 128; i++) {
    const version = [i % 7, 1 + i % 31, i % 11].join(".") + (i % 2 ? "-dev." + (i >> 1) : "")
    const input = notes(version)
    assert.equal(assembleReleaseNotes(input, changes), input.replace(history, "- First fix.\n\n- Second fix.\n\n" + history))
    for (const suffix of ["", " (released)", "-dev. (unreleased)", "-dev.x (unreleased)"]) {
      const invalid = input.replace(" (unreleased)", suffix)
      assert.throws(() => assembleReleaseNotes(invalid, changes), /unreleased top section/)
    }
  }
})

test("a correction saved while folding survives either commit or rollback", t => {
  const states = predictions("Release")
  assert.equal(states.length, 64)
  const entry = id => "Correction " + id + "."
  for (const [mask, expected] of states.entries()) {
    const root = temporary(t, "0.1.0")
    const path = i => join(root, changesDir, "entry-" + i + ".md")
    const save = (i, value) => writeFileSync(path(i), entry(value))
    const slots = [0, 1, 2, 3, 4]
    for (const i of slots) save(i, i)
    const fold = () => foldChanges(root, () => {
      for (const i of slots) {
        assert.equal(existsSync(path(i)), false)
        if (mask & (1 << i)) save(i, i + 5)
      }
      if (!(mask & 32)) throw new Error("interrupted before writing")
    })
    if (mask & 32) assert.equal(fold().length, slots.length)
    else assert.throws(fold, /interrupted before writing/)
    const written = readFileSync(join(root, notesPath), "utf8")
    const actual = slots.map(i => {
      const pending = existsSync(path(i)) ? readFileSync(path(i), "utf8") : null
      assert.equal(written.includes(entry(i + 5)), false)
      if (pending !== null) assert.ok([entry(i), entry(i + 5)].includes(pending))
      return [written.includes(entry(i)) ? i : null, pending === null ? null : pending === entry(i) ? i : i + 5]
    })
    assert.deepEqual(actual, expected, "mask " + mask)
    const published = readReleaseNotes(root)
    foldChanges(root)
    assert.equal(readFileSync(join(root, notesPath), "utf8"), published)
    assert.ok(published.endsWith(history))
    assert.deepEqual(readdirSync(join(root, changesDir)), ["README.md"])
    assert.equal(foldChanges(root).length, 0)
  }
})

test("the development release publishes the same notes before and after a command-line fold", t => {
  const root = temporary(t, "0.1.0-dev.0")
  const run = (...args) => execFileSync(process.execPath, args, { cwd: root, encoding: "utf8" })
  for (const dir of ["docs/tools", "site/scripts", "site/src/pages"]) mkdirSync(join(root, dir), { recursive: true })
  for (const name of ["docs/tools/release-changes", "docs/tools/release-publication-checks",
    "site/scripts/sync-user-docs", "site/scripts/core-routes", "site/scripts/user-docs", "site/scripts/docs-markdown",
    "site/scripts/spec-docs"]) {
    copyFileSync(new URL("../../" + name + ".mjs", import.meta.url), join(root, name + ".mjs"))
  }
  writeFileSync(join(root, "docs/user/inventory.md"), [
    "## V4 sidebar in order", "### Setup", "- [Release notes](src/setup/release-notes.md)"
  ].join("\n"))
  const tool = "docs/tools/release-changes.mjs"
  const page = () => {
    // sync-user-docs imports its tool by POSIX pathname. Check the release
    // bytes directly on Windows and when the temporary URL needs escaping.
    if (process.platform === "win32" || /[ %?#]/.test(root)) return readReleaseNotes(root)
    run("site/scripts/sync-user-docs.mjs", "docs/user")
    return readFileSync(join(root, "site/src/pages/setup/release-notes.mdx"), "utf8")
  }
  writeFileSync(join(root, changesDir, "example.md"), "The plugin loads after an edit.\n")
  assert.match(run(tool, "--check"), /1 unreleased/)
  const preview = page()
  assert.equal(preview.split("- The plugin loads after an edit.").length, 2)
  assert.match(run(tool, "--fold"), /folded 1/)
  assert.match(run(tool, "--check-empty"), /0 unreleased/)
  assert.equal(page(), preview)
})
