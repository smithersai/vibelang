// node --test scripts/release/prepare.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { prepare } from "./prepare.mjs"

const repo = fileURLToPath(new URL("../../", import.meta.url))
const json = value => JSON.stringify(value, null, 2) + "\n"
const notes = "# Release notes\n\n## 9.8.7 (unreleased)\n\n### Features\n\n- New.\n\n### Bugs fixed since 9.8.6\n\n## 9.8.6\n\n- Old, as in 9.8.6.\n"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vibelang-prepare-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of ["scripts/release/prepare.mjs", "scripts/release/prepare-transaction.mjs", "scripts/release/plan.mjs", "docs/tools/release-docs.mjs", "docs/tools/release-changes.mjs", "docs/tools/release-publication-checks.mjs"]) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    cpSync(join(repo, path), join(root, path))
  }
  const files = {
    "typescript/tsc/internal/vibelang/identity.go": 'package vibelang\n\nconst Version = "9.8.6"\n\n//\tVibeLang 9.8.6 (TypeScript 7.1.0-dev)\n',
    "packages/compiler/package.json": json({ name: "vibelang", version: "9.8.6", optionalDependencies: { "vibelang-linux-x64": "9.8.6", "@smthrs/cli-win32-x64": "9.8.6" }, dependencies: { effect: "9.8.6" } }),
    "packages/compiler/bun.lock": '{\n  "workspaces": { "": { "optionalDependencies": {\n        "vibelang-linux-x64": "9.8.6",\n      } } },\n  "packages": {\n    "vibelang-runtime": ["vibelang-runtime@9.8.6", "", {}],\n  }\n}\n',
    "packages/typescript-shim/package.json": json({ name: "vibelang-typescript", version: "7.1.8006", dependencies: { vibelang: "9.8.6" } }),
    "packages/ts-mapper/package.json": json({ name: "vibelang-ts-mapper", version: "0.0.1", peerDependencies: { "vibelang-runtime": "9.8.6" } }),
    "packages/ts-mapper/bun.lock": '{\n  "workspaces": {\n    "": {\n      "name": "vibelang-ts-mapper",\n      "peerDependencies": {\n        "vibelang-runtime": "9.8.5",\n      },\n    },\n  },\n  "packages": {\n    "vibelang-runtime": ["vibelang-runtime@9.8.5", "", {}],\n  }\n}\n',
    "packages/aot-runtime/package.json": json({ name: "@vibelang/aot-runtime", version: "9.8.6" }),
    "templates/app/package.json": json({ dependencies: { "vibelang-runtime": "9.8.6", other: "9.8.6" }, devDependencies: { vibelang: "9.8.6" } }),
    "examples/hello/package.json": json({ dependencies: { "vibelang-runtime": "9.8.6" } }),
    "editors/vscode/package.json": json({ name: "vibelang", version: "9.8.6", engines: { vscode: "9.8.6" } }),
    "editors/vscode/CHANGELOG.md": "# Changelog\n\nIntro.\n\n## 9.8.6\n\n- Old.\n",
    "editors/zed/Cargo.toml": '[package]\nname = "vibelang"\nversion = "9.8.6"\n',
    "editors/zed/extension.toml": 'id = "vibelang"\nversion = "9.8.6"\n',
    "docs/user/src/setup/alpha.md": "Vibe 9.8.6 (published on npm as `vibelang`) is the official alpha.\n\n| 74 | Implemented in 9.8.6 |\n",
    "docs/user/src/setup/effect-ui.md": '```json\n{\n  "dependencies": { "effect": "4.1.6", "vibelang-runtime": "9.8.4" },\n  "devDependencies": { "vibelang": "9.8.4", "vitest": "5.1.2" }\n}\n```\n',
    "README.md": "# Vibe\n\n> [!IMPORTANT]\n> Vibe 9.8.4 is in early alpha. Read on.\n\nSince 9.8.4.\n",
    "docs/user/src/setup/release-notes.md": notes,
    "docs/user/changes/README.md": "# Unreleased changes\n",
    "docs/user/changes/a-fix.md": "Users saw a crash. Now it works.\n"
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const run = (root, ...args) => spawnSync(process.execPath, [join(root, "scripts/release/prepare.mjs"), ...args], { encoding: "utf8" })
const read = (root, path) => readFileSync(join(root, path), "utf8")

test("prepare moves the version everywhere a bump edits by hand and keeps release history", t => {
  const root = fixture(t)
  const result = run(root, "9.8.7")
  assert.equal(result.status, 0, result.stderr)
  assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /const Version = "9\.8\.7"\n\n\/\/\tVibeLang 9\.8\.7 \(/)
  const compiler = JSON.parse(read(root, "packages/compiler/package.json"))
  assert.equal(compiler.version, "9.8.7")
  assert.deepEqual(compiler.optionalDependencies, { "vibelang-linux-x64": "9.8.7", "@smthrs/cli-win32-x64": "9.8.7" })
  assert.equal(compiler.dependencies.effect, "9.8.6", "a dependency outside the release keeps its version")
  assert.match(read(root, "packages/compiler/bun.lock"), /"vibelang-linux-x64": "9\.8\.7"/)
  assert.match(read(root, "packages/compiler/bun.lock"), /"vibelang-runtime@9\.8\.6"/, "resolved registry entries are not workspace pins")
  assert.deepEqual(JSON.parse(read(root, "packages/typescript-shim/package.json")), { name: "vibelang-typescript", version: "7.1.8007", dependencies: { vibelang: "9.8.7" } })
  assert.deepEqual(JSON.parse(read(root, "packages/ts-mapper/package.json")).version, "0.0.1")
  assert.deepEqual(JSON.parse(read(root, "packages/ts-mapper/package.json")).peerDependencies, { "vibelang-runtime": "9.8.7" })
  assert.equal(JSON.parse(read(root, "packages/aot-runtime/package.json")).version, "9.8.7")
  assert.deepEqual(JSON.parse(read(root, "templates/app/package.json")), { dependencies: { "vibelang-runtime": "9.8.7", other: "9.8.6" }, devDependencies: { vibelang: "9.8.7" } })
  assert.deepEqual(JSON.parse(read(root, "examples/hello/package.json")).dependencies, { "vibelang-runtime": "9.8.7" })
  assert.deepEqual(JSON.parse(read(root, "editors/vscode/package.json")), { name: "vibelang", version: "9.8.7", engines: { vscode: "9.8.6" } })
  assert.match(read(root, "editors/vscode/CHANGELOG.md"), /^# Changelog\n\nIntro\.\n\n## 9\.8\.7\n\n- Updated language server integration for Vibe 9\.8\.7;.*\n\n## 9\.8\.6\n\n- Old\.\n$/)
  assert.equal(read(root, "editors/zed/Cargo.toml"), '[package]\nname = "vibelang"\nversion = "9.8.7"\n')
  assert.equal(read(root, "editors/zed/extension.toml"), 'id = "vibelang"\nversion = "9.8.7"\n')
  assert.equal(read(root, "docs/user/src/setup/alpha.md"), "Vibe 9.8.7 (published on npm as `vibelang`) is the official alpha.\n\n| 74 | Implemented in 9.8.6 |\n")
  assert.equal(read(root, "docs/user/src/setup/effect-ui.md"), '```json\n{\n  "dependencies": { "effect": "4.1.6", "vibelang-runtime": "9.8.7" },\n  "devDependencies": { "vibelang": "9.8.7", "vitest": "5.1.2" }\n}\n```\n', "the manual-install snippet names the release even when a past bump left it behind")
  assert.equal(read(root, "README.md"), "# Vibe\n\n> [!IMPORTANT]\n> Vibe 9.8.7 is in early alpha. Read on.\n\nSince 9.8.4.\n", "the README's alpha notice names the release, also when a past bump left it behind")
  const released = read(root, "docs/user/src/setup/release-notes.md")
  assert.match(released, /^## 9\.8\.7\n\n### Features\n\n- New\.\n\n### Bugs fixed since 9\.8\.6\n\n- Users saw a crash\. Now it works\.\n\n## 9\.8\.6\n\n- Old, as in 9\.8\.6\.\n$/m)
  assert.equal(existsSync(join(root, "docs/user/changes/a-fix.md")), false, "folded entries leave docs/user/changes")
  assert.equal(existsSync(join(root, "docs/user/changes/README.md")), true)
})

test("prepare refuses a version that is not ahead, and notes without the version's unreleased section", t => {
  // npm rejects a leading zero in a version component, and 9.8.07 compares ahead of 9.8.6.
  for (const version of ["9.8.6", "9.8.5", "9.8.7-rc.1", "latest", "9.8.07", "09.8.7", "9.08.7"]) {
    const root = fixture(t)
    const result = run(root, version)
    assert.equal(result.status, 1, version)
    assert.match(result.stderr, /is not a release ahead of 9\.8\.6/)
    assert.match(read(root, "packages/compiler/package.json"), /"version": "9\.8\.6"/)
  }
  const root = fixture(t)
  writeFileSync(join(root, "docs/user/src/setup/release-notes.md"), notes.replace(" (unreleased)", ""))
  const result = run(root, "9.8.7")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /no "## 9\.8\.7 \(unreleased\)" section/)
  assert.equal(existsSync(join(root, "docs/user/changes/a-fix.md")), true, "a refused run folds nothing")
  assert.match(read(root, "packages/compiler/package.json"), /"version": "9\.8\.6"/, "a refused run edits nothing")
})

test("prepare catches up a workspace pin a past bump left one release behind", t => {
  const root = fixture(t)
  assert.equal(run(root, "9.8.7").status, 0)
  const lock = read(root, "packages/ts-mapper/bun.lock")
  assert.match(lock, /"peerDependencies": \{\n        "vibelang-runtime": "9\.8\.7",/)
  assert.match(lock, /"vibelang-runtime@9\.8\.5"/, "resolved registry entries keep what they resolved")
})

// A snapshot of every file under root, to show a failed run changed nothing.
function tree(root, dir = "") {
  return Object.fromEntries(readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? Object.entries(tree(root, path)) : [[path, read(root, path)]]
  }))
}

test("a bump that fails late leaves the checkout untouched, so the same command succeeds once the cause is fixed", t => {
  const root = fixture(t)
  const shim = read(root, "packages/typescript-shim/package.json")
  writeFileSync(join(root, "packages/typescript-shim/package.json"), shim.replace("{", "{,"))
  let before = tree(root)
  let result = run(root, "9.8.7")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /JSON/)
  assert.deepEqual(tree(root), before, "invalid shim JSON stops the bump before it writes")
  writeFileSync(join(root, "packages/typescript-shim/package.json"), shim)

  writeFileSync(join(root, "docs/user/src/setup/release-notes.md"), notes.replace("### Bugs fixed since 9.8.6\n\n", ""))
  before = tree(root)
  result = run(root, "9.8.7")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /no `### Bugs fixed since` list/)
  assert.deepEqual(tree(root), before, "a fold that cannot place its entries stops the bump before it writes")
  writeFileSync(join(root, "docs/user/src/setup/release-notes.md"), notes)

  result = run(root, "9.8.7")
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(read(root, "packages/typescript-shim/package.json")).version, "7.1.8007")
  assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /const Version = "9\.8\.7"/)
})

const load = root => import(join(root, "scripts/release/prepare.mjs"))

test("a write that fails part-way restores the files already written and returns every claimed change entry", async t => {
  const root = fixture(t)
  writeFileSync(join(root, "docs/user/changes/b-fix.md"), "Users saw a hang. Now it ends.\n")
  const { prepare } = await load(root)
  const before = tree(root)
  let writes = 0
  assert.throws(() => prepare(root, "9.8.7", path => {
    if (++writes < 3) return
    assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /9\.8\.7/, "earlier files were already written")
    assert.equal(existsSync(join(root, "docs/user/changes/a-fix.md")), false, "the entries were already claimed")
    throw new Error("disk full writing " + path)
  }), /disk full writing/)
  assert.deepEqual(tree(root), before, "both entries and every written file are back, and no staging is left")
  assert.equal(run(root, "9.8.7").status, 0)
})

test("a change entry saved while the bump runs survives: the bump folds and deletes only the bytes it claimed", async t => {
  const root = fixture(t)
  const { prepare } = await load(root)
  const entry = join(root, "docs/user/changes/a-fix.md")
  let saved = false
  prepare(root, "9.8.7", () => { if (!saved) { saved = true; writeFileSync(entry, "Users saw a crash on Windows. Now it works.\n") } })
  assert.match(read(root, "docs/user/src/setup/release-notes.md"), /- Users saw a crash\. Now it works\.\n/, "the notes hold the wording the bump read")
  assert.equal(readFileSync(entry, "utf8"), "Users saw a crash on Windows. Now it works.\n", "the correction is still in the checkout")
  assert.equal(existsSync(join(root, ".vibelang-prepare")), false)
})

test("a bump killed between two writes is rolled back by the next run, which then completes", t => {
  for (const killAt of [1, 2, 9]) {
    const root = fixture(t)
    const before = tree(root)
    const script = `import { prepare } from ${JSON.stringify(join(root, "scripts/release/prepare.mjs"))}
      let writes = 0
      prepare(${JSON.stringify(root)}, "9.8.7", () => { if (++writes === ${killAt}) process.kill(process.pid, "SIGKILL") })`
    const killed = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" })
    assert.equal(killed.signal, "SIGKILL", killed.stderr)
    if (killAt > 1) {
      assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /const Version = "9\.8\.7"/, "the identity moved before the kill")
      assert.equal(read(root, "editors/zed/extension.toml"), 'id = "vibelang"\nversion = "9.8.6"\n', "later files did not")
    }
    assert.equal(existsSync(join(root, "docs/user/changes/a-fix.md")), false, "the entry was claimed when the process died")
    rmSync(join(root, ".vibelang-prepare.lock"))
    // A refused run still rolls the interrupted bump back.
    assert.equal(run(root, "9.8.6").status, 1)
    assert.deepEqual(tree(root), before, "kill at write " + killAt)
    spawnSync(process.execPath, ["--input-type=module", "-e", script])
    rmSync(join(root, ".vibelang-prepare.lock"))
    const result = run(root, "9.8.7")
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /rolled back an interrupted bump first/)
    assert.equal(JSON.parse(read(root, "packages/typescript-shim/package.json")).version, "7.1.8007")
    assert.match(read(root, "docs/user/src/setup/release-notes.md"), /^## 9\.8\.7\n[^]*- Users saw a crash\. Now it works\.\n/m)
    assert.equal(existsSync(join(root, "docs/user/changes/a-fix.md")), false)
    assert.equal(existsSync(join(root, ".vibelang-prepare")), false)
  }
})

test("prepare runs when its checkout is reached through a symlink", t => {
  const root = fixture(t)
  const link = mkdtempSync(join(tmpdir(), "vibelang-prepare-link-"))
  t.after(() => rmSync(link, { recursive: true, force: true }))
  symlinkSync(root, join(link, "repo"))
  const result = spawnSync(process.execPath, [join(link, "repo/scripts/release/prepare.mjs"), "9.8.7"], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /prepare: 9\.8\.6 -> 9\.8\.7/)
  assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /const Version = "9\.8\.7"/)
})

test("each lockfile section of the root workspace follows its own manifest section, and other workspaces keep their pins", t => {
  const root = fixture(t)
  mkdirSync(join(root, "packages/vite"))
  writeFileSync(join(root, "packages/vite/package.json"), json({ name: "vibelang-vite", version: "9.8.6", devDependencies: { vibelang: "9.8.6" }, peerDependencies: { vibelang: "^9.8.6" } }))
  writeFileSync(join(root, "packages/vite/bun.lock"), '{\n  "workspaces": {\n    "fixtures/app": {\n      "name": "a } brace in a string",\n      "dependencies": {\n        "vibelang": "1.0.0",\n      },\n    },\n    "": {\n      "name": "vibelang-vite",\n      "devDependencies": {\n        "vibelang": "9.8.6",\n      },\n      "peerDependencies": {\n        "vibelang": "^9.8.6",\n      },\n    },\n  },\n  "packages": {\n    "vibelang": ["vibelang@9.8.6", "", {}],\n  }\n}\n')
  const result = run(root, "9.8.7")
  assert.equal(result.status, 0, result.stderr)
  const lock = read(root, "packages/vite/bun.lock")
  assert.match(lock, /"devDependencies": \{\n        "vibelang": "9\.8\.7",/, "the exact development pin moves")
  assert.match(lock, /"peerDependencies": \{\n        "vibelang": "\^9\.8\.6",/, "the peer range keeps the manifest's range")
  assert.match(lock, /"dependencies": \{\n        "vibelang": "1\.0\.0",/, "another workspace keeps its own pin, also when it is listed before the root")
  assert.match(lock, /"vibelang@9\.8\.6"/)
})

test("prepare holds a checkout lock: a second run refuses while one is in progress and edits nothing", t => {
  const root = fixture(t)
  writeFileSync(join(root, ".vibelang-prepare.lock"), "12345\n")
  const before = tree(root)
  let result = run(root, "9.8.7")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /another prepare holds .*\.vibelang-prepare\.lock/)
  assert.deepEqual(tree(root), before, "the locked-out run edits nothing and leaves the other run's lock")
  rmSync(join(root, ".vibelang-prepare.lock"))
  result = run(root, "9.8.7")
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(join(root, ".vibelang-prepare.lock")), false, "a finished run releases its lock")
  result = run(root, "9.8.7")
  assert.equal(result.status, 1, "the second of two sequential runs sees the finished bump and refuses")
  assert.match(result.stderr, /is not a release ahead of 9\.8\.7/)
  assert.equal(existsSync(join(root, ".vibelang-prepare.lock")), false, "a refused run releases its lock")
})

test("rollback restores files atomically while preserving executable permissions", { skip: process.platform === "win32" }, t => {
  const root = fixture(t)
  const target = join(root, "typescript/tsc/internal/vibelang/identity.go")
  chmodSync(target, 0o755)
  assert.throws(() => prepare(root, "9.8.7", path => {
    if (path !== "typescript/tsc/internal/vibelang/identity.go") throw new Error("simulated crash")
  }), /simulated crash/)
  assert.equal(statSync(target).mode & 0o777, 0o755, "file mode survives rollback")
  assert.match(read(root, "typescript/tsc/internal/vibelang/identity.go"), /const Version = "9\.8\.6"/)
})
