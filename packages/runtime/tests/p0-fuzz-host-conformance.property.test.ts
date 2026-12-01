import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Exit } from "effect"
import * as fc from "fast-check"
import { Test } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-71, `Test.conformance.host()`): the host suite changes
// nothing under its root that it did not create, whatever the caller already
// keeps there and however many runs share the root. The generated root holds
// files and directories at the names the cases are called after (and near
// them); the generated schedule runs one to three overlapping passes over a
// generated choice of cases.
//
// Review finding covered: host conformance recursively deletes caller-owned
// directories.

const seed = 0x70f0224
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "p0-fuzz-host-conformance-")))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

// The cases that spawn nothing: 200 runs of them stay within seconds.
const cases = Test.conformance.host().filter((c) => !c.name.startsWith("process/"))
const slugs = cases.map((c) => c.name.replace(/\//g, "-"))
const tree = (root: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (at: string, name: string): void => {
    if (!statSync(at).isDirectory()) {
      out[name] = readFileSync(at).toString("hex")
      return
    }
    out[`${name}/`] = ""
    for (const entry of readdirSync(at).sort()) walk(join(at, entry), `${name}/${entry}`)
  }
  walk(root, "")
  return out
}

const slug = fc.constantFrom(...slugs)
// Where a caller's file sits: at a case's name, inside a directory of that name, or beside it.
const owned = fc.oneof(
  fc.record({ kind: fc.constant("file" as const), at: slug }),
  fc.record({ kind: fc.constant("inside" as const), at: slug, file: fc.constantFrom("keep.txt", "a.txt", "d/f.txt", "s.txt") }),
  fc.record({ kind: fc.constant("beside" as const), at: slug, suffix: fc.constantFrom("-", "-old", ".bak", "-00000000") })
)
const scenario = fc.record({
  kept: fc.uniqueArray(owned, { maxLength: 5, selector: (entry) => entry.at }),
  text: fc.string({ maxLength: 24 }),
  passes: fc.array(fc.subarray(cases.map((_, index) => index), { minLength: 1 }), { minLength: 1, maxLength: 3 })
})

let roots = 0

test("P0 fuzz: the host suite leaves everything the caller keeps under its root byte for byte, alone or overlapping", async () => {
  expect(cases.length).toBeGreaterThanOrEqual(5)
  await fc.assert(
    fc.asyncProperty(scenario, async ({ kept, text, passes }) => {
      const root = join(scratch, `root-${++roots}`)
      mkdirSync(root)
      for (const entry of kept) {
        const path = entry.kind === "file"
          ? join(root, entry.at)
          : entry.kind === "inside"
          ? join(root, entry.at, entry.file)
          : join(root, `${entry.at}${entry.suffix}`, "keep.txt")
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
      }
      const before = tree(root)
      const subject = { layer: NodeServices.layer, root }
      const results = await Promise.all(passes.map((chosen) =>
        Effect.runPromise(Effect.forEach(chosen, (index) =>
          Effect.map(Effect.exit(cases[index]!.run(subject)), (exit) => [cases[index]!.name, exit] as const)))
      ))
      expect(tree(root)).toEqual(before)
      // A sound host passes every case, whatever else is under the root.
      expect(results.flat().filter(([, exit]) => Exit.isFailure(exit)).map(([name, exit]) => [name, String(exit)])).toEqual([])
      expect(existsSync(root)).toBe(true)
    }),
    { seed, numRuns: 200 }
  )
}, 120_000)
