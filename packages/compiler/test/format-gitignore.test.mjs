import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import fc from "fast-check"

// vibelang-format's own discovery (the default scan, a directory or a glob)
// honors .gitignore files as dprint's does; a file named on the command line
// is formatted even when ignored.
const standalone = fileURLToPath(new URL("../bin/vibelang-format", import.meta.url))
const env = { ...process.env, VIBELANG_DISABLE_CACHE: "1" }
const format = (root, args) => spawnSync(process.execPath, [standalone, ...args], { cwd: root, env, encoding: "utf8", timeout: 60000 })
const git = (root, args, input) => spawnSync("git", args, { cwd: root, input, encoding: "utf8" })
const hasGit = git(tmpdir(), ["--version"]).status === 0
const unformatted = "export   const value=42;\n"
const formatted = "export const value = 42\n"
// The files --check names, as forward-slash paths relative to root.
const reported = result => result.stderr.split(/\r?\n/).filter(line => line.endsWith(": needs formatting"))
  .map(line => line.slice(0, -": needs formatting".length).replace(/\\/g, "/").replace(/^\.\//, "")).sort()

test("--check skips a git-ignored file but still checks it when named", () => {
  const root = mkdtempSync(join(tmpdir(), "vibelang-format-gitignore-"))
  try {
    if (hasGit) git(root, ["init", "-q", "."])
    writeFileSync(join(root, ".gitignore"), "*.gen.vibe\n")
    writeFileSync(join(root, "x.gen.vibe"), unformatted)
    writeFileSync(join(root, "tracked.vibe"), formatted)
    for (const args of [["--check"], ["--check", "."], ["--check", "*.vibe"]]) {
      const result = format(root, args)
      assert.equal(result.status, 0, JSON.stringify(args) + "\n" + result.stdout + result.stderr)
      assert.deepEqual(reported(result), [])
    }
    const written = format(root, ["--write"])
    assert.equal(written.status, 0, written.stderr)
    assert.equal(readFileSync(join(root, "x.gen.vibe"), "utf8"), unformatted, "the default scan leaves an ignored file alone")
    const named = format(root, ["--check", "x.gen.vibe"])
    assert.equal(named.status, 1, named.stderr)
    assert.deepEqual(reported(named), ["x.gen.vibe"])
    assert.equal(format(root, ["--write", "x.gen.vibe"]).status, 0)
    assert.equal(readFileSync(join(root, "x.gen.vibe"), "utf8"), formatted, "a named ignored file is formatted")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Trees of tracked and ignored .vibe and .vibex files under nested .gitignore
// files; git check-ignore decides which are tracked.
const directories = ["", "a/", "b/", "gen/", "a/gen/", "a/deep/"]
const names = ["top.vibe", "x.gen.vibe", "keep.gen.vibe", "b.vibe", "c.vibex"]
const rules = ["*.gen.vibe", "!keep.gen.vibe", "gen/", "/top.vibe", "top.vibe", "deep/", "**/b.vibe", "*.vibex", "# a comment", "a/deep"]
const tree = fc.record({
  files: fc.uniqueArray(fc.record({ dir: fc.constantFrom(...directories), name: fc.constantFrom(...names), clean: fc.boolean() }),
    { minLength: 1, maxLength: 10, selector: file => file.dir + file.name }),
  ignores: fc.uniqueArray(fc.record({ dir: fc.constantFrom("", "a/", "b/", "a/gen/"), lines: fc.array(fc.constantFrom(...rules), { maxLength: 3 }) }),
    { maxLength: 3, selector: ignore => ignore.dir }),
  cwd: fc.constantFrom("", "a/"),
})

test("--check reports exactly the tracked unformatted files of a tree with nested .gitignore files", { skip: !hasGit && "git is not installed" }, () => {
  fc.assert(fc.property(tree, ({ files, ignores, cwd }) => {
    const root = mkdtempSync(join(tmpdir(), "vibelang-format-gitignore-property-"))
    try {
      git(root, ["init", "-q", "."])
      for (const file of files) {
        mkdirSync(join(root, file.dir), { recursive: true })
        writeFileSync(join(root, file.dir, file.name), file.clean ? formatted : unformatted)
      }
      for (const ignore of ignores) {
        mkdirSync(join(root, ignore.dir), { recursive: true })
        writeFileSync(join(root, ignore.dir, ".gitignore"), ignore.lines.join("\n") + "\n")
      }
      const paths = files.map(file => file.dir + file.name)
      const ignored = new Set(git(root, ["check-ignore", "--stdin"], paths.join("\n") + "\n").stdout.split(/\r?\n/).filter(Boolean))
      const expected = files.filter(file => !file.clean && file.dir.startsWith(cwd) && !ignored.has(file.dir + file.name))
        .map(file => (file.dir + file.name).slice(cwd.length)).sort()
      const base = join(root, cwd)
      mkdirSync(base, { recursive: true })
      const result = format(base, ["--check"])
      assert.deepEqual(reported(result), expected, result.stderr)
      assert.equal(result.status, expected.length ? 1 : 0, result.stderr)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }), { seed: 20261201, numRuns: 200 })
})
