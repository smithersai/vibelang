// Property tests for `docs-freshness.mjs --acknowledge`. Two acknowledgments
// in one checkout could both read the ledger before either wrote it, and the
// later writer discarded the other's entry; a write cut short left truncated
// JSON. The first property generates the acknowledgments (areas, notes or
// exemptions, in any order) and the moment each next one starts inside the
// one before it: before its lock, between its reads, or after it. The second
// generates the byte at which a write is killed.
import assert from "node:assert/strict"
import * as fs from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { checkProperty } from "../../scripts/testing/property.mjs"
import { ledgerPath } from "./docs-freshness-landed.mjs"
import { recordAcknowledgment } from "./docs-freshness-ledger.mjs"
import { context } from "./docs-freshness.mjs"

const require = createRequire(new URL("../../packages/runtime/package.json", import.meta.url))
const fc = require("fast-check")
const env = { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261130" }
const command = "node --test docs/tools/docs-freshness-ledger.property.test.mjs"
const version = "0.0.16"
const areaNames = ["compiler", "package:planted-one", "package:planted-two", "template:planted-app"]
const noteNames = ["planted-a.md", "planted-b.md", "planted-c.md"]

/** A checkout with four shipped areas, three pending notes and no ledger yet. */
function checkout() {
  const root = fs.mkdtempSync(join(tmpdir(), "docs-freshness-ledger-"))
  const files = {
    "typescript/tsc/internal/vibelang/identity.go": `package vibelang\n\nconst Version = "${version}"\n`,
    "packages/one/package.json": '{ "name": "planted-one", "version": "0.0.16" }\n',
    "packages/one/index.js": "export const one = 1\n",
    "packages/two/package.json": '{ "name": "planted-two", "version": "0.0.16" }\n',
    "templates/planted-app/package.json": '{ "name": "app" }\n',
    "docs/user/src/setup/release-notes.md": "# Release notes\n\n## 0.0.16 (unreleased)\n",
    ...Object.fromEntries(noteNames.map(name => ["docs/user/changes/" + name, `The ${name} symptom no longer happens.\n`]))
  }
  for (const [path, content] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, path)), { recursive: true })
    fs.writeFileSync(join(root, path), content)
  }
  fs.mkdirSync(dirname(join(root, ledgerPath)), { recursive: true })
  return root
}

const how = fc.oneof(
  fc.constantFrom(...noteNames).map(note => ({ note })),
  fc.string({ minLength: 1, maxLength: 12 }).filter(reason => reason.trim() !== "").map(exempt => ({ exempt }))
)
const acknowledgment = fc.record({ area: fc.constantFrom(...areaNames), how })
// The ledger as an earlier session left it: some areas acknowledged, and a key this tool does not own.
const ledger = fc.record({
  areas: fc.dictionary(fc.constantFrom(...areaNames), fc.record({ digest: fc.constant("0000000000000000"), exempt: fc.constant("planted earlier") })),
  comment: fc.string({ maxLength: 8 })
}).map(value => JSON.stringify(value, null, 2) + "\n")

/** What an area's entry holds after `acknowledged`, in that order, on top of `entry`. */
function expectedEntry(entry, acknowledged) {
  let notes = (entry?.notes ?? []).map(note => note.file), exempt = entry?.exempt
  for (const { note, exempt: reason } of acknowledged) {
    if (note) { notes = [...notes.filter(file => file !== note), note]; exempt = undefined }
    else exempt = reason.trim()
  }
  return { notes, exempt }
}

test("acknowledgments that overlap in one checkout all reach the ledger", { timeout: 60_000 }, async () => {
  const root = checkout()
  try {
    await checkProperty(fc, {
      name: "LedgerKeepsOverlappingAcknowledgments",
      rule: "--acknowledge holds the ledger from its read to its write: an acknowledgment that starts inside another waits, and every one that succeeds is in the ledger afterwards.",
      command, env, numRuns: 300,
      arbitrary: fc.record({
        before: ledger,
        // `at` is how many reads of the checkout an acknowledgment makes before the next one starts.
        acknowledgments: fc.array(fc.record({ acknowledgment, at: fc.integer({ min: 0, max: 24 }) }), { minLength: 2, maxLength: 4 })
      }),
      check({ before, acknowledgments }) {
        fs.writeFileSync(join(root, ledgerPath), before)
        const finished = [], waiting = [], launched = new Set()
        const launch = index => {
          if (index >= acknowledgments.length || launched.has(index)) return
          launched.add(index)
          attempt(index)
        }
        // An acknowledgment that finds the ledger held waits, and runs once the holder is done.
        const attempt = index => {
          try { run(index) } catch (error) {
            if (!/holds the ledger/.test(error.message)) throw error
            waiting.push(index)
          }
        }
        const run = index => {
          const { acknowledgment: { area, how }, at } = acknowledgments[index]
          const plain = context(root)
          let reads = 0
          const reading = operation => (...args) => { if (reads++ >= at) launch(index + 1); return operation(...args) }
          const ctx = { ...plain, read: reading(plain.read), exists: reading(plain.exists), list: reading(plain.list) }
          recordAcknowledgment(ctx, version, area, how, { wait: 0 })
          finished.push(index)
          launch(index + 1)
        }
        launch(0)
        while (waiting.length) attempt(waiting.shift())
        assert.equal(finished.length, acknowledgments.length, "every acknowledgment finishes")
        const start = JSON.parse(before), end = JSON.parse(fs.readFileSync(join(root, ledgerPath), "utf8"))
        assert.equal(end.comment, start.comment, "keys the acknowledgments do not own are kept")
        for (const area of areaNames) {
          const acknowledged = finished.map(index => acknowledgments[index].acknowledgment).filter(item => item.area === area).map(item => item.how)
          if (acknowledged.length === 0) { assert.deepEqual(end.areas[area], start.areas[area], `${area} was not acknowledged and is unchanged`); continue }
          const expected = expectedEntry(start.areas[area], acknowledged)
          assert.deepEqual({ notes: (end.areas[area]?.notes ?? []).map(note => note.file), exempt: end.areas[area]?.exempt }, expected, `${area} holds every acknowledgment made for it`)
        }
        assert.deepEqual(fs.readdirSync(dirname(join(root, ledgerPath))), ["release-note-ledger.json"], "no lock or partial file stays behind")
      }
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("an acknowledgment killed while it writes leaves the ledger whole", { timeout: 60_000 }, async () => {
  const root = checkout()
  try {
    await checkProperty(fc, {
      name: "LedgerSurvivesInterruptedWrite",
      rule: "--acknowledge renames a finished ledger into place: a write that stops at any byte, or before the rename, leaves the previous ledger byte for byte.",
      command, env, numRuns: 300,
      arbitrary: fc.record({
        before: ledger, acknowledgment, next: acknowledgment,
        // Where the kill lands: this share of the file's bytes is on disk, or all of them with the rename pending.
        written: fc.option(fc.double({ min: 0, max: 0.999, noNaN: true }), { nil: undefined })
      }),
      check({ before, acknowledgment: { area, how }, next, written }) {
        const path = join(root, ledgerPath)
        fs.writeFileSync(path, before)
        const killed = new Error("killed")
        const files = {
          ...fs,
          writeFileSync(target, data) {
            if (written === undefined) return fs.writeFileSync(target, data)
            fs.writeFileSync(target, String(data).slice(0, Math.floor(String(data).length * written)))
            throw killed
          },
          renameSync(from, to) {
            if (written === undefined) throw killed
            return fs.renameSync(from, to)
          }
        }
        assert.throws(() => recordAcknowledgment(context(root), version, area, how, { wait: 0, files }), error => error === killed)
        assert.equal(fs.readFileSync(path, "utf8"), before, "the ledger is the one before the interrupted acknowledgment")
        recordAcknowledgment(context(root), version, next.area, next.how, { wait: 0 })
        const end = JSON.parse(fs.readFileSync(path, "utf8"))
        assert.deepEqual(Object.keys(end.areas).sort(), [...new Set([...Object.keys(JSON.parse(before).areas), next.area])].sort())
        assert.deepEqual(fs.readdirSync(dirname(path)), ["release-note-ledger.json"], "no lock or partial file stays behind")
      }
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("an acknowledgment that cannot get the ledger says who holds it and changes nothing", () => {
  const root = checkout()
  try {
    const path = join(root, ledgerPath)
    fs.writeFileSync(path, '{\n  "areas": {}\n}\n')
    fs.writeFileSync(path + ".lock", "")
    assert.throws(() => recordAcknowledgment(context(root), version, "compiler", { exempt: "planted" }, { wait: 60 }), /release-note-ledger\.json\.lock.*holds the ledger/)
    assert.equal(fs.readFileSync(path, "utf8"), '{\n  "areas": {}\n}\n')
    fs.rmSync(path + ".lock")
    recordAcknowledgment(context(root), version, "compiler", { exempt: "planted" })
    assert.equal(JSON.parse(fs.readFileSync(path, "utf8")).areas.compiler.exempt, "planted")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
