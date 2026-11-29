import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"

test("the obsolete known-limitations page is removed from docs and site navigation", () => {
  assert.ok(!existsSync(new URL("../user/src/setup/known-limitations.md", import.meta.url)), "known-limitations.md must stay removed")
  assert.ok(!existsSync(new URL("../../site/src/pages/setup/known-limitations.mdx", import.meta.url)), "known-limitations.mdx must stay removed")
  assert.ok(!readFileSync(new URL("../user/inventory.md", import.meta.url), "utf8").includes("known-limitations.md"), "inventory must not list known-limitations")
  assert.ok(!readFileSync(new URL("../../site/sidebar.ts", import.meta.url), "utf8").includes("/setup/known-limitations"), "sidebar must not link to /setup/known-limitations")
})

test("specification chapters have zero remaining compiler-gap markers", () => {
  const dir = new URL("../design/src/", import.meta.url)
  const markers = readdirSync(dir)
    .filter(name => name.endsWith(".md"))
    .flatMap(name => [...readFileSync(new URL(name, dir), "utf8").matchAll(/^\s*\/\/ compiler-gap: pending ([^\n]+)$/gm)].map(m => name + ": " + m[1]))
  assert.deepEqual(markers, [])
})
