import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { prepare } from "../../scripts/release/prepare.mjs"
import { apply, recover, stagingName } from "../../scripts/release/prepare-transaction.mjs"
import { predictions } from "../native/release.mjs"

const identity = "typescript/tsc/internal/vibelang/identity.go"
const notes = "docs/user/src/setup/release-notes.md"
const entry = "docs/user/changes/edit.md"
const cli = "scripts/release/prepare.mjs"
const previous = "1.2.3", next = "1.2.4"
const [retries, [pins, notices]] = predictions("Prepare")

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "prepare retry-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const read = path => readFileSync(join(root, path), "utf8")
  write(identity, 'const Version = "1.2.3"\n')
  write(notes, "## 1.2.4 (unreleased)\n\n### Bugs fixed since 1.2.3\n\n## 1.2.3\n\n- History.\n")
  write(entry, "The old change.\n")
  write("README.md", "> Vibe 1.2.1 is in early alpha.\n\nSince 1.2.1.\n")
  return { root, read, write }
}

test("rollback after each possible write preserves concurrent edits and deletions", t => {
  const { root, read, write } = fixture(t)
  const paths = ["a", "b", "c", "d"]
  const plan = new Map([...paths, "sentinel"].map(p => [p, { before: "1", after: "2" }]))
  assert.equal(retries.length, 5 * 81)
  for (const [index, expected] of retries.entries()) {
    const cut = Math.floor(index / 81), mask = index % 81
    for (const path of paths) write(path, "1")
    // Interrupt the real journal before the next write, including the cut
    // after all four targets by appending a sentinel that is never written.
    let step = 0
    assert.throws(() => apply(root, plan, () => {
      if (step++ === cut) throw new Error("interrupted")
    }), /interrupted/)
    const restored = []
    for (const [i, path] of paths.entries()) {
      assert.equal(read(path), i < cut ? "2" : "1")
      const edit = Math.floor(mask / 3 ** i) % 3
      if (edit === 1) write(path, "3")
      else if (edit === 2) rmSync(join(root, path))
      else if (i < cut) restored.push(path)
    }
    assert.deepEqual(recover(root), { restored, returned: [] })
    const snapshot = () => paths.map(p => existsSync(join(root, p)) ? Number(read(p)) : null)
    assert.deepEqual(snapshot(), expected, "retry " + index)
    assert.deepEqual(recover(root), { restored: [], returned: [] })
    assert.deepEqual(snapshot(), expected)
  }
})

test("an open reader sees the complete pre-rollback bytes while a new reader sees the original file",
  { skip: process.platform === "win32" }, t => {
    const { root, read, write } = fixture(t)
    const path = join(root, "program")
    write("program", "before")
    chmodSync(path, 0o700)
    const file = { before: "before", after: "after".repeat(4096) }
    const plan = new Map([["program", file], ["sentinel", file]])
    assert.throws(() => apply(root, plan, name => {
      if (name === "sentinel") throw new Error("interrupt")
    }), /interrupt/)
    const fd = openSync(path, "r")
    try {
      recover(root)
      assert.equal(read("program"), file.before)
      assert.equal(statSync(path).mode & 0o777, 0o700)
      assert.ok(readFileSync(fd, "utf8") === file.after, "rollback wrote through an existing file handle")
    } finally { closeSync(fd) }
  })

test("an invalid late manifest leaves earlier files untouched and returns the claimed entry", t => {
  const { root, read, write } = fixture(t)
  write("packages/a/package.json", '{"version":"1.2.3"}')
  write("packages/typescript-shim/package.json", '{"version":"7.1.0",}')
  assert.throws(() => prepare(root, next), SyntaxError)
  assert.equal(read(identity), 'const Version = "1.2.3"\n')
  assert.equal(read("packages/a/package.json"), '{"version":"1.2.3"}')
  assert.equal(read(entry), "The old change.\n")
  assert.equal(existsSync(join(root, stagingName)), false)
})

const versions = ["1.2.1", previous, "^1.0.0", "workspace:*", next]
const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]

function workspace(write, mask, position, values) {
  const folder = "packages/app-" + mask
  const manifest = { name: "app-" + mask, version: previous }
  const target = {}
  const sibling = { description: 'Keep } and "quoted" names' }
  const expected = {}
  for (const [i, section] of sections.entries()) {
    const kind = Math.floor(mask / 4 ** i) % 4
    manifest[section] = kind === 0 ? {} : { vibelang: versions[kind] }
    target[section] = { vibelang: versions[0], other: previous }
    sibling[section] = { vibelang: previous }
    expected[section] = { vibelang: versions[values[i]], other: previous }
  }
  const workspaces = [["a", sibling], ["b", sibling]]
  workspaces.splice(position, 0, ["", target])
  const lock = { workspaces: Object.fromEntries(workspaces), packages: { vibelang: ["vibelang@" + previous] } }
  write(folder + "/package.json", JSON.stringify(manifest))
  const path = folder + "/bun.lock"
  write(path, JSON.stringify(lock, null, mask % 3))
  lock.workspaces[""] = expected
  return [path, JSON.stringify(lock, null, mask % 3)]
}

test("a stale root lock follows each section independently at every workspace position", t => {
  const { root, read, write } = fixture(t)
  assert.equal(pins.length, 256)
  const locks = pins.map((values, mask) => workspace(write, mask, mask % 3, values))
  const writes = []
  const result = prepare(root, next, path => writes.push(path))
  for (const [path, expected] of locks) assert.equal(read(path), expected, path)
  assert.deepEqual(writes, result.files)
  assert.equal(new Set(writes).size, writes.length, "at most one write per path")
  // Every manifest changes, only the all-missing case leaves its lock intact.
  assert.equal(writes.length, 256 + 255 + 3)
})

test("only the first alpha notice advances when an old release is quoted later", t => {
  assert.equal(notices.length, 64)
  for (const [i, expected] of notices.entries()) {
    const { root, read, write } = fixture(t)
    const history = patch => "Since 1.1." + patch + "."
    const quote = "> Vibe 1.1." + i + " is in early alpha. Read on."
    const lines = [...Array.from({ length: i % 8 }, (_, n) => history(n)), quote, history(i), quote]
    write("README.md", lines.join("\n"))
    prepare(root, next)
    const output = read("README.md")
    const versions = Array.from(output.matchAll(/1\.(\d+)\.(\d+)/g), ([text, minor, patch]) =>
      text === next ? 100 : minor === "1" ? Number(patch) : null)
    assert.deepEqual(versions, expected)
    lines[i % 8] = "> Vibe " + next + " is in early alpha. Read on."
    assert.equal(output, lines.join("\n"))
  }
})

function install(root) {
  for (const name of [cli, "scripts/release/plan.mjs", "scripts/release/prepare-transaction.mjs",
    "docs/tools/release-docs.mjs", "docs/tools/release-changes.mjs", "docs/tools/release-publication-checks.mjs"]) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    copyFileSync(new URL("../../" + name, import.meta.url), join(root, name))
  }
}

test("the CLI recovers interrupted bumps, folds a replacement once and catches up stale pins and notices", t => {
  for (const cut of [0, 1, 2, 3, 4]) {
    const { root, read, write } = fixture(t)
    install(root)
    const [path, expected] = workspace(write, 57, cut % 3, pins[57])
    const interrupt = spawnSync(process.execPath, ["--input-type=module", "-e", [
      'import { prepare } from "./scripts/release/prepare.mjs"',
      "let i = 0",
      "prepare(process.cwd(), '1.2.4', () => { if (i++ === " + cut + ") process.exit(42) })"
    ].join("\n")], { cwd: root, encoding: "utf8", timeout: 15000 })
    assert.ifError(interrupt.error)
    assert.equal(interrupt.status, 42, interrupt.stderr)
    assert.equal(existsSync(join(root, entry)), false)
    write(entry, "The edited change.\n")
    const run = () => execFileSync(process.execPath, [cli, next], { cwd: root, encoding: "utf8", stdio: "pipe" })
    assert.throws(run, /another prepare holds/)
    // This is the documented manual step after confirming the owner has exited.
    rmSync(join(root, ".vibelang-prepare.lock"))
    assert.match(run(), /folded 1 change entries/)
    assert.equal(read(identity), 'const Version = "1.2.4"\n')
    assert.equal(read(path), expected)
    assert.equal(read("README.md"), "> Vibe 1.2.4 is in early alpha.\n\nSince 1.2.1.\n")
    assert.equal(read(notes), "## 1.2.4\n\n### Bugs fixed since 1.2.3\n\n- The edited change.\n\n## 1.2.3\n\n- History.\n")
    assert.equal(existsSync(join(root, entry)), false)
    assert.equal(existsSync(join(root, stagingName)), false)
  }
})
