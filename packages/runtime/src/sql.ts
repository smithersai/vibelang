/**
 * VIP-80: the decode step of a `schema database` query. SQLite and MySQL have
 * no boolean storage class and answer a boolean column as 0 or 1. The
 * compiler knows which result columns it typed `boolean` and wraps the tag of
 * such a query in `$sqlBooleans(tag, columns)`, so the program reads `true` and
 * `false`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

const decodeBoolean = (value: unknown): unknown =>
  value === 1 || value === 1n ? true : value === 0 || value === 0n ? false : value

const decodeRow = (row: unknown, columns: ReadonlyArray<string>): unknown => {
  if (typeof row !== "object" || row === null) return row
  const source: Readonly<Record<string, unknown>> = { ...row }
  const out: Record<string, unknown> = { ...source }
  for (const column of columns) {
    if (column in source) out[column] = decodeBoolean(source[column])
  }
  return out
}

const decodeResult = (result: unknown, columns: ReadonlyArray<string>): unknown => {
  if (Array.isArray(result)) return result.map((row: unknown) => decodeRow(row, columns))
  if (Option.isOption(result)) return Option.map(result, (row) => decodeRow(row, columns))
  return decodeRow(result, columns)
}

type SqlTag<A, E, R> = (strings: TemplateStringsArray, ...params: ReadonlyArray<unknown>) => Effect.Effect<A, E, R>

/**
 * A SQL tag that turns the 0 and 1 a SQLite or MySQL driver answers for
 * `columns` into `false` and `true`, in every row `tag` yields: an array of
 * rows (`sql`), an `Option` of a row (`sql.one`), or one row
 * (`sql.oneOrFail`). `null` and values that are already booleans pass through.
 */
export const $sqlBooleans = <A, E, R>(tag: SqlTag<A, E, R>, columns: ReadonlyArray<string>): SqlTag<A, E, R> =>
(strings, ...params) => Effect.map(tag(strings, ...params), (result) => decodeResult(result, columns) as A)
