// node --test scripts/release/zip-times.test.mjs
// vsce lists the extension's files in no fixed order, so two packagings of one
// commit can differ only in entry order. publish.sh resumes a failed release
// only when every rebuilt tarball is byte-identical to the one npm already has.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { zipAt } from "./make-packages-fixture.mjs"
import { zipFixedTimes } from "./zip-times.mjs"

const files = {
  "extension.vsixmanifest": "<PackageManifest/>\n",
  "[Content_Types].xml": "<Types/>\n",
  "extension/dist/extension.js": "exports.activate = () => {}\n",
  "extension/readme.md": "# VibeLang\n"
}
const reversed = Object.fromEntries(Object.entries(files).reverse())

test("archives of the same files packed in another order and at another time are byte-identical", () => {
  const first = zipFixedTimes(zipAt(new Date("2026-11-08T05:04:40Z"), files))
  const second = zipFixedTimes(zipAt(new Date("2026-11-30T23:59:58Z"), reversed))
  assert.equal(Buffer.compare(first, second), 0)
})

test("the rewritten archive lists entries by name and unzips to the same files", t => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-zip-times-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "packed.vsix")
  writeFileSync(file, zipFixedTimes(zipAt(new Date("2026-11-08T05:04:40Z"), reversed)))
  execFileSync("unzip", ["-tq", file])
  const names = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n")
  assert.deepEqual(names, Object.keys(files).sort())
  execFileSync("unzip", ["-q", file, "-d", join(dir, "out")])
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(dir, "out", name), "utf8"), text)
})
