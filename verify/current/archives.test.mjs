import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { platformPackage, platforms, zipAt } from "../../scripts/release/make-packages-fixture.mjs"
import { packedArchive } from "../../scripts/release/npm-pack.mjs"
import { zipFixedTimes } from "../../scripts/release/zip-times.mjs"
import { predictions } from "../native/release.mjs"

const { layouts, checks, kept, reports } = predictions("Archives")
const epoch = new Date("1985-10-26T08:15:00Z")
const payload = (i, n) => ["extension/f" + i + ".bin", Buffer.alloc(n, i + 1)]

// zipAt stores these 16-byte names with a 9-byte extended timestamp.
const centralBytes = 46 + 16 + 9
function directory(zip) {
  const end = zip.length - 22
  const start = zip.readUInt32LE(end + 16)
  const entries = Array.from({ length: zip.readUInt16LE(end + 10) }, (_, i) => {
    const p = start + centralBytes * i
    return zip.subarray(p, p + centralBytes)
  })
  return { start, end, entries }
}

test("independently permuted VSIX data and directory records rebuild to the same bytes", () => {
  assert.equal(layouts.length, 128)
  for (const [seed, offsets] of layouts.entries()) {
    const files = Array.from({ length: 2 + seed % 7 }, (_, i) => payload(i, (41 * seed + 23 * i) % 251))
    const expected = zipAt(epoch, Object.fromEntries(files))
    const original = zipAt(new Date(Date.UTC(2024, 0, seed + 1)), Object.fromEntries(files.reverse()))
    const { start, end, entries } = directory(original)
    const cut = 1 + seed % (entries.length - 1)
    const source = Buffer.concat([original.subarray(0, start), ...entries.slice(cut), ...entries.slice(0, cut), original.subarray(end)])
    const snapshot = Buffer.from(source)
    const actual = zipFixedTimes(source)
    assert.ok(actual.equals(expected), "rebuild " + seed)
    assert.ok(zipFixedTimes(actual).equals(actual))
    assert.ok(source.equals(snapshot))
    const index = directory(actual)
    assert.deepEqual([...index.entries.map(entry => entry.readUInt32LE(42)), index.start], offsets)
  }
})

function checkRewrite(input, accepted, reason) {
  const before = Buffer.from(input)
  if (accepted) assert.ok(zipFixedTimes(input).equals(before))
  else assert.throws(() => zipFixedTimes(input), reason)
  assert.ok(input.equals(before))
}

const pair = n => zipAt(epoch, {
  "extension/f0.bin": Buffer.alloc(9, n),
  "extension/f1.bin": Buffer.alloc(9, n + 1)
})

test("a prefix on an empty archive cannot disappear on rebuild", () => {
  assert.equal(checks.length, 32)
  for (const [n, [accepted]] of checks.entries()) {
    const empty = zipAt(epoch, {})
    checkRewrite(empty, true)
    empty.writeUInt32LE(n + 1, 16)
    checkRewrite(Buffer.concat([Buffer.alloc(n + 1, n), empty]), accepted, /before the first local header/)
  }
})

test("additional bytes after the VSIX directory cannot disappear on rebuild", () => {
  for (const [n, [, accepted]] of checks.entries()) {
    const zip = pair(n)
    const { end } = directory(zip)
    const gap = Buffer.alloc(n + 1, n)
    for (const included of [true, false]) {
      const tail = Buffer.from(zip.subarray(end))
      if (included) tail.writeUInt32LE(tail.readUInt32LE(12) + gap.length, 12)
      checkRewrite(Buffer.concat([zip.subarray(0, end), gap, tail]), accepted, /between the central directory/)
    }
  }
})

test("two central entries cannot share a local archive record", () => {
  for (const [n, [, , duplicate, intact]] of checks.entries()) {
    const zip = pair(n)
    const { entries } = directory(zip)
    // Keep the record lengths identical while varying both payloads.
    checkRewrite(zip, intact)
    entries[1].writeUInt32LE(0, 42)
    checkRewrite(zip, duplicate, /duplicate local header offset/)
  }
})

const names = platforms.map(platformPackage)
test("pack reports preserve metadata across platform subsets and report shapes", () => {
  assert.equal(kept.length, 64)
  for (const [mask, ids] of kept.entries()) {
    const files = names.flatMap((name, i) => mask & 1 << i ? [] : [{ path: name, size: mask + i }])
    const name = names[mask % names.length]
    const filename = name.replace("@", "").replace("/", "-") + "-1.2." + mask + ".tgz"
    const record = { name, filename, files, version: "1.2." + mask }
    for (const [count, selected] of reports[mask].entries()) {
      const rows = Array.from({ length: count }, (_, i) => ({
        ...record, name: "vibelang-" + (mask + i), filename: "vibelang-" + (mask + i) + ".tgz"
      }))
      for (const shape of [rows, Object.fromEntries(rows.map(row => [row.name, row]))]) {
        const parse = () => packedArchive(JSON.stringify(shape))
        if (selected === null) assert.throws(parse, /one local tarball/)
        else assert.equal(parse().name, "vibelang-" + selected)
      }
    }
    for (const shape of [record, { [name]: record }, [record]]) {
      const parsed = packedArchive(JSON.stringify(shape))
      assert.deepEqual(parsed, record)
      assert.deepEqual(parsed.files.map(f => f.path), ids.map(i => names[i]))
    }
  }
})

// Keep npm's real file creation and metadata. Vary only its report envelope.
// The shim uses the original PATH to delegate to the system npm exactly once.
const shim = [
  "#!/usr/bin/env node",
  'const { execFileSync } = require("node:child_process")',
  'require("node:fs").appendFileSync(process.env.PACK_LOG, "pack\\n")',
  'const result = JSON.parse(execFileSync("npm", process.argv.slice(2), {',
  '  env: { ...process.env, PATH: process.env.ORIGINAL_PATH }, encoding: "utf8"',
  '}))',
  'const record = result.filename ? result : Object.values(result)[0]',
  'const reports = { single: record, keyed: { [record.name]: record }, array: [record] }',
  'console.log(JSON.stringify(reports[process.env.REPORT]))'
].join("\n")

for (const format of ["single", "keyed", "array"]) test("repack CLI accepts " + format + " npm reports without changing editor bytes",
  { skip: process.platform === "win32", timeout: 60000 }, t => {
    const root = mkdtempSync(join(tmpdir(), "release packs-"))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const source = join(root, "source")
    mkdirSync(join(source, "editor"), { recursive: true })
    const version = "0.0.1"
    const packages = names.map(name => ({ name, version }))
    const optionalDependencies = Object.fromEntries(names.map(name => [name, version]))
    const plugin = Object.fromEntries(names.map((name, i) =>
      [platforms[i], { reference: "npm:" + name + "@" + version + "/bin/vibelang" }]))
    const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n")
    save(join(source, "package.json"), { name: "vibelang", version, optionalDependencies })
    save(join(source, "dprint-plugin.json"), plugin)
    const editor = join(source, "editor/vibelang.vsix")
    const files = [payload(0, 17), payload(1, 129), payload(2, 3)]
    const env = { ...process.env, npm_config_offline: "true", npm_config_cache: join(root, "cache"), PACK_LOG: join(root, "pack.log") }
    const build = (year, order) => {
      writeFileSync(editor, zipFixedTimes(zipAt(new Date(Date.UTC(year, 0)), Object.fromEntries(order))))
      return packedArchive(execFileSync("npm", ["pack", source, "--json", "--ignore-scripts", "--silent"], {
        cwd: root, encoding: "utf8", env
      }))
    }
    const first = build(2024, files)
    const tarball = join(root, first.filename)
    const full = readFileSync(tarball)
    const rebuilt = build(2025, [...files].reverse())
    assert.equal(rebuilt.filename, first.filename)
    assert.ok(readFileSync(tarball).equals(full), "rebuilding changed the published tarball")
    const entry = { name: "vibelang", version, file: first.filename }
    save(join(root, "manifest.json"), { version, packages: [...packages, entry] })
    writeFileSync(join(root, "npm"), shim, { mode: 0o755 })
    const extract = path => execFileSync("tar", ["-xOzf", tarball, "package/" + path])
    const script = fileURLToPath(new URL("../../scripts/release/repack.mjs", import.meta.url))
    for (const mask of [31, 63, 9, 0]) {
      const skip = names.filter((_, i) => mask & 1 << i).join(", ")
      const run = spawnSync(process.execPath, [script, root], { cwd: root, encoding: "utf8",
        env: { ...env, PATH: root + delimiter + env.PATH, ORIGINAL_PATH: env.PATH, REPORT: format, VIBELANG_SKIP: skip } })
      assert.ifError(run.error)
      assert.equal(run.status, 0, run.stderr)
      const remaining = kept[mask].map(i => names[i])
      const pkg = JSON.parse(extract("package.json"))
      assert.deepEqual(Object.keys(pkg.optionalDependencies ?? {}), remaining)
      assert.deepEqual(Object.keys(JSON.parse(extract("dprint-plugin.json"))), kept[mask].map(i => platforms[i]))
      assert.ok(extract("editor/vibelang.vsix").equals(zipAt(epoch, Object.fromEntries(files))))
    }
    assert.equal(readFileSync(env.PACK_LOG, "utf8"), "pack\n".repeat(3), "restoring must not pack again")
    assert.ok(readFileSync(tarball).equals(full), "clearing the skip list must restore the assembled archive")
  })
