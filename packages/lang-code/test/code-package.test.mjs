// The package boundaries of design 4.1 and 10.3: the main entry is browser-safe and imports only vibelang-lang,
// only ./effect imports effect, only ./ext has node: imports; everything is within the 40 kB source limit.
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { test } from "node:test"

const src = new URL("../src/", import.meta.url)
const files = readdirSync(src).filter((f) => f.endsWith(".mjs"))
const imports = (f) => [...readFileSync(new URL(f, src), "utf8").matchAll(/^import .* from "([^"]+)"$/gm)].map((m) => m[1])

test("only ext.mjs imports node: modules and only effect.mjs imports effect", () => {
  for (const f of files) {
    const external = imports(f).filter((s) => !s.startsWith("."))
    const allowed = f === "ext.mjs" ? /^(node:|vibelang-lang$)/ : f === "effect.mjs" ? /^effect$/ : /^vibelang-lang(\/scan)?$/
    for (const s of external) assert.match(s, allowed, `${f} imports ${s}`)
  }
  assert.ok(imports("effect.mjs").includes("effect"))
  assert.ok(imports("ext.mjs").some((s) => s.startsWith("node:")))
})

test("the main entry's module graph never reaches effect.mjs or ext.mjs", () => {
  const seen = new Set(), walk = (f) => seen.has(f) || (seen.add(f), imports(f).filter((s) => s.startsWith("./")).forEach((s) => walk(s.slice(2))))
  walk("index.mjs")
  assert.ok(!seen.has("effect.mjs") && !seen.has("ext.mjs"), [...seen].join(", "))
})

test("the package's source is at most 40,000 bytes", () => {
  const bytes = files.reduce((n, f) => n + statSync(new URL(f, src)).size, 0)
  assert.ok(bytes <= 40_000, `${bytes} bytes`)
})
