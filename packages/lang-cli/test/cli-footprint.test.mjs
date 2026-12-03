// D17 and acceptance test 15: every kit package is at most 40,000 bytes of source, measured as Uphill measures it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { LIMIT, measureFootprint } from "../../../scripts/lang-kit/footprint.mjs"

test("every kit package is at most 40,000 bytes of source", () => {
  const sizes = measureFootprint()
  // Fourteen: the eleven of design 4.1, vibelang-lang-syntax (split out of vibelang-lang by amendment 5), and the
  // .lang front-end vibelang-lang-dsl with vibelang-lang-compose (plugin-architecture plan, item C).
  assert.deepEqual(Object.keys(sizes), ["packages/lang-syntax", "packages/lang", "packages/lang-dsl", "packages/lang-compose", "packages/lang-code", "packages/lang-ontology", "packages/lang-cli", "packages/lang-dev",
    "packages/lang-grammar", "packages/lang-editor", "packages/lang-skill", "packages/lang-agent", "packages/lang-pages", "packages/lang-quality"])
  const over = Object.entries(sizes).filter(([, { bytes }]) => bytes > LIMIT).map(([p, { bytes }]) => `${p} is ${bytes} bytes`)
  assert.deepEqual(over, [])
})

test("the selection skips tests, node_modules and declaration files", () => {
  const files = Object.values(measureFootprint()).flatMap((p) => p.files)
  assert.ok(files.length > 0)
  for (const f of files) assert.ok(!f.includes("/test/") && !f.includes("node_modules") && !f.endsWith(".d.mts") && !f.includes(".test."), f)
})

test("every kit package.json lists `files` covering its exports and bin, and only lang-cli ships test helpers and fixtures", async () => {
  const { readFileSync } = await import("node:fs")
  for (const name of Object.keys(measureFootprint())) {
    const pkg = JSON.parse(readFileSync(new URL(`../../../${name}/package.json`, import.meta.url), "utf8"))
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, `${name} has files`)
    const targets = [...Object.values(pkg.exports).flatMap((v) => typeof v === "string" ? [v] : Object.values(v)), ...Object.values(pkg.bin ?? {})].map((t) => t.replace(/^\.\//, "")).filter((t) => t !== "package.json")
    for (const t of targets) assert.ok(pkg.files.some((f) => t === f || t.startsWith(`${f}/`)), `${name}: ${t} is in files`)
    assert.deepEqual(pkg.files.filter((f) => f.startsWith("test")), name === "packages/lang-cli" ? ["test/support", "test/fixtures"] : [], name)
  }
})

test("the shipped fixtures' Markdown follows the public wording rule (design 3 item 6) and links only files that exist", async () => {
  const { existsSync, readdirSync, readFileSync } = await import("node:fs")
  for (const fixture of ["tweet", "eth"]) {
    const dir = new URL(`./fixtures/${fixture}/`, import.meta.url)
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
      const text = readFileSync(new URL(file, dir), "utf8")
      assert.doesNotMatch(text.replace(/@smthrs\/[\w-]+|smithersai\/[\w-]+/g, ""), /smithers|smthrs/i, `${fixture}/${file}`)
      for (const [, target] of text.matchAll(/\]\(((?!https?:|#)[^)\s]+)\)/g)) assert.ok(existsSync(new URL(target.split("#")[0], dir)), `${fixture}/${file} links ${target}`)
    }
  }
})
