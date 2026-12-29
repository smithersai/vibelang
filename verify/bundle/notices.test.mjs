import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { assertLanguageIcons } from "../../editors/vscode/test/icon-assertions.mjs"
import { predictions } from "../native/release.mjs"

const editor = fileURLToPath(new URL("../../editors/vscode/", import.meta.url))
const read = path => readFileSync(path, "utf8")
const manifest = JSON.parse(read(join(editor, "package.json")))

test("both icon declarations resolve to the site mark and reject changed paths or colors", () => {
  const icon = file => read(join(editor, file))
  assertLanguageIcons(manifest, icon)
  for (const theme of ["light", "dark"]) {
    for (const pattern of [/<path\b/, /<stop\b/]) {
      const changed = structuredClone(manifest)
      const files = changed.contributes.languages.find(language => language.id === "vibe").icon
      files[theme] = "changed"
      const svg = icon(manifest.contributes.languages.find(language => language.id === "vibe").icon[theme])
      assert.throws(() => assertLanguageIcons(changed, file =>
        file === "changed" ? svg.replace(pattern, "<invalid") : icon(file)), /site mark path|site gradient/)
    }
  }
})

function fixture(t) {
  const tool = process.env.VIBELANG_ESBUILD
  assert.ok(tool && isAbsolute(tool), "supply the editor's esbuild package directory")
  const pkg = JSON.parse(read(join(tool, "package.json")))
  assert.equal(pkg.name, "esbuild")
  assert.equal(pkg.version, manifest.devDependencies.esbuild)
  const root = mkdtempSync(join(tmpdir(), "vibe-notices-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, "editors/vscode")
  const write = (file, value) => {
    const target = join(cwd, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value))
  }
  const vendor = (folder, name, extra = {}) => {
    write(folder + "/package.json", { name, version: "1.0.0", license: "MIT", ...extra })
    write(folder + "/LICENSE", "Test notice for " + name)
  }
  copyFileSync(new URL("../../LICENSE", import.meta.url), join(root, "LICENSE"))
  mkdirSync(join(cwd, "scripts"), { recursive: true })
  for (const file of ["build.mjs", "grammar-notices.txt"]) {
    copyFileSync(join(editor, "scripts", file), join(cwd, "scripts", file))
  }
  vendor("node_modules/pruned", "pruned", { sideEffects: false })
  write("node_modules/pruned/index.js", 'export const unused = 0')
  write("src/extension.ts", 'import "pruned"\nexport { value } from "vscode-languageclient/node"')
  mkdirSync(join(cwd, "node_modules"), { recursive: true })
  symlinkSync(tool, join(cwd, "node_modules", "esbuild"), "junction")
  const client = "node_modules/vscode-languageclient"
  vendor(client, "vscode-languageclient")
  write(client + "/node.js", 'export const value = require("minimatch").values.join(",")')
  const match = client + "/node_modules/minimatch"
  vendor(match, "minimatch", { exports: { ".": "./index.js", "./raw": "./raw.js" } })
  write(match + "/index.js", 'exports.values = ["prebundled"]')
  // An unrelated root package must not replace the client's own version.
  vendor("node_modules/minimatch", "unrelated")
  write("node_modules/minimatch/raw.js", 'exports.values = ["unrelated"]')
  for (let i = 0; i < 4; i++) {
    const folder = "node_modules/@fixture/dep" + i
    vendor(folder, "@fixture/dep" + i)
    write(folder + "/NOTICE.txt", "Additional notice " + i)
    write(folder + "/dist/package.json", { type: "commonjs" })
    write(folder + "/dist/a.js", "exports.value = " + i)
    write(folder + "/dist/b.js", "exports.value = " + (i + 4))
  }
  const build = mask => {
    const items = Array.from({ length: 4 }, (_, i) => i).filter(i => mask & (1 << i))
    const imports = items.flatMap(i => ["a", "b"].map(file =>
      'require("@fixture/dep' + i + '/dist/' + file + '").value'))
    write(match + "/raw.js", "exports.values = [" + imports.join(",") + "]")
    const result = spawnSync(process.execPath, ["scripts/build.mjs"], { cwd, encoding: "utf8", timeout: 30000 })
    assert.ifError(result.error)
    return result
  }
  return { cwd, write, build }
}

test("esbuild contributes one complete notice per transitive package of the client-owned raw entry", t => {
  const { cwd, write, build } = fixture(t)
  const expected = predictions("Notices")
  assert.equal(expected.length, 16)
  for (const [mask, active] of expected.entries()) {
    const result = build(mask)
    assert.equal(result.status, 0, result.stderr)
    const output = execFileSync(process.execPath, ["-p", 'require("./dist/extension.js").value'], { cwd, encoding: "utf8" })
    assert.equal(output.trim(), active.flatMap(i => [i, i + 4]).join(","))
    const text = read(join(cwd, "ThirdPartyNotices.txt"))
    const owners = [...text.matchAll(/^@fixture\/dep(\d)@1\.0\.0 \(MIT\)$/gm)].map(match => Number(match[1]))
    assert.deepEqual(owners, active)
    assert.match(text, /^minimatch@1\.0\.0 \(MIT\)$/m)
    assert.doesNotMatch(text, /unrelated|esbuild@|pruned@/)
    for (let i = 0; i < 4; i++) {
      for (const line of ["Test notice for @fixture/dep" + i, "Additional notice " + i]) {
        assert.equal(text.split(line).length - 1, Number(active.includes(i)))
      }
    }
  }
  write("node_modules/@fixture/dep1/NOTICE.txt", " ")
  const refused = build(2)
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /Empty NOTICE.txt for bundled dependency @fixture\/dep1/)
})
