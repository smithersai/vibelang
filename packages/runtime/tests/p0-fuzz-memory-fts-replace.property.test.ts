import { Database } from "bun:sqlite"
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, ManagedRuntime } from "effect"
import * as fc from "fast-check"
import { Memory } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-66, `Memory.sqlite({ recall: "fts" })`): after any sequence
// of writes, a full-text recall for a word returns exactly the facts whose
// current text holds it, and no write another program makes fails because
// of the index. The generated sequence mixes the store's own writes with
// another connection's `INSERT OR REPLACE` (keeping the rowid, taking a
// fresh one, moving past the last one or down to the lowest free one), plain
// `INSERT` (at the next rowid or the lowest free one), `UPDATE` and `DELETE`,
// each with `recursive_triggers` on or off.
//
// Review finding covered: SQLite full-text recall can return a replacement
// fact for a word it no longer contains.

const seed = 0x70f0226
const scratch = mkdtempSync(join(tmpdir(), "p0-fuzz-memory-fts-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const words = ["vim", "helix", "emacs", "nano"] as const
const keys = ["k1", "k2", "k3", "k4"] as const
const text = fc.uniqueArray(fc.constantFrom(...words), { minLength: 1, maxLength: 2 }).map((chosen) => chosen.join(" "))
const key = fc.constantFrom(...keys)
const op = fc.oneof(
  fc.record({ kind: fc.constant("remember" as const), key, text }),
  fc.record({
    kind: fc.constant("replace" as const),
    key,
    text,
    rowid: fc.constantFrom("keep" as const, "fresh" as const, "move" as const, "lowest" as const),
    recursive: fc.boolean()
  }),
  fc.record({ kind: fc.constant("insert" as const), key, text, rowid: fc.constantFrom("next" as const, "lowest" as const) }),
  fc.record({ kind: fc.constant("update" as const), key, text }),
  fc.record({ kind: fc.constant("delete" as const), key, recursive: fc.boolean() })
)
const scenario = fc.record({ first: fc.record({ key, text }), ops: fc.array(op, { minLength: 1, maxLength: 10 }) })

type Row = Record<string, string | number | null>
let files = 0

test("P0 fuzz: full-text recall finds a fact by its current words only, whoever replaced, moved or deleted its row", async () => {
  await fc.assert(
    fc.asyncProperty(scenario, async ({ first, ops }) => {
      const filename = join(scratch, `memory-${++files}.db`)
      const runtime = ManagedRuntime.make(Memory.sqlite({ filename, recall: "fts" }))
      const model = new Map<string, string>()
      const check = async (after: string) => {
        for (const word of words) {
          const found = await runtime.runPromise(Memory.recall({ banks: ["user-ada"], query: word }))
          const expected = [...model].filter(([, value]) => value.split(" ").includes(word)).map(([name]) => name).sort()
          expect([after, word, found.map((row) => row.key).sort()]).toEqual([after, word, expected])
        }
      }
      try {
        await runtime.runPromise(Memory.remember({ bank: "user-ada", key: first.key, text: first.text }))
        model.set(first.key, first.text)
        // The first search builds the index; every later write meets its triggers.
        await check("the first write")
        const other = new Database(filename)
        other.run("PRAGMA busy_timeout = 5000")
        // A row to copy the other columns from, and the lowest rowid no row has.
        const { __rowid: _, ...template } = other.query("SELECT rowid AS __rowid, * FROM memory_facts").get() as Row
        const lowestFree = (): number => {
          const used = new Set((other.query("SELECT rowid FROM memory_facts").all() as Array<{ rowid: number }>).map((row) => row.rowid))
          let free = 1
          while (used.has(free)) free++
          return free
        }
        const write = (verb: string, values: Row, rowid: number | undefined) => {
          const columns = Object.keys(values)
          other.run(
            `${verb} INTO memory_facts (${rowid === undefined ? "" : "rowid, "}${columns.join(", ")}) VALUES (${rowid === undefined ? "" : "?, "}${
              columns.map(() => "?").join(", ")
            })`,
            rowid === undefined ? Object.values(values) : [rowid, ...Object.values(values)]
          )
        }
        try {
          for (const [index, step] of ops.entries()) {
            const held = model.get(step.key)
            const row = other.query("SELECT rowid AS __rowid, * FROM memory_facts WHERE fact_key = ?").get(step.key) as Row | null
            if (step.kind === "remember") {
              await runtime.runPromise(Memory.remember({ bank: "user-ada", key: step.key, text: step.text }))
              model.set(step.key, step.text)
            } else if (step.kind === "insert") {
              // A plain insert needs a key no row has.
              if (held !== undefined) continue
              const value = String(template.value_json).replace(first.text, step.text)
              write("INSERT", { ...template, fact_key: step.key, value_json: value }, step.rowid === "lowest" ? lowestFree() : undefined)
              model.set(step.key, step.text)
            } else if (held === undefined || row === null) {
              // Another program can only replace, update or delete a row that is there.
              continue
            } else if (step.kind === "delete") {
              other.run(`PRAGMA recursive_triggers = ${step.recursive ? "ON" : "OFF"}`)
              other.run("DELETE FROM memory_facts WHERE fact_key = ?", [step.key])
              model.delete(step.key)
            } else if (step.kind === "update") {
              other.run("UPDATE memory_facts SET value_json = ? WHERE fact_key = ?", [
                String(row.value_json).replace(held, step.text),
                step.key
              ])
              model.set(step.key, step.text)
            } else {
              other.run(`PRAGMA recursive_triggers = ${step.recursive ? "ON" : "OFF"}`)
              const { __rowid: rowid, ...rest } = row
              const top = (other.query("SELECT MAX(rowid) AS top FROM memory_facts").get() as { top: number }).top
              const chosen = step.rowid === "keep"
                ? Number(rowid)
                : step.rowid === "move"
                ? top + 3
                : step.rowid === "lowest"
                ? lowestFree()
                : undefined
              write("INSERT OR REPLACE", { ...rest, value_json: String(rest.value_json).replace(held, step.text) }, chosen)
              model.set(step.key, step.text)
            }
            await check(`step ${index} (${step.kind})`)
          }
        } finally {
          other.close()
        }
      } finally {
        await runtime.dispose()
      }
    }),
    { seed, numRuns: 200 }
  )
}, 300_000)
