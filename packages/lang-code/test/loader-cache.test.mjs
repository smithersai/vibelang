// vibelang-lang-code/ext (design 5.6): `prepare` runs the hooks module's loaders through a content-hash cache under
// <root>/.vibelang/cache/loaders, written through a temporary file and a rename; the CLI uses it on every lowering.
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { check, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, scratchProject } from "vibelang-lang-cli/testing"
import { cacheKey, extension, prepareLoaders } from "../src/ext.mjs"

const scratch = scratchProject({ from: ethFixture() })
after(() => scratch.cleanup())
const cache = join(scratch.root, ".vibelang", "cache", "loaders")
const source = "contract C solidity {\n  uint256 public n;\n}\ncontract F from \"./F.sol\"\n"

test("the first lowering misses and writes the cache; the second hits it; no temporary file is left", async () => {
  const loaded = await loadLanguage({ cwd: scratch.root })
  let calls = 0
  const counted = { ...loaded, hooks: { ...loaded.hooks, loaders: { ...loaded.hooks.loaders, solidity: (i) => (calls++, loaded.hooks.loaders.solidity(i)) } } }
  const first = await prepareLoaders({ loaded: counted, file: join(scratch.root, "c.eth"), source })
  assert.deepEqual([first.hits, first.misses, calls], [0, 1, 1])
  assert.deepEqual(Object.keys(first.loaded), ["C.artifact"], "from-file inputs are left to lowerAsync")
  const second = await prepareLoaders({ loaded: counted, file: join(scratch.root, "c.eth"), source })
  assert.deepEqual([second.hits, second.misses, calls], [1, 0, 1])
  assert.deepEqual(second.loaded, first.loaded)
  const files = readdirSync(cache)
  assert.deepEqual(files.filter((f) => f.endsWith(".tmp")), [])
  assert.equal(files.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(join(cache, files[0]), "utf8")), first.loaded["C.artifact"])
})

test("the key covers the loader's version, options, header and text", async () => {
  const { language } = await loadLanguage({ cwd: scratch.root })
  const base = { loader: "solidity", header: { language: "solidity" }, text: "x", options: {} }
  const keys = new Set([base, { ...base, text: "y" }, { ...base, header: { language: "vyper" } }, { ...base, options: { optimize: true } }, { ...base, loader: "vyper" }].map((i) => cacheKey(language, i)))
  assert.equal(keys.size, 5)
  assert.match(cacheKey(language, base), /^[0-9a-f]{64}$/)
})

test("a cached failure is mapped again on a hit, and extension.prepare returns loaded results and diagnostics", async () => {
  const loaded = await loadLanguage({ cwd: scratch.root })
  const src = "contract B solidity {\n  // scripted-error: 2:3 boom\n}\n"
  const once = await extension.prepare({ loaded, file: join(scratch.root, "b.eth"), source: src })
  const twice = await extension.prepare({ loaded, file: join(scratch.root, "b.eth"), source: src })
  for (const r of [once, twice]) {
    assert.deepEqual(r.diagnostics.map((d) => [d.code, d.line, d.column, d.file]), [["SOL", 2, 3, "b.eth"]])
    assert.equal(r.loaded["B.artifact"].failed, true)
  }
})

test("vibe-lang check with the extension caches loader output under the language root", async () => {
  writeFileSync(join(scratch.root, "contracts.eth"), "contract Counter solidity {\n  uint256 public count;\n}\nexport const name: string = Counter.name\n")
  const loaded = await loadLanguage({ cwd: scratch.root })
  const r = await check(loaded, { files: ["contracts.eth"], extensions: [extension] })
  assert.deepEqual(r.diagnostics, [])
  assert.ok(existsSync(cache))
  assert.ok(readdirSync(cache).length >= 2)
})
