// VIP-80 P0: `SELECT COUNT(*) AS total` is typed `number`, and a PostgreSQL
// driver answers `"2"`, so `row.total + 1` was `"21"`. This property
// generates rows the way such a driver writes them (a bigint or numeric value
// as a decimal string, sometimes a bigint or a number, sometimes null) beside
// text columns that hold digits, runs them through `$sqlNumbers` over the
// columns the compiler typed `number`, and checks that arithmetic on those
// columns is numeric and that no other column changes.
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import fc from "fast-check"
import { $sqlBooleans, $sqlNumbers } from "../dist/core.js"

type Cell = { readonly numeric: boolean; readonly value: number | null; readonly wire: unknown }

const numericCell: fc.Arbitrary<Cell> = fc
  .tuple(
    fc.option(fc.oneof(fc.integer({ min: -(2 ** 40), max: 2 ** 40 }), fc.double({ min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true })), { nil: null }),
    fc.constantFrom("string", "fixed", "bigint", "number")
  )
  .map(([value, form]): Cell => {
    if (value === null) return { numeric: true, value, wire: null }
    if (form === "bigint" && Number.isInteger(value)) return { numeric: true, value, wire: BigInt(value) }
    if (form === "number") return { numeric: true, value, wire: value }
    if (form === "fixed" && Number.isInteger(value)) return { numeric: true, value, wire: `${value}.00` }
    return { numeric: true, value, wire: String(value) }
  })

/** A text column: digits in it are text, and stay text. */
const textCell: fc.Arbitrary<Cell> = fc.constantFrom("2", "007", "", "x", "1e3", "12 ").map((text) => ({ numeric: false, value: null, wire: text }))

const rows = fc
  .array(fc.boolean(), { minLength: 1, maxLength: 6 })
  .chain((kinds) => fc.record({ kinds: fc.constant(kinds), rows: fc.array(fc.tuple(...kinds.map((numeric) => (numeric ? numericCell : textCell))), { maxLength: 5 }), shape: fc.constantFrom("rows", "option", "one") }))

test("property: number result columns are numbers whatever the driver wrote, and no other column changes", () => {
  fc.assert(
    fc.property(rows, ({ kinds, rows, shape }) => {
      const wire = rows.map((row) => Object.fromEntries(row.map((cell, i) => [`c${i}`, cell.wire])))
      const numbers = kinds.flatMap((numeric, i) => (numeric ? [`c${i}`] : []))
      const answer = shape === "rows" ? wire : shape === "option" ? Option.fromNullishOr(wire[0]) : wire[0]
      const tag = (_strings: TemplateStringsArray) => Effect.succeed(answer as unknown)
      const result = Effect.runSync($sqlNumbers(tag, numbers)([""] as unknown as TemplateStringsArray))
      const decoded = (Array.isArray(result) ? result : Option.isOption(result) ? Option.toArray(result) : result === undefined ? [] : [result]) as ReadonlyArray<Record<string, unknown>>
      const expected = shape === "rows" ? rows : rows.slice(0, 1)
      expect(decoded.length).toBe(expected.length)
      expected.forEach((row, r) => {
        row.forEach((cell, i) => {
          const got = decoded[r]![`c${i}`]
          if (!cell.numeric) return expect(got).toBe(cell.wire)
          if (cell.value === null) return expect(got).toBeNull()
          expect(typeof got).toBe("number")
          // The reported failure: `"2" + 1` is `"21"`.
          expect((got as number) + 1).toBeCloseTo(cell.value + 1, 6)
        })
      })
    }),
    { seed: 8005, numRuns: 400 }
  )
})

test("the two decode steps compose: MySQL answers booleans as 0 or 1 and sums as strings", () => {
  const tag = (_strings: TemplateStringsArray) => Effect.succeed([{ done: 1, total: "2", label: "3" }] as unknown)
  const rows = Effect.runSync($sqlNumbers($sqlBooleans(tag, ["done"]), ["total"])([""] as unknown as TemplateStringsArray))
  expect(rows).toEqual([{ done: true, total: 2, label: "3" }])
})
