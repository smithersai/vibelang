import { test } from "bun:test"
import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import fc from "fast-check"
import { Effect, Exit } from "effect"
import { Test } from "vibelang-runtime/experimental"
import { checkProperty } from "../../../scripts/testing/property.mjs"

// VIP-71: whatever a caller keeps under the root it gives the host suite,
// at the cases' own names or any other, and however many runs share the
// root, the suite passes and leaves the root exactly as it found it.

const caseNames = Test.conformance.host().map((c) => c.name.replace(/\//g, "-"))
const name = fc.oneof(
  fc.constantFrom(...caseNames),
  fc.constantFrom(...caseNames.map((name) => name.split("-")[0]!)),
  fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/)
)
const owned = fc.uniqueArray(
  fc.record({ name, kind: fc.constantFrom("file" as const, "directory" as const, "nested" as const), text: fc.string({ maxLength: 12 }) }),
  { selector: (entry) => entry.name, maxLength: 6 }
)
const scenario = fc.record({ owned, runs: fc.integer({ min: 1, max: 3 }) })

const snapshot = (root: string) =>
  Object.fromEntries((readdirSync(root, { recursive: true }) as Array<string>).sort().map((path) => {
    try {
      return [path, readFileSync(join(root, path), "utf8")]
    } catch {
      return [path, "<directory>"]
    }
  }))

test("VIP-71: the host suite leaves a caller's root as it found it, whatever the root holds and however many runs share it", async () => {
  await checkProperty(fc, {
    name: "host-conformance-root",
    rule: "std-test: the host suite never deletes what it did not create, and runs sharing a root do not meet",
    command: "bun test tests/experimental-test-host-conformance.property.test.ts",
    arbitrary: scenario,
    numRuns: 200,
    env: { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261201" },
    check: async (input) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "vibe-host-conformance-fuzz-")))
      try {
        for (const entry of input.owned) {
          if (entry.kind === "file") writeFileSync(join(root, entry.name), entry.text)
          else {
            mkdirSync(join(root, entry.name, entry.kind === "nested" ? "inner" : ""), { recursive: true })
            writeFileSync(join(root, entry.name, entry.kind === "nested" ? "inner" : "", "keep.txt"), entry.text)
          }
        }
        const before = snapshot(root)
        const subject = { layer: NodeServices.layer, root }
        const results = await Promise.all(Array.from({ length: input.runs }, () =>
          Effect.runPromise(Effect.forEach(Test.conformance.host(), (c) =>
            Effect.map(Effect.exit(c.run(subject)), (exit) => [c.name, exit] as const)))))
        assert.deepEqual(results.flat().filter(([, exit]) => Exit.isFailure(exit)).map(([name, exit]) => [name, String(exit)]), [])
        assert.deepEqual(snapshot(root), before)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })
}, 300_000)
