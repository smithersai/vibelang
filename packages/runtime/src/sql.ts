/**
 * VIP-80: the decode steps of a `schema database` query. A driver does not
 * answer every column as the value the compiler typed it, and the compiler
 * knows which result columns are which.
 *
 * SQLite and MySQL have no boolean storage class and answer a boolean column
 * as 0 or 1: the tag of such a query is wrapped in
 * `$sqlBooleans(tag, columns)`, so the program reads `true` and `false`.
 *
 * PostgreSQL and MySQL drivers answer `bigint` and `numeric` values, which is
 * what `COUNT`, `SUM` and `AVG` produce, as strings: the tag is wrapped in
 * `$sqlNumbers(tag, columns)`, so the program reads the `number` the column
 * is typed as.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

const decodeBoolean = (value: unknown): unknown =>
  value === 1 || value === 1n ? true : value === 0 || value === 0n ? false : value

/** A decimal number as a driver writes a `bigint` or `numeric` value. */
const numeric = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

const decodeNumber = (value: unknown): unknown =>
  typeof value === "bigint" || (typeof value === "string" && numeric.test(value)) ? Number(value) : value

type Decode = (value: unknown) => unknown

const decodeRow = (row: unknown, columns: ReadonlyArray<string>, decode: Decode): unknown => {
  if (typeof row !== "object" || row === null) return row
  const source: Readonly<Record<string, unknown>> = { ...row }
  const out: Record<string, unknown> = { ...source }
  for (const column of columns) {
    if (column in source) out[column] = decode(source[column])
  }
  return out
}

const decodeResult = (result: unknown, columns: ReadonlyArray<string>, decode: Decode): unknown => {
  if (Array.isArray(result)) return result.map((row: unknown) => decodeRow(row, columns, decode))
  if (Option.isOption(result)) return Option.map(result, (row) => decodeRow(row, columns, decode))
  return decodeRow(result, columns, decode)
}

type SqlTag<A, E, R> = (strings: TemplateStringsArray, ...params: ReadonlyArray<unknown>) => Effect.Effect<A, E, R>

/**
 * A SQL tag that turns the 0 and 1 a SQLite or MySQL driver answers for
 * `columns` into `false` and `true`, in every row `tag` yields: an array of
 * rows (`sql`), an `Option` of a row (`sql.one`), or one row
 * (`sql.oneOrFail`). `null` and values that are already booleans pass through.
 */
export const $sqlBooleans = <A, E, R>(tag: SqlTag<A, E, R>, columns: ReadonlyArray<string>): SqlTag<A, E, R> =>
(strings, ...params) => Effect.map(tag(strings, ...params), (result) => decodeResult(result, columns, decodeBoolean) as A)

/**
 * A SQL tag that turns the decimal strings and bigints a PostgreSQL or MySQL
 * driver answers for `columns` (a `bigint` or `numeric` value: a count, a
 * sum, an average) into numbers, in every row `tag` yields. `null`, numbers
 * and text that is not a decimal number pass through. A value beyond
 * `Number.MAX_SAFE_INTEGER` loses precision, as any `number` does.
 */
export const $sqlNumbers = <A, E, R>(tag: SqlTag<A, E, R>, columns: ReadonlyArray<string>): SqlTag<A, E, R> =>
(strings, ...params) => Effect.map(tag(strings, ...params), (result) => decodeResult(result, columns, decodeNumber) as A)
