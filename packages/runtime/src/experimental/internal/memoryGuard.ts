/**
 * What stands in front of memory's I/O (VIP-66 rules 9 and 10): the
 * permission each read and write asks for, and the recorded step a recall
 * is inside a task.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Capability from "../Capability.js"
import type { MemoryError, MemoryErrorCode } from "../Memory.js"
import type { Fail } from "./memoryStore.js"
import { recorded } from "./toolsRecord.js"

/**
 * Asks the permission kernel for `memory:read:<resource>` or
 * `memory:write:<resource>`. With no policy and no ceiling installed,
 * nothing is guarded.
 */
export const ask = (fail: Fail, action: "memory:read" | "memory:write", resource: string): Effect.Effect<void, MemoryError> =>
  Effect.mapError(Capability.check({ action, resource }), (error) =>
    fail(
      "permission_denied",
      error._tag === "PermissionDenied"
        ? `Permission denied for ${action}:${resource}: ${error.reason}`
        : `Permission required for ${action}:${resource}; nobody granted it.`
    ))

const Failure = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  path: Schema.optional(Schema.Array(Schema.String))
})

/**
 * Runs a recall as the recorded step `memory/<digest>/<n>` inside a workflow
 * or one of its tasks, and live otherwise. A replay reads the rows, or the
 * failure, the first run got, so a later write cannot change a finished
 * step. A failure's `cause` is not journaled: the run that met the failure
 * fails with the store's own error, cause included, and only a replay fails
 * with the error rebuilt from the journal.
 */
export const recordedRecall = <A, R>(
  fail: Fail,
  request: unknown,
  rows: Schema.Codec<A, unknown>,
  execute: Effect.Effect<A, MemoryError, R>
): Effect.Effect<A, MemoryError, R> =>
  Effect.suspend(() => {
    // The failure this execution met, if it ran; a replay leaves it unset.
    let met: MemoryError | undefined
    const settled = Effect.match(execute, {
      onFailure: (error) => {
        met = error
        return { failure: { code: error.code as string, message: error.message, ...(error.path === undefined ? {} : { path: error.path }) } }
      },
      onSuccess: (value) => ({ rows: value })
    })
    return Effect.flatMap(
      recorded({
        kind: "memory",
        request,
        success: Schema.Union([Schema.Struct({ rows }), Schema.Struct({ failure: Failure })]),
        error: Schema.Never,
        execute: settled
      }),
      (outcome) =>
        "rows" in outcome
          ? Effect.succeed(outcome.rows as A)
          : Effect.fail(met ?? fail(outcome.failure.code as MemoryErrorCode, outcome.failure.message, { path: outcome.failure.path }))
    )
  })
