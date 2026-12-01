import { expect, test } from "bun:test"
import { join } from "node:path"
import { blocks, reference, specified } from "./support/stdlib-spec.js"
import { exercised } from "./support/stdlib-spec-tests.js"

// The stdlib VIPs (58, 61, 67-73) are the source of what must exist: each
// name a VIP's tables specify is exported by its runtime module, and is
// exercised by a named test whose own body uses it (or uses a helper
// defined above the file's first test that uses it).

const names = specified()

test("every specified name is mapped to a test, and every mapped name is specified", () => {
  expect(names.length).toBeGreaterThan(80)
  expect(Object.keys(exercised).sort()).toEqual(names.map((s) => s.name).sort())
})

test("every specified name is exported by its runtime module", async () => {
  const missing: Array<string> = []
  for (const s of names) {
    let value: unknown = await import(join(import.meta.dir, "..", "dist", "experimental", `${s.module}.js`))
    for (const key of s.path) value = (value as { readonly [key: string]: unknown } | undefined)?.[key]
    if (value === undefined) missing.push(`VIP-${s.vip} ${s.name}`)
  }
  expect(missing).toEqual([])
})

test("every specified name is exercised by the test it is mapped to", () => {
  const all = blocks()
  const unexercised: Array<string> = []
  for (const s of names) {
    const entry = exercised[s.name]
    if (entry === undefined) continue
    const block = all.find((b) => b.file === entry.file && b.name === entry.test)
    const uses = reference(s.name)
    const ok = block !== undefined && (entry.via === undefined
      ? uses.test(block.body)
      : reference(entry.via).test(block.body) && uses.test(block.header) && reference(entry.via).test(block.header))
    if (!ok) unexercised.push(`${s.name} -> ${entry.file}: ${entry.test}`)
  }
  expect(unexercised).toEqual([])
})
