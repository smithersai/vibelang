import { expect, test } from "bun:test"
import fc from "fast-check"
import { AiError } from "effect/ai"
import { kernelRefusalKey, refusedByKernel } from "../dist/experimental/internal/kernelRefusal.js"

// VIP-71 rule 3: Test.record writes nothing for a call the permission kernel
// refused. The refusal reaches the recorder wrapped: by a guard's
// PlatformError (as reason or cause), and for a model call as an AiError whose
// AuthenticationError reason keeps the refusal's tag in its metadata. Each
// wrapping depth must still be seen as the kernel's, and nothing else may be.

type Base = "denied" | "required" | "modelDenied" | "modelRequired" | "providerAuth" | "network" | "plain"

const base = (kind: Base): unknown => {
  switch (kind) {
    case "denied":
      return { _tag: "PermissionDenied", reason: "policy" }
    case "required":
      return { _tag: "PermissionRequired" }
    case "modelDenied":
    case "modelRequired":
      return AiError.make({
        module: "Model",
        method: "generateText",
        reason: new AiError.AuthenticationError({
          kind: "InsufficientPermissions",
          metadata: { [kernelRefusalKey]: kind === "modelDenied" ? "PermissionDenied" : "PermissionRequired" },
          description: "refused"
        })
      })
    case "providerAuth":
      // A provider's own 403 is not the kernel's: it was sent and must be recorded.
      return AiError.make({
        module: "Model",
        method: "generateText",
        reason: new AiError.AuthenticationError({ kind: "InsufficientPermissions", description: "403" })
      })
    case "network":
      return { _tag: "NetworkError", cause: new Error("reset") }
    case "plain":
      return new Error("boom")
  }
}

type Wrap = "reasonLink" | "causeLink" | "both" | "errorCause"

const wrap = (inner: unknown, how: Wrap): unknown => {
  switch (how) {
    case "reasonLink":
      return { _tag: "PlatformError", reason: inner }
    case "causeLink":
      return { _tag: "SystemError", cause: inner }
    case "both":
      return { _tag: "PlatformError", reason: inner, cause: inner }
    case "errorCause":
      return new Error("wrapped", { cause: inner })
  }
}

const refusals: ReadonlyArray<Base> = ["denied", "required", "modelDenied", "modelRequired"]

test("property: a kernel refusal is seen at every wrapping depth, and no other failure is", () => {
  fc.assert(
    fc.property(
      fc.constantFrom<Base>("denied", "required", "modelDenied", "modelRequired", "providerAuth", "network", "plain"),
      // A model refusal is two links deep itself (AiError, then its reason); 14 wrappers stay inside the walk's bound.
      fc.array(fc.constantFrom<Wrap>("reasonLink", "causeLink", "both", "errorCause"), { maxLength: 14 }),
      (kind, wrappers) => {
        const error = wrappers.reduce(wrap, base(kind))
        expect(refusedByKernel(error)).toBe(refusals.includes(kind))
      }
    ),
    { seed: 20261201, numRuns: 500 }
  )
})

test("an AiError AuthenticationError wrapping a refusal is the kernel's; one without the key is not", () => {
  expect(refusedByKernel(base("modelDenied"))).toBe(true)
  expect(refusedByKernel(base("providerAuth"))).toBe(false)
})
