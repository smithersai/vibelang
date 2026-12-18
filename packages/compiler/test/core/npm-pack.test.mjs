import assert from "node:assert/strict"
import { test } from "node:test"
import { packedArchive } from "../../../../scripts/release/npm-pack.mjs"

const archive = { name: "@smthrs/cli-win32-x64", version: "0.0.16", filename: "smthrs-cli-win32-x64-0.0.16.tgz", files: [{ path: "package.json" }] }

test("npm pack preserves the archive metadata for arrays, keyed packages and single records", () => {
  for (const result of [[archive], { [archive.name]: archive }, archive]) {
    assert.deepEqual(packedArchive(JSON.stringify(result)), archive)
  }
})

test("npm pack must identify a single archive in the destination directory", () => {
  for (const result of [null, [], {}, [archive, archive], { a: archive, b: archive }, [{}],
    [{ filename: "../file.tgz" }], [{ filename: "sub\\file.tgz" }], [{ filename: "other.txt" }]]) {
    assert.throws(() => packedArchive(JSON.stringify(result)), /one local tarball/)
  }
})
