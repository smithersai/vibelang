import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"
import { checkProperty } from "./property.mjs"

const root = fileURLToPath(new URL("../..", import.meta.url))
const testFile = "packages/create-vibelang/test/filesystem.property.test.mjs"
const command = "node --test " + testFile
const fc = {
  asyncProperty: (input, check) => () => check(input),
  check: async predicate => ({ failed: (await predicate()) === false, seed: 42, counterexamplePath: "0" })
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "property-replay-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { name: "example", rule: "nonzero", command, arbitrary: 1,
    regressions: pathToFileURL(dir + sep), env: { FC_ARTIFACT_DIR: dir } }
}

test("saved false results fail replay even when generation passes", async t => {
  const options = fixture(t)
  const file = new URL("zero.json", options.regressions)
  const record = { property: options.name, input: 0, rule: options.rule }
  for (const check of [n => n !== 0, async n => n !== 0]) {
    writeFileSync(file, JSON.stringify(record))
    await assert.rejects(checkProperty(fc, { ...options, check }), /zero.json.*returning false/)
    writeFileSync(file, JSON.stringify({ ...record, knownFailure: true, errorPattern: "returning false" }))
    await checkProperty(fc, { ...options, check })
  }
})

test("replay resolves the same test from root and npm prefix invocations", async t => {
  const options = fixture(t)
  const cwd = process.cwd()
  try {
    for (const from of [root, join(root, "packages/create-vibelang")]) {
      process.chdir(from)
      await assert.rejects(checkProperty(fc, { ...options, check: () => false }), /Replay from <repo>:/)
      const record = JSON.parse(readFileSync(join(options.env.FC_ARTIFACT_DIR, options.name, "failure.json")))
      assert.equal(resolve(from, record.replayDirectory, record.replay.split(" ").at(-1)), join(root, testFile))
    }
  } finally { process.chdir(cwd) }
})
