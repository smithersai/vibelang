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
// general-purpose bit 3 set, the local header's CRC and sizes zeroed, and a
// signed data descriptor after each entry's data that alone carries them.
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
    local.fill(0, 14, 26)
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
  assert.equal(packed.length, streamed.length, "the rewrite keeps every byte")
  // Each payload is followed by its own descriptor: signature, CRC, sizes.
  const eocd = packed.length - 22
  for (let i = 0, at = packed.readUInt32LE(eocd + 16); i < packed.readUInt16LE(eocd + 10); i++) {
    const local = packed.readUInt32LE(at + 42)
    assert.equal(packed.readUInt32LE(local + 14), 0, "the local header carries no CRC")
    const data = local + 30 + packed.readUInt16LE(local + 26) + packed.readUInt16LE(local + 28) + packed.readUInt32LE(at + 20)
    assert.equal(packed.readUInt32LE(data), 0x08074b50, `descriptor signature after entry ${i}`)
    assert.equal(Buffer.compare(packed.subarray(data + 4, data + 16), packed.subarray(at + 16, at + 28)), 0, `descriptor CRC and sizes of entry ${i}`)
    at += 46 + packed.readUInt16LE(at + 28) + packed.readUInt16LE(at + 30) + packed.readUInt16LE(at + 32)
  }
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

test("an end record whose directory size alone disagrees with the directory is refused", () => {
  const zip = Buffer.from(zipAt(new Date("2026-11-08T05:04:40Z"), files))
  const eocd = zip.length - 22
  zip.writeUInt32LE(zip.readUInt32LE(eocd + 12) + 2, eocd + 12)
  assert.throws(() => zipFixedTimes(zip), /between the central directory and its end record/)
})

test("an empty archive with bytes before its end record is refused, not stripped", () => {
  const stub = Buffer.from("#!/bin/sh\nexit 0\n")
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt32LE(stub.length, 16)
  assert.throws(() => zipFixedTimes(Buffer.concat([stub, end])), /data before the first local header/)
  const empty = Buffer.from(end); empty.writeUInt32LE(0, 16)
  assert.equal(Buffer.compare(zipFixedTimes(empty), empty), 0, "an empty archive with nothing before it is kept")
})

test("an archive with duplicate local header offsets is refused", () => {
  const dup = Buffer.from(zipAt(new Date("2026-11-08T05:04:40Z"), files))
  const eocd = dup.length - 22
  const directory = dup.readUInt32LE(eocd + 16)
  const firstLen = 46 + dup.readUInt16LE(directory + 28) + dup.readUInt16LE(directory + 30) + dup.readUInt16LE(directory + 32)
  // Point the second central header at the first entry's local header offset (0).
  dup.writeUInt32LE(0, directory + firstLen + 42)
  assert.throws(() => zipFixedTimes(dup), /duplicate local header offset/)
})
