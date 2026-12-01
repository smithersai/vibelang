// Property test for the release fold (`release-changes.mjs --fold`). It read
// every change entry, wrote the release notes, then deleted the entries by
// path: a correction saved to an entry in between was deleted without ever
// reaching the notes. Each run generates the entries, the saves a contributor
// makes (a correction to an entry or a new entry, well formed or not), the
// moment each lands (before the fold, or after it has read the entries and
// before it writes), and whether the fold then fails. Every saved text must
// end in the release notes or stay in docs/user/changes.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { checkProperty } from "../../scripts/testing/property.mjs"
import { changesDir, foldChanges, notesPath } from "./release-changes.mjs"

const require = createRequire(new URL("../../packages/runtime/package.json", import.meta.url))
const fc = require("fast-check")
const env = { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261130" }

const notes = [
  "# Release notes", "", "Intro.", "",
  "## 9.8.8 (unreleased)", "", "### Bugs fixed since 9.8.7", "",
  "- An older fix.", "",
  "### Upgrade from 9.8.7", "", "| Before | After and repair |", "| --- | --- |", "| `a` | `b` |", "",
  "## 9.8.7", "", "### Bugs fixed since 9.8.6", "", "- A shipped fix.", ""
].join("\n")

const names = ["alpha-fix.md", "beta-fix.md", "gamma-fix.md", "delta-rename.upgrade.md"]
// Each text is one of a kind, so finding it in the notes says which save was folded.
const body = (name, serial) => name.endsWith(".upgrade.md") ? `| \`old${serial}\` | \`new${serial}\` |\n` : `Symptom ${serial} no longer happens.\n`
const save = fc.record({
  name: fc.constantFrom(...names, "late-fix.md"),
  // A half-typed correction is still the contributor's file.
  malformed: fc.boolean(),
  early: fc.boolean()
})

test("a fold never deletes a change entry text that did not reach the release notes", { timeout: 60_000 }, async () => {
  await checkProperty(fc, {
    name: "FoldKeepsConcurrentChangeEntries",
    rule: "release-changes.mjs --fold deletes exactly the bytes it folded: an entry saved or corrected while it runs stays in docs/user/changes, and a fold that fails changes nothing.",
    command: "node --test docs/tools/release-changes-fold.property.test.mjs",
    env, numRuns: 300,
    arbitrary: fc.record({
      entries: fc.subarray(names, { minLength: 1 }),
      saves: fc.array(save, { maxLength: 3 }),
      fails: fc.boolean()
    }),
    check({ entries, saves, fails }) {
      const root = mkdtempSync(join(tmpdir(), "release-fold-"))
      try {
        const directory = join(root, changesDir)
        mkdirSync(join(root, "docs/user/src/setup"), { recursive: true })
        mkdirSync(directory, { recursive: true })
        writeFileSync(join(root, notesPath), notes)
        writeFileSync(join(directory, "README.md"), "# Unreleased changes\n")
        const current = new Map(entries.map((name, index) => [name, body(name, index)]))
        for (const [name, text] of current) writeFileSync(join(directory, name), text)
        const write = ({ name, malformed }, serial) => {
          const text = malformed ? "- half a corr\n\nection " + serial + "\n" : body(name, serial)
          writeFileSync(join(directory, name), text)
          return text
        }
        for (const [index, edit] of saves.entries()) if (edit.early && !edit.malformed) current.set(edit.name, write(edit, 100 + index))
        // What the fold reads is `current`; the late saves land once it has read.
        const late = new Map()
        let reached = false
        const failure = new Error("the notes could not be written")
        const run = () => foldChanges(root, () => {
          reached = true
          for (const [index, edit] of saves.entries()) if (!edit.early) late.set(edit.name, write(edit, 200 + index))
          if (fails) throw failure
        })
        if (fails) assert.throws(run, error => error === failure)
        else assert.deepEqual(run().map(change => change.name), [...current.keys()].sort())
        assert.ok(reached, "the fold announces its write")
        const published = readFileSync(join(root, notesPath), "utf8")
        const left = new Map(readdirSync(directory).filter(name => name !== "README.md").map(name => [name, readFileSync(join(directory, name), "utf8")]))
        if (fails) assert.equal(published, notes, "a failed fold leaves the notes byte for byte")
        for (const [name, text] of current) {
          assert.equal(published.includes(text.trim()), !fails, `${name}: the text the fold read is ${fails ? "not published" : "published"}`)
          if (fails && !late.has(name)) assert.equal(left.get(name), text, `${name} is back after the failed fold`)
        }
        for (const [name, text] of late) assert.equal(left.get(name), text, `${name}, saved while the fold ran, is still in ${changesDir}`)
        assert.deepEqual([...left.keys()].sort(), [...new Set([...late.keys(), ...(fails ? current.keys() : [])])].sort(), "nothing else is left or removed")
        assert.deepEqual(readdirSync(join(root, "docs/user")).sort(), ["changes", "src"], "no staging directory stays behind")
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })
})
