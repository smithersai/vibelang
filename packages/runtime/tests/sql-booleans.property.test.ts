// VIP-80 P0: a column the compiler typed `boolean` came back from SQLite as
// 0 or 1. This property generates tables with boolean, nullable boolean,
// integer and text columns, rows for them, and a projection with aliases,
// runs the query on a real SQLite database through `$sqlBooleans` over the
// columns the projection's types name, and compares every value and its
// runtime type with the generated row. Integer columns that hold 0 and 1
// must stay numbers.
import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import fc from "fast-check"
import { $sqlBooleans } from "../dist/core.js"

type Kind = "bool" | "nullbool" | "int" | "nullint" | "text"
type Value = boolean | number | string | null

const sqlType: Record<Kind, string> = { bool: "INTEGER NOT NULL", nullbool: "INTEGER", int: "INTEGER NOT NULL", nullint: "INTEGER", text: "TEXT NOT NULL" }

const valueOf = (kind: Kind): fc.Arbitrary<Value> => {
  switch (kind) {
    case "bool":
      return fc.boolean()
    case "nullbool":
      return fc.option(fc.boolean(), { nil: null })
    case "int":
      return fc.constantFrom(0, 1, 2, -1, 7)
    case "nullint":
      return fc.option(fc.constantFrom(0, 1, 5), { nil: null })
    case "text":
      return fc.constantFrom("0", "1", "true", "", "x")
  }
}

const table = fc
  .array(fc.constantFrom<Kind>("bool", "nullbool", "int", "nullint", "text"), { minLength: 1, maxLength: 6 })
  .chain((kinds) =>
    fc.record({
      kinds: fc.constant(kinds),
      rows: fc.array(fc.tuple(...kinds.map(valueOf)), { maxLength: 5 }),
      // Each selected column, in order, with or without an alias.
      projection: fc.array(fc.record({ column: fc.nat({ max: kinds.length - 1 }), alias: fc.boolean() }), { minLength: 1, maxLength: 6 }),
      shape: fc.constantFrom("rows", "option", "one")
    })
  )

/** What SQLite stores for a generated value: a boolean is bound as 1 or 0. */
const stored = (value: Value): number | string | null => (typeof value === "boolean" ? (value ? 1 : 0) : value)

test("property: boolean result columns read back as the booleans written, and no other column changes", () => {
  fc.assert(
    fc.property(table, ({ kinds, rows, projection, shape }) => {
      const db = new Database(":memory:")
      try {
        db.run(`CREATE TABLE t (rid INTEGER PRIMARY KEY, ${kinds.map((kind, i) => `c${i} ${sqlType[kind]}`).join(", ")})`)
        const insert = db.query(`INSERT INTO t (${kinds.map((_, i) => `c${i}`).join(", ")}) VALUES (${kinds.map(() => "?").join(", ")})`)
        for (const row of rows) insert.run(...row.map(stored))
        // Output names are distinct, as EK8004 requires of a checked query.
        const outputs = projection.map(({ column, alias }, i) => ({ column, name: alias ? `a${i}` : `c${column}`, alias }))
        const distinct = outputs.filter((o, i) => outputs.findIndex((p) => p.name === o.name) === i)
        const select = `SELECT ${distinct.map((o) => (o.alias ? `c${o.column} AS ${o.name}` : o.name)).join(", ")} FROM t ORDER BY rid`
        // The columns the compiler names: those whose inferred type is boolean or boolean | null.
        const booleans = distinct.filter((o) => kinds[o.column] === "bool" || kinds[o.column] === "nullbool").map((o) => o.name)
        const tag = (strings: TemplateStringsArray, ...params: ReadonlyArray<unknown>) =>
          Effect.sync((): unknown => {
            const all = db.query(strings.join("?")).all(...(params as Array<number>))
            return shape === "rows" ? all : shape === "option" ? Option.fromNullishOr(all[0]) : all[0]
          })
        const result = Effect.runSync($sqlBooleans(tag, booleans)([select] as unknown as TemplateStringsArray))
        const expected = rows.map((row) => Object.fromEntries(distinct.map((o) => [o.name, row[o.column]!])))
        const got: ReadonlyArray<unknown> =
          shape === "rows" ? (result as ReadonlyArray<unknown>) : shape === "option" ? Option.toArray(result as Option.Option<unknown>) : result === undefined ? [] : [result]
        expect(got).toEqual(shape === "rows" ? expected : expected.slice(0, 1))
        for (const [r, row] of (got as ReadonlyArray<Record<string, unknown>>).entries()) {
          for (const o of distinct) {
            const want = rows[r]![o.column]!
            expect(typeof row[o.name]).toBe(typeof want)
          }
        }
      } finally {
        db.close()
      }
    }),
    { numRuns: 300, seed: 20261201 }
  )
})
