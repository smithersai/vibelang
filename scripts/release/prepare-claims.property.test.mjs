// Property test for scripts/release/prepare.mjs, the release bump. It read the
// change entries, folded them into the release notes, then deleted them by
// path: a correction saved to an entry in between was deleted without ever
// reaching the notes. Each run generates the entries, the saves a contributor
// makes while the bump runs (a correction or a new entry), the write before
// which each save lands, and the write at which the bump is interrupted, if
// any. Every saved text must end in the release notes or stay in
// docs/user/changes, and an interrupted bump must leave the checkout as it was
// apart from those saves.
//
// prepare.mjs arrives with the release-prep work; on a tree without it this
// file has nothing to check and says so.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { checkProperty } from "../testing/property.mjs"

const require = createRequire(new URL("../../packages/runtime/package.json", import.meta.url))
const fc = require("fast-check")
const env = { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261130" }
const changesDir = "docs/user/changes", notesPath = "docs/user/src/setup/release-notes.md"
const identityPath = "typescript/tsc/internal/vibelang/identity.go"
const notes = "# Release notes\n\n## 9.8.7 (unreleased)\n\n### Features\n\n- New.\n\n### Bugs fixed since 9.8.6\n\n- An older fix.\n\n## 9.8.6\n\n- Old, as in 9.8.6.\n"
const checkout = {
  [identityPath]: 'package vibelang\n\nconst Version = "9.8.6"\n',
  "packages/compiler/package.json": '{\n  "name": "vibelang",\n  "version": "9.8.6"\n}\n',
  "packages/runtime/package.json": '{\n  "name": "vibelang-runtime",\n  "version": "9.8.6"\n}\n',
  "templates/app/package.json": '{\n  "dependencies": { "vibelang-runtime": "9.8.6" }\n}\n',
  "editors/vscode/package.json": '{\n  "name": "vibelang",\n  "version": "9.8.6"\n}\n',
  [notesPath]: notes,
  [changesDir + "/README.md"]: "# Unreleased changes\n"
}
const names = ["alpha-fix.md", "beta-fix.md", "gamma-fix.md"]
// Each text is one of a kind, so finding it in the notes says which save was folded.
const body = serial => `Symptom ${serial} no longer happens.\n`

function tree(root, directory = "") {
  const files = new Map()
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = directory ? directory + "/" + entry.name : entry.name
    if (entry.isDirectory()) for (const [inner, text] of tree(root, path)) files.set(inner, text)
    else files.set(path, readFileSync(join(root, path), "utf8"))
  }
  return files
}
const sorted = files => [...files].sort(([left], [right]) => left < right ? -1 : 1)

test("a bump never deletes a change entry text that did not reach the release notes", { timeout: 60_000 }, async t => {
  if (!existsSync(new URL("./prepare.mjs", import.meta.url))) return t.skip("scripts/release/prepare.mjs is not on this tree")
  const { prepare } = await import("./prepare.mjs")
  await checkProperty(fc, {
    name: "PrepareKeepsConcurrentChangeEntries",
    rule: "prepare.mjs folds and deletes exactly the entry bytes it claimed: an entry saved or corrected while the bump runs stays in docs/user/changes, and an interrupted bump is undone around it.",
    command: "node --test scripts/release/prepare-claims.property.test.mjs",
    env, numRuns: 300,
    arbitrary: fc.record({
      entries: fc.subarray(names, { minLength: 1 }),
      // `at` is the bump's write (counted from 0) before which the save lands.
      saves: fc.array(fc.record({ name: fc.constantFrom(...names, "late-fix.md"), at: fc.integer({ min: 0, max: 5 }) }), { maxLength: 3 }),
      interruptedAt: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined })
    }),
    check({ entries, saves, interruptedAt }) {
      const root = mkdtempSync(join(tmpdir(), "prepare-claims-"))
      try {
        const before = new Map(Object.entries(checkout))
        for (const [index, name] of entries.entries()) before.set(`${changesDir}/${name}`, body(index))
        for (const [path, text] of before) {
          mkdirSync(dirname(join(root, path)), { recursive: true })
          writeFileSync(join(root, path), text)
        }
        const late = new Map()
        let writes = 0, interrupted = false
        const failure = new Error("interrupted")
        const run = () => prepare(root, "9.8.7", () => {
          for (const [index, save] of saves.entries()) {
            if (save.at !== writes) continue
            late.set(`${changesDir}/${save.name}`, body(100 + index))
            writeFileSync(join(root, changesDir, save.name), body(100 + index))
          }
          if (writes++ === interruptedAt) { interrupted = true; throw failure }
        })
        try { run() } catch (error) { if (error !== failure) throw error }
        assert.equal(interrupted, interruptedAt !== undefined, "the bump writes the identity, four manifests and the notes")
        const after = tree(root)
        const expected = new Map(before)
        if (!interrupted) {
          for (const name of entries) expected.delete(`${changesDir}/${name}`)
          for (const path of [identityPath, "packages/compiler/package.json", "packages/runtime/package.json", "templates/app/package.json", "editors/vscode/package.json"]) expected.set(path, before.get(path).replaceAll("9.8.6", "9.8.7"))
          expected.set(notesPath, after.get(notesPath))
          assert.match(after.get(notesPath), /^## 9\.8\.7$/m)
          for (const [index] of entries.entries()) assert.ok(after.get(notesPath).includes("- " + body(index)), `the entry text the bump read (${body(index).trim()}) is published`)
          for (const text of late.values()) assert.ok(!after.get(notesPath).includes(text.trim()), "a text saved after the bump read the entries is not published")
        }
        for (const [path, text] of late) expected.set(path, text)
        assert.deepEqual(sorted(after), sorted(expected), interrupted ? "an interrupted bump leaves the checkout as it was, with the saves made meanwhile" : "the checkout holds the bump and every save made meanwhile")
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })
})
