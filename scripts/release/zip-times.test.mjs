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

// withDescriptors rewrites an archive the way a streaming writer stores it:
// general-purpose bit 3 set and a signed data descriptor after each entry's data.
function withDescriptors(zip) {
  const eocd = zip.length - 22, count = zip.readUInt16LE(eocd + 10), directory = zip.readUInt32LE(eocd + 16)
  const locals = [], centrals = []
  let offset = 0
  for (let i = 0, at = directory; i < count; i++) {
    const central = Buffer.from(zip.subarray(at, at + 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)))
    const start = central.readUInt32LE(42)
    const local = Buffer.from(zip.subarray(start, start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28) + central.readUInt32LE(20)))
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50, 0); central.copy(descriptor, 4, 16, 28)
    local.writeUInt16LE(local.readUInt16LE(6) | 8, 6); central.writeUInt16LE(central.readUInt16LE(8) | 8, 8)
    central.writeUInt32LE(offset, 42)
    locals.push(local, descriptor); centrals.push(central)
    offset += local.length + descriptor.length
    at += central.length
  }
  const end = Buffer.from(zip.subarray(eocd)); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}

test("a trailing data descriptor moves with its entry", t => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-zip-times-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const streamed = withDescriptors(zipAt(new Date("2026-11-08T05:04:40Z"), reversed))
  writeFileSync(join(dir, "streamed.vsix"), streamed)
  execFileSync("unzip", ["-tq", join(dir, "streamed.vsix")])
  const file = join(dir, "packed.vsix")
  const packed = zipFixedTimes(streamed)
  writeFileSync(file, packed)
  execFileSync("unzip", ["-tq", file])
  assert.deepEqual(execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n"), Object.keys(files).sort())
  execFileSync("unzip", ["-q", file, "-d", join(dir, "out")])
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(dir, "out", name), "utf8"), text)
  assert.equal(Buffer.compare(packed, zipFixedTimes(withDescriptors(zipAt(new Date("2026-11-30T23:59:58Z"), files)))), 0)
})

test("an archive with bytes after its central directory is refused, not truncated", () => {
  const zip = zipAt(new Date("2026-11-08T05:04:40Z"), files)
  const eocd = zip.length - 22
  // A digital signature record (0x05054b50) with two bytes of data, counted in the directory size.
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x05, 2, 0, 0xab, 0xcd])
  const end = Buffer.from(zip.subarray(eocd))
  end.writeUInt32LE(end.readUInt32LE(12) + signature.length, 12)
  assert.throws(() => zipFixedTimes(Buffer.concat([zip.subarray(0, eocd), signature, end])), /between the central directory and its end record/)
  // The same bytes, not counted in the directory size.
  assert.throws(() => zipFixedTimes(Buffer.concat([zip.subarray(0, eocd), signature, zip.subarray(eocd)])), /between the central directory and its end record/)
})
