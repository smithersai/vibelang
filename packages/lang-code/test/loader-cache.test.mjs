// vibelang-lang-code/ext (design 5.6): `prepare` runs the hooks module's loaders through a content-hash cache under
// <root>/.vibelang/cache/loaders, written through a temporary file and a rename; the CLI uses it on every lowering.
// An entry holds only while the files it depends on (a `from` file, the loader's reported inputs) are unchanged.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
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
  assert.deepEqual([first.hits, first.misses, calls], [0, 2, 2])
  assert.deepEqual(Object.keys(first.loaded), ["C.artifact", "F.source"], "a from-file input is cached too")
  const second = await prepareLoaders({ loaded: counted, file: join(scratch.root, "c.eth"), source })
  assert.deepEqual([second.hits, second.misses, calls], [2, 0, 2])
  assert.deepEqual(second.loaded, first.loaded)
  const files = readdirSync(cache)
  assert.deepEqual(files.filter((f) => f.endsWith(".tmp")), [])
  assert.equal(files.length, 2)
  const entries = files.map((f) => JSON.parse(readFileSync(join(cache, f), "utf8")))
  assert.deepEqual(entries.map((e) => e.output).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [first.loaded["C.artifact"], first.loaded["F.source"]].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
  assert.deepEqual(entries.map((e) => e.inputs).sort((a, b) => Object.keys(a).length - Object.keys(b).length), [{}, { [join(scratch.root, "F.sol")]: null }], "a from entry records its file (here missing)")
  const untrusted = await prepareLoaders({ loaded: counted, file: join(scratch.root, "c.eth"), source, noFiles: true })
  assert.deepEqual(Object.keys(untrusted.loaded), ["C.artifact"], "under noFiles a from input is left to lowerAsync (LK0111)")
})

test("a from input gets the absolute path of its file and its entry holds only while that file is unchanged", async () => {
  const loaded = await loadLanguage({ cwd: scratch.root }), seen = []
  const counted = { ...loaded, hooks: { ...loaded.hooks, loaders: { ...loaded.hooks.loaders, abi: (i) => (seen.push(i.path), loaded.hooks.loaders.abi(i)) } } }
  const abi = (name) => JSON.stringify([{ type: "function", name, inputs: [], outputs: [], stateMutability: "view" }])
  mkdirSync(join(scratch.root, "probe"), { recursive: true })
  writeFileSync(join(scratch.root, "probe", "erc.json"), abi("first"))
  const src = "abi Erc from \"./erc.json\"\n", file = join(scratch.root, "probe", "erc.eth")
  const one = await prepareLoaders({ loaded: counted, file, source: src })
  assert.deepEqual(seen, [join(scratch.root, "probe", "erc.json")])
  assert.equal(one.loaded["Erc.source"].value.abi[0].name, "first")
  const two = await prepareLoaders({ loaded: counted, file, source: src })
  assert.deepEqual([two.hits, seen.length], [1, 1])
  writeFileSync(join(scratch.root, "probe", "erc.json"), abi("second"))
  const three = await prepareLoaders({ loaded: counted, file, source: src })
  assert.deepEqual([three.hits, three.misses, seen.length], [0, 1, 2])
  assert.equal(three.loaded["Erc.source"].value.abi[0].name, "second")
})

test("the files an inline loader reports as inputs are hashed: editing one invalidates the entry", async () => {
  const loaded = await loadLanguage({ cwd: scratch.root })
  let calls = 0
  const dep = join(scratch.root, "probe", "dep.txt")
  mkdirSync(join(scratch.root, "probe"), { recursive: true })
  const reads = { ...loaded, hooks: { ...loaded.hooks, loaders: { ...loaded.hooks.loaders, solidity: () => (calls++, { value: { bytecode: readFileSync(dep, "utf8").trim() }, inputs: ["dep.txt"] }) } } }
  const src = "contract Dep solidity {\n  // uses dep.txt\n}\n", file = join(scratch.root, "probe", "dep.eth")
  writeFileSync(dep, "0x11\n")
  assert.equal((await prepareLoaders({ loaded: reads, file, source: src })).loaded["Dep.artifact"].value.bytecode, "0x11")
  assert.equal((await prepareLoaders({ loaded: reads, file, source: src })).hits, 1)
  writeFileSync(dep, "0x22\n")
  const after = await prepareLoaders({ loaded: reads, file, source: src })
  assert.deepEqual([after.hits, after.misses, calls], [0, 1, 2])
  assert.equal(after.loaded["Dep.artifact"].value.bytecode, "0x22")
})

test("two declarations with the same body get their own entries: a loader may compile the name in", async () => {
  const loaded = await loadLanguage({ cwd: scratch.root })
  const named = { ...loaded, hooks: { ...loaded.hooks, loaders: { ...loaded.hooks.loaders, solidity: (i) => ({ value: { contractName: i.declaration } }) } } }
  const src = "contract Twin solidity {\n  uint256 public same;\n}\ncontract OtherTwin solidity {\n  uint256 public same;\n}\n"
  for (let i = 0; i < 2; i++) {
    const r = await prepareLoaders({ loaded: named, file: join(scratch.root, "twins.eth"), source: src })
    assert.deepEqual([r.loaded["Twin.artifact"].value.contractName, r.loaded["OtherTwin.artifact"].value.contractName], ["Twin", "OtherTwin"])
  }
})

test("editing the hooks module invalidates its loaders' entries even when no version changes", async () => {
  const own = scratchProject({ from: ethFixture() })
  try {
    const loaded = await loadLanguage({ cwd: own.root }), file = join(own.root, "h.eth"), src = "contract H solidity {\n  uint256 public n;\n}\n"
    assert.equal((await prepareLoaders({ loaded, file, source: src })).misses, 1)
    assert.equal((await prepareLoaders({ loaded, file, source: src })).hits, 1)
    const hooks = join(own.root, "language.hooks.mjs")
    writeFileSync(hooks, `${readFileSync(hooks, "utf8")}\n// an edit to a loader\n`)
    const { hits, misses } = await prepareLoaders({ loaded, file, source: src })
    assert.deepEqual([hits, misses], [0, 1])
  } finally {
    own.cleanup()
  }
})

test("the key covers the loader's version, options, declaration, field, header, text, from path and hooks module", async () => {
  const { language } = await loadLanguage({ cwd: scratch.root })
  const base = { loader: "solidity", header: { language: "solidity" }, text: "x", options: {} }
  const keys = new Set([base, { ...base, text: "y" }, { ...base, header: { language: "vyper" } }, { ...base, options: { optimize: true } }, { ...base, loader: "vyper" }, { ...base, path: "/a/F.sol" }, { ...base, path: "/b/F.sol" }, { ...base, declaration: "A" }, { ...base, declaration: "B" }, { ...base, declaration: "A", field: "source" }].map((i) => cacheKey(language, i)))
  assert.equal(keys.size, 10)
  assert.notEqual(cacheKey(language, base, "hooks-1"), cacheKey(language, base, "hooks-2"))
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

test("identical inline text keeps the declaring file, line and relative dependencies distinct", async () => {
  const lang = await loadLanguage({ cwd: scratch.root })
  const solidity = ({ file, line }) => ({ value: { file, line, data: readFileSync(join(scratch.root, file, "../dep.txt"), "utf8") }, inputs: ["dep.txt"] })
  const loaded = { ...lang, hooks: { loaders: { solidity } } }
  const src = "contract Location solidity { uint256 x; }\n"
  for (const dir of ["first", "second"]) {
    mkdirSync(join(scratch.root, dir), { recursive: true })
    writeFileSync(join(scratch.root, dir, "dep.txt"), dir)
    const file = dir + "/main.eth"
    for (const line of [1, 2]) {
      const input = { loaded, file, source: "\n".repeat(line - 1) + src }
      const result = await prepareLoaders(input)
      assert.equal(result.misses, 1)
      assert.deepEqual(result.loaded["Location.artifact"].value, { file, line, data: dir })
      assert.equal((await prepareLoaders(input)).hits, 1)
    }
  }
})

test("noFiles uses inline loaders without consulting or populating the disk cache", async () => {
  const lang = await loadLanguage({ cwd: scratch.root })
  let calls = 0
  const loaded = { ...lang, hooks: { loaders: { solidity: () => ({ value: ++calls }) } } }
  const input = { loaded, file: "virtual.eth", source: "contract Virtual solidity { uint256 x; }\n", noFiles: true }
  const entries = () => existsSync(cache) ? readdirSync(cache) : []
  const before = entries()
  for (const n of [1, 2]) {
    const r = await prepareLoaders(input)
    assert.equal(r.loaded["Virtual.artifact"].value, n)
    assert.deepEqual([r.hits, r.misses], [0, 0])
  }
  assert.deepEqual(entries(), before)
})
