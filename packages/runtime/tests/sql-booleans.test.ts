// VIP-80: the decode step that turns the 0 and 1 SQLite and MySQL answer for
// a boolean column into `false` and `true`.
import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { $sqlBooleans as decode } from "../dist/core.js"

// The decoded tag of a query that answers `result`.
const $sqlBooleans = <A, E>(query: Effect.Effect<A, E>, columns: ReadonlyArray<string>): Effect.Effect<A, E> =>
  decode((_strings: TemplateStringsArray, ..._params: ReadonlyArray<unknown>) => query, columns)`SELECT 1`

describe("VIP-80 $sqlBooleans", () => {
  test("decodes the named columns of every row and leaves the others", async () => {
    const rows = [{ id: 1, archived: 1, pinned: 0, score: 1 }, { id: 0, archived: 0, pinned: null, score: 0 }]
    expect(await Effect.runPromise($sqlBooleans(Effect.succeed(rows), ["archived", "pinned"]))).toEqual([
      { id: 1, archived: true, pinned: false, score: 1 },
      { id: 0, archived: false, pinned: null, score: 0 }
    ])
    // The driver's rows are not written to.
    expect(rows[0]).toEqual({ id: 1, archived: 1, pinned: 0, score: 1 })
  })

  test("decodes the row of sql.one and sql.oneOrFail, and passes real booleans through", async () => {
    const some = await Effect.runPromise($sqlBooleans(Effect.succeed(Option.some({ archived: 1n })), ["archived"]))
    expect(Option.getOrThrow(some)).toEqual({ archived: true })
    const none = await Effect.runPromise($sqlBooleans(Effect.succeed(Option.none<{ archived: number }>()), ["archived"]))
    expect(Option.isNone(none)).toBe(true)
    expect(await Effect.runPromise($sqlBooleans(Effect.succeed({ archived: true, done: false }), ["archived", "done"]))).toEqual({
      archived: true,
      done: false
    })
  })

  test("the decoded tag hands its template and parameters to the tag it wraps", async () => {
    const seen: Array<unknown> = []
    const tag = (strings: TemplateStringsArray, ...params: ReadonlyArray<unknown>) => {
      seen.push([...strings], params)
      return Effect.succeed([{ done: 1 }])
    }
    expect(await Effect.runPromise(decode(tag, ["done"])`SELECT done FROM t WHERE id = ${7} AND x = ${"y"}`)).toEqual([{ done: true }])
    expect(seen).toEqual([["SELECT done FROM t WHERE id = ", " AND x = ", ""], [7, "y"]])
  })

  test("a failing query still fails", async () => {
    expect(await Effect.runPromise(Effect.flip($sqlBooleans(Effect.fail("boom"), ["archived"])))).toBe("boom")
  })
})
