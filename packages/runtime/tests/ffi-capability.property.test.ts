// VIP-81 P0: a pure foreign function that an authorized fiber had called once
// could then be called by a fiber whose policy denies it, because the cached
// native function skipped the capability check. This property generates
// sequences of calls on shared bindings, each under its own policy, and
// checks every call against that step's policy alone: a permitted call
// reaches C, a refused one never does. Each library counts its calls in C, so
// a call that slipped through shows in the next count.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import fc from "fast-check"
import { $foreign, Capability, FFI } from "../dist/ffi/index.js"

const libraries = ["alpha", "beta"] as const
type Library = (typeof libraries)[number]

let dir = ""
const paths: Record<Library, string> = { alpha: "", beta: "" }
// The calls that reached each library, as this test expects C to have counted them.
const reached: Record<Library, number> = { alpha: 0, beta: 0 }

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-ffi-capability-"))
  for (const library of libraries) {
    const source = join(dir, `${library}.c`)
    paths[library] = join(dir, `libvibecap${library}.${FFI.suffix}`)
    writeFileSync(source, "#include <stdint.h>\nstatic int32_t count = 0;\nint32_t hit(void) { return ++count; }\n")
    execFileSync("cc", ["-shared", "-fPIC", "-O2", source, "-o", paths[library]])
  }
})

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true })
})

// Each policy with an independent statement of the libraries it permits.
const policies = {
  allowAll: { layer: () => Capability.allowAll, permits: (_: Library) => true },
  denyAll: { layer: () => Capability.denyAll, permits: (_: Library) => false },
  onlyAlpha: { layer: () => Capability.allowPaths(["*libvibecapalpha*"]), permits: (l: Library) => l === "alpha" },
  onlyBeta: { layer: () => Capability.allowPaths(["*libvibecapbeta*"]), permits: (l: Library) => l === "beta" },
  allButAlpha: { layer: () => Capability.allowPaths(["*"], ["*libvibecapalpha*"]), permits: (l: Library) => l !== "alpha" },
  elsewhere: { layer: () => Capability.allowPaths(["*libother*"]), permits: (_: Library) => false },
  // No fiber at all: a pure fn called outside any Effect has no capability.
  noFiber: { layer: () => undefined, permits: (_: Library) => false }
} as const
type Policy = keyof typeof policies

const step = fc.record({
  policy: fc.constantFrom(...(Object.keys(policies) as Array<Policy>)),
  library: fc.constantFrom(...libraries),
  mode: fc.constantFrom("pure", "effect")
})

test("property: every call on a shared binding is decided by its own caller's policy", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
      // One binding per library and mode for the whole sequence, so later steps meet a warm cache.
      const pure = { alpha: $foreign<() => number>(paths.alpha, "hit", [], "i32", "pure"), beta: $foreign<() => number>(paths.beta, "hit", [], "i32", "pure") }
      const effect = {
        alpha: $foreign<() => Effect.Effect<number, unknown, never>>(paths.alpha, "hit", [], "i32", "effect"),
        beta: $foreign<() => Effect.Effect<number, unknown, never>>(paths.beta, "hit", [], "i32", "effect")
      }
      for (const { policy, library, mode } of steps) {
        const { layer, permits } = policies[policy]
        const provided = layer()
        let outcome: { readonly ok: true; readonly value: number } | { readonly ok: false }
        if (provided === undefined) {
          if (mode === "effect") continue // an effect fn cannot run without its service
          try {
            outcome = { ok: true, value: pure[library]() }
          } catch {
            outcome = { ok: false }
          }
        } else {
          const call = mode === "pure" ? Effect.sync(() => pure[library]()) : effect[library]()
          const exit = await Effect.runPromiseExit(call.pipe(Effect.provide(provided)))
          outcome = Exit.isSuccess(exit) ? { ok: true, value: exit.value } : { ok: false }
        }
        if (permits(library)) {
          reached[library]++
          expect(outcome).toEqual({ ok: true, value: reached[library] })
        } else {
          expect(outcome).toEqual({ ok: false })
        }
      }
      // A refused call that reached C would have advanced a count past ours.
      for (const library of libraries) {
        reached[library]++
        const count = await Effect.runPromise(Effect.sync(() => pure[library]()).pipe(Effect.provide(Capability.allowAll)))
        expect(count).toBe(reached[library])
      }
    }),
    { numRuns: 300, seed: 20261201 }
  )
})
