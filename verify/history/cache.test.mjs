import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { historical, scratch, ts } from "./archive.mjs"

// The cache is independent of Effect. Isolate it from the side-effect-only
// version guard rather than loading an obsolete peer dependency.
const { write } = scratch()
const input = historical("packages/runtime/src/match-cache.ts")
assert.deepEqual(ts.preProcessFile(input).importedFiles.map(file => file.fileName), ["./version.js"])
write("version.js", "")
const file = write("match-cache.mjs", ts.transpileModule(input, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText)
const { $matchCache } = await import(pathToFileURL(file))

test("#692 repeated property observations survive slot overflow, missing values and restarts", () => {
  const keys = ["tag", "value", "more", Symbol("tag"), Symbol("tag")]
  const cache = $matchCache()
  let seed = 692
  const draw = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  for (let i = 0; i < 128; i++) {
    const seen = new Set()
    const subjects = [0, 1, 2].map(id => new Proxy({}, {
      has(_, key) {
        const label = "has:" + id + ":" + keys.indexOf(key)
        assert.ok(!seen.has(label), label)
        seen.add(label)
        return keys.indexOf(key) !== 1
      },
      get(_, key) {
        const label = "get:" + id + ":" + keys.indexOf(key)
        assert.ok(!seen.has(label), label)
        seen.add(label)
        return key === "value" ? undefined : label
      }
    }))
    cache.start()
    for (let j = 0; j < 128; j++) {
      const id = draw(3), key = draw(5)
      if (draw(2)) assert.equal(cache.propertyHas(subjects[id], keys[key]), key !== 1)
      else assert.equal(cache.get(subjects[id], keys[key]), key === 1 ? undefined : "get:" + id + ":" + key)
    }
    cache.finish()
  }
})

test("iterators pull each element once and close only when abandoned", () => {
  for (let length = 0; length < 32; length++) {
    let pulls = 0, closes = 0
    const iterable = { [Symbol.iterator]() {
      return {
        next() { return { done: pulls === length, value: pulls++ } },
        return() { closes++; return { done: true } }
      }
    } }
    const cache = $matchCache()
    cache.start()
    assert.ok(cache.iterable(iterable))
    for (let i = 0; i < length; i++) {
      assert.equal(cache.has(iterable, i), true)
      assert.equal(cache.at(iterable, i), i)
      assert.equal(cache.has(iterable, i), true)
    }
    if (length % 2) assert.equal(cache.end(iterable, length), true)
    cache.finish()
    cache.finish()
    assert.equal(pulls, length + (length % 2))
    assert.equal(closes, 1 - length % 2)
  }
})

test("#692 two-key object matching allocates no Maps on its fast path", () => {
  // Instrument the captured constructor only in a child. Prove the counter
  // actually sees the slow path before relying on a zero allocation count.
  const program = [
    "const Original = Map; let allocations = 0",
    "globalThis.Map = class extends Original { constructor(...a) { super(...a); allocations++ } }",
    "const { $matchCache } = await import(" + JSON.stringify(pathToFileURL(file).href) + ")",
    "globalThis.Map = Original; allocations = 0",
    "let total = 0",
    "for (let i = 0; i < 10000; i++) {",
    "  const x = { tag: 'ok', value: i }, cache = $matchCache(); cache.start()",
    "  if (cache.propertyHas(x, 'tag') && cache.get(x, 'tag') === 'ok' && cache.propertyHas(x, 'value')) total += cache.get(x, 'value')",
    "  cache.finish()",
    "}",
    "const fast = allocations; const cache = $matchCache(), x = {}; cache.start()",
    "for (const key of ['a', 'b', 'c']) cache.get(x, key)",
    "cache.finish(); console.log(JSON.stringify({ fast, overflow: allocations > fast, total }))"
  ].join("\n")
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" })
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), { fast: 0, overflow: true, total: 49995000 })
})
