import { afterAll, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer } from "effect"
import { AiError, EmbeddingModel } from "effect/ai"
import { TestClock } from "effect/testing"
import { Memory } from "vibelang-runtime/experimental"
import { spawnBounded } from "./subprocess"

// VIP-66's store and recall layers: Memory.sqlite over the host's own
// SQLite, and the "fts" and "semantic" rankings. The database is a real
// file; the embedding model is an in-process one with fixed vectors.

const scratch = mkdtempSync(join(tmpdir(), "memory-layers-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let files = 0
const database = () => join(scratch, `memory-${++files}.db`)

const run = <A, E>(effect: Effect.Effect<A, E, Memory.Memory>, layer: Layer.Layer<Memory.Memory, Memory.MemoryError>) =>
  Effect.runPromise(Effect.provide(effect, layer))
const codeOf = async (effect: Effect.Effect<unknown, Memory.MemoryError, Memory.Memory>, layer: Layer.Layer<Memory.Memory, Memory.MemoryError>) => {
  const exit = await Effect.runPromiseExit(Effect.provide(effect, layer))
  if (Exit.isSuccess(exit)) throw new Error(`expected a failure, got ${JSON.stringify(exit.value)}`)
  const error = Cause.findErrorOption(exit.cause)
  if (error._tag === "None") throw new Error(Cause.pretty(exit.cause))
  return error.value.code
}

test("sqlite: a later process over the same file recalls what an earlier one remembered", async () => {
  const filename = database()
  await run(Memory.remember({ bank: "global-notes", key: "release", text: "cut 0.1.0" }), Memory.sqlite({ filename }))
  // A second layer is a second connection, as a later process has.
  const rows = await run(Memory.recall({ banks: ["global-notes"], query: "release" }), Memory.sqlite({ filename }))
  expect(rows.map((row) => [row.bank, row.key, row.text])).toEqual([["global-notes", "release", "cut 0.1.0"]])
})

test("sqlite: a file that cannot be opened fails the layer with code store", async () => {
  const filename = join(scratch, "no-such-directory", "memory.db")
  expect(await codeOf(Memory.recall({ banks: ["global-notes"], query: "x" }), Memory.sqlite({ filename }))).toBe("store")
})

test("sqlite: a file that opens and cannot be set up fails with code store, and its connection is closed", async () => {
  // Not a database: SQLite opens it lazily, and the journal mode pragma is
  // the first statement to read it.
  const filename = database()
  writeFileSync(filename, "this file is not a SQLite database, and is longer than its header\n".repeat(64))
  const close = Database.prototype.close
  let opened = 0
  let closed = 0
  const run = Database.prototype.run
  const seen = new Set<Database>()
  Database.prototype.run = function(this: Database, ...args: Parameters<typeof run>) {
    if (!seen.has(this)) opened += seen.add(this) ? 1 : 0
    return run.apply(this, args)
  } as typeof run
  Database.prototype.close = function(this: Database, ...args: Parameters<typeof close>) {
    if (seen.has(this)) closed += 1
    return close.apply(this, args)
  } as typeof close
  try {
    expect(await codeOf(Memory.recall({ banks: ["global-notes"], query: "x" }), Memory.sqlite({ filename }))).toBe("store")
    expect(await codeOf(Memory.recall({ banks: ["global-notes"], query: "x" }), Memory.sqlite({ filename }))).toBe("store")
  } finally {
    Database.prototype.run = run
    Database.prototype.close = close
  }
  expect(opened).toBe(2)
  expect(closed).toBe(2)
})

test("sqlite on Node: the same file is read through node:sqlite", async () => {
  const filename = database()
  await run(Memory.remember({ bank: "agent-reviewer", key: "style", text: "prefer early returns" }), Memory.sqlite({ filename }))
  const project = mkdtempSync(join(scratch, "node-project-"))
  const packageDir = fileURLToPath(new URL("..", import.meta.url))
  mkdirSync(join(project, "node_modules"))
  symlinkSync(packageDir, join(project, "node_modules", "vibelang-runtime"), "dir")
  symlinkSync(join(packageDir, "node_modules", "effect"), join(project, "node_modules", "effect"), "dir")
  writeFileSync(join(project, "package.json"), '{"type":"module"}')
  writeFileSync(join(project, "main.mjs"), `
import { Effect } from "effect"
import { Memory } from "vibelang-runtime/experimental"
const layer = Memory.sqlite({ filename: ${JSON.stringify(filename)}, recall: "fts" })
const rows = await Effect.runPromise(Effect.provide(Effect.gen(function*() {
  yield* Memory.remember({ bank: "agent-reviewer", key: "tests", text: "run the narrow test first" })
  yield* Memory.note("agent-reviewer", "returns are reviewed on Fridays", { id: "n1" })
  return yield* Memory.recall({ banks: ["agent-reviewer"], query: "returns" })
}), layer))
console.log(JSON.stringify({ bun: typeof Bun !== "undefined", keys: rows.map((row) => row.key).sort() }))
`)
  const result = await spawnBounded(["node", "--no-warnings", "main.mjs"], { cwd: project })
  expect(String(result.stderr)).toBe("")
  expect(JSON.parse(String(result.stdout))).toEqual({ bun: false, keys: ["n1", "style"] })
  // And Bun reads what Node wrote.
  const back = await run(Memory.recall({ banks: ["agent-reviewer"], query: "narrow" }), Memory.sqlite({ filename }))
  expect(back.map((row) => row.key)).toEqual(["tests"])
}, 60_000)

test("fts: the database matches whole words, ranks the better match first, and indexes rows written before it was asked", async () => {
  const filename = database()
  // Written with keyword recall: no full-text index exists yet.
  await run(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "global-notes", key: "deploy", text: "deploy on Tuesday after the deploy checklist; a deploy needs two approvals" })
      yield* Memory.remember({ bank: "global-notes", key: "lunch", text: "the team eats lunch near the deployment office and talks about many other unrelated things all day long" })
      yield* Memory.remember({ bank: "global-notes", key: "once", text: "we deploy rarely, and mostly we write long documents about the weather and other topics that pad this row out" })
    }),
    Memory.sqlite({ filename })
  )
  const fts = Memory.sqlite({ filename, recall: "fts" })
  const rows = await run(Memory.recall({ banks: ["global-notes"], query: "deploy" }), fts)
  // "deployment" holds "deploy" as a substring, which keyword recall matches
  // and a word match does not.
  expect(rows.map((row) => row.key)).toEqual(["deploy", "once"])
  expect(rows[0]!.score).toBeGreaterThan(rows[1]!.score)
  const keyword = await run(Memory.recall({ banks: ["global-notes"], query: "deploy" }), Memory.sqlite({ filename }))
  expect(keyword.map((row) => row.key).sort()).toEqual(["deploy", "lunch", "once"])
})

test("fts: a rewritten fact is found by its new text only, and banks stay isolated", async () => {
  const fts = Memory.sqlite({ filename: database(), recall: "fts" })
  const result = await run(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "editor", text: "uses vim" })
      yield* Memory.remember({ bank: "user-bob", key: "editor", text: "uses vim too" })
      const first = yield* Memory.recall({ banks: ["user-ada"], query: "vim" })
      yield* Memory.remember({ bank: "user-ada", key: "editor", text: "uses helix" })
      return {
        first: first.map((row) => `${row.bank}/${row.text}`),
        old: yield* Memory.recall({ banks: ["user-ada"], query: "vim" }),
        fresh: (yield* Memory.recall({ banks: ["user-ada"], query: "helix" })).map((row) => row.text),
        both: (yield* Memory.recall({ banks: ["user-ada", "user-bob"], query: "vim helix" })).map((row) => row.bank).sort(),
        punctuation: yield* Memory.recall({ banks: ["user-ada"], query: "\"; DROP TABLE memory_facts; --" })
      }
    }),
    fts
  )
  expect(result.first).toEqual(["user-ada/uses vim"])
  expect(result.old).toEqual([])
  expect(result.fresh).toEqual(["uses helix"])
  expect(result.both).toEqual(["user-ada", "user-bob"])
  expect(result.punctuation).toEqual([])
})

test("fts: an expired fact and a superseded note are not recalled, and the answer is still cut to its budget", async () => {
  const fts = Memory.sqlite({ filename: database(), recall: "fts" })
  const result = await Effect.runPromise(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "global-notes", key: "temp", text: "token rotates hourly", ttlMs: 1_000 })
      yield* Memory.note("global-notes", "the token lives in the vault", { id: "old" })
      const before = (yield* Memory.recall({ banks: ["global-notes"], query: "token" })).map((row) => row.key).sort()
      yield* TestClock.adjust("2 seconds")
      yield* Memory.note("global-notes", "the token lives in the keychain", { id: "new", supersedes: "old" })
      const after = (yield* Memory.recall({ banks: ["global-notes"], query: "token" })).map((row) => row.key)
      const capped = yield* Memory.recall({ banks: ["global-notes"], query: "token", maxBytes: 90 })
      return { before, after, bytes: new TextEncoder().encode(JSON.stringify(capped)).byteLength, capped: capped.length }
    }).pipe(Effect.provide(Layer.merge(fts, TestClock.layer())))
  )
  expect(result.before).toEqual(["old", "temp"])
  expect(result.after).toEqual(["new"])
  expect(result.capped).toBe(1)
  expect(result.bytes).toBeLessThanOrEqual(90)
})

test("fts: a writer holding the database during the first search fails that search as a store error, and the next search works", async () => {
  const filename = database()
  const fts = Memory.sqlite({ filename, recall: "fts" })
  const recall = Memory.recall({ banks: ["user-ada"], query: "vim" })
  const result = await Effect.runPromise(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "editor", text: "uses vim" })
      // Another connection takes the write lock and keeps it past the busy timeout.
      const other = new Database(filename)
      other.run("BEGIN IMMEDIATE")
      other.run("INSERT INTO memory_facts (namespace_kind, namespace_id, fact_key, value_json, provenance_json, created_at_ms, updated_at_ms) VALUES ('user', 'zed', 'k', '{}', '{}', 0, 0)")
      const locked = yield* Effect.flip(recall)
      other.run("ROLLBACK")
      other.close()
      return { locked, after: (yield* recall).map((row) => row.text) }
    }).pipe(Effect.provide(fts))
  )
  expect(result.locked.code).toBe("store")
  expect(result.locked.message).toContain("could not search memory")
  expect(result.after).toEqual(["uses vim"])
}, 30_000)

// Another program replaces a fact's row with `INSERT OR REPLACE`. SQLite's
// `recursive_triggers` is off by default, so the row it deletes on the way
// fires no delete trigger.
const replaceFact = (other: Database, key: string, from: string, to: string, rowid?: number) => {
  other.run("PRAGMA recursive_triggers = OFF")
  const row = other.query("SELECT * FROM memory_facts WHERE fact_key = ?").get(key) as Record<string, string | number | null>
  const columns = Object.keys(row)
  const values = columns.map((column) => column === "value_json" ? String(row[column]).replace(from, to) : row[column])
  other.run(
    `INSERT OR REPLACE INTO memory_facts (${rowid === undefined ? "" : "rowid, "}${columns.join(", ")}) VALUES (${rowid === undefined ? "" : "?, "}${columns.map(() => "?").join(", ")})`,
    rowid === undefined ? values : [rowid, ...values]
  )
}

test("fts: a fact another program replaces in place, keeping its rowid, is found by its new text only", async () => {
  const filename = database()
  const result = await run(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "editor", text: "uses vim" })
      const first = (yield* Memory.recall({ banks: ["user-ada"], query: "vim" })).map((row) => row.key)
      const other = new Database(filename)
      const rowid = (other.query("SELECT rowid FROM memory_facts").get() as { rowid: number }).rowid
      replaceFact(other, "editor", "vim", "helix", rowid)
      const kept = (other.query("SELECT rowid FROM memory_facts").get() as { rowid: number }).rowid === rowid
      other.close()
      return {
        first,
        kept,
        old: yield* Memory.recall({ banks: ["user-ada"], query: "vim" }),
        fresh: (yield* Memory.recall({ banks: ["user-ada"], query: "helix" })).map((row) => row.text)
      }
    }),
    Memory.sqlite({ filename, recall: "fts" })
  )
  expect(result.first).toEqual(["editor"])
  expect(result.kept).toBe(true)
  expect(result.old).toEqual([])
  expect(result.fresh).toEqual(["uses helix"])
})

test("fts: a replaced fact that moved to a new rowid leaves nothing for the fact that takes its old rowid to match", async () => {
  const filename = database()
  const result = await run(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "editor", text: "uses vim" })
      yield* Memory.remember({ bank: "user-ada", key: "shell", text: "uses fish" })
      yield* Memory.recall({ banks: ["user-ada"], query: "vim" })
      const other = new Database(filename)
      const rowidOf = (key: string) => (other.query("SELECT rowid FROM memory_facts WHERE fact_key = ?").get(key) as { rowid: number }).rowid
      const old = rowidOf("editor")
      replaceFact(other, "editor", "vim", "helix")
      const moved = rowidOf("editor") !== old
      // An unrelated fact takes the rowid the replaced row had, by a plain insert.
      other.run(
        "INSERT INTO memory_facts (rowid, namespace_kind, namespace_id, fact_key, value_json, provenance_json, created_at_ms, updated_at_ms) SELECT ?, namespace_kind, namespace_id, 'pet', replace(value_json, 'uses fish', 'has a cat'), provenance_json, created_at_ms, updated_at_ms FROM memory_facts WHERE fact_key = 'shell'",
        [old]
      )
      const reused = rowidOf("pet") === old
      other.close()
      return {
        moved,
        reused,
        vim: yield* Memory.recall({ banks: ["user-ada"], query: "vim" }),
        now: (yield* Memory.recall({ banks: ["user-ada"], query: "helix cat" })).map((row) => `${row.key}: ${row.text}`).sort()
      }
    }),
    Memory.sqlite({ filename, recall: "fts" })
  )
  expect(result.moved).toBe(true)
  expect(result.reused).toBe(true)
  expect(result.vim).toEqual([])
  expect(result.now).toEqual(["editor: uses helix", "pet: has a cat"])
})

test("fts: a store with no full-text search fails with fts_not_enabled", async () => {
  const layer = Memory.layerStore(Memory.makeMemoryStore(), { recall: Memory.fts })
  const recall = Effect.andThen(Memory.remember({ bank: "global-notes", key: "k", text: "words" }), Memory.recall({ banks: ["global-notes"], query: "words" }))
  expect(await codeOf(recall, layer)).toBe("fts_not_enabled")
})

// An embedding model with fixed vectors: each text is placed on three axes
// by the concepts it mentions, whatever words it uses.
const concepts: ReadonlyArray<ReadonlyArray<string>> = [
  ["car", "automobile", "vehicle", "engine"],
  ["dinner", "food", "meal", "pasta"],
  ["invoice", "payment", "billing"]
]
const vectorOf = (text: string) => concepts.map((words) => words.some((word) => text.toLowerCase().includes(word)) ? 1 : 0)
const embedding = (calls: Array<ReadonlyArray<string>>, fault?: () => boolean) =>
  Layer.effect(
    EmbeddingModel.EmbeddingModel,
    EmbeddingModel.make({
      embedMany: ({ inputs }) => {
        calls.push(inputs)
        return fault?.() === true
          ? Effect.fail(AiError.make({ module: "Test", method: "embedMany", reason: new AiError.InternalProviderError({ description: "down" }) }))
          : Effect.succeed({ results: inputs.map(vectorOf), usage: { inputTokens: undefined } })
      }
    })
  )

test("semantic: a row is recalled by meaning, with no word in common, and each text is embedded once", async () => {
  const calls: Array<ReadonlyArray<string>> = []
  const layer = Memory.sqlite({ filename: database(), recall: "semantic" }).pipe(Layer.provide(embedding(calls)))
  const result = await run(
    Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "transport", text: "drives an old automobile" })
      yield* Memory.remember({ bank: "user-ada", key: "tonight", text: "wants pasta" })
      yield* Memory.remember({ bank: "user-ada", key: "hobby", text: "plays chess" })
      const car = yield* Memory.recall({ banks: ["user-ada"], query: "what car does she have" })
      const again = yield* Memory.recall({ banks: ["user-ada"], query: "what car does she have" })
      const mixed = yield* Memory.recall({ banks: ["user-ada"], query: "food and a vehicle" })
      return { car, again, mixed: mixed.map((row) => row.key).sort() }
    }),
    layer
  )
  expect(result.car.map((row) => row.key)).toEqual(["transport"])
  expect(result.car[0]!.score).toBeCloseTo(1, 6)
  expect(result.again).toEqual(result.car)
  expect(result.mixed).toEqual(["tonight", "transport"])
  // Three rows and the first query, then nothing for the repeat, then only
  // the new query.
  expect(calls.flat().filter((text) => text.includes("automobile"))).toHaveLength(1)
  expect(calls.flat()).toHaveLength(5)
})

test("semantic: a recall keeps the vectors it read when a concurrent recall fills the cache and evicts them", async () => {
  // The embedding of "slow" waits on a gate, so recall A is suspended holding
  // a cache hit for its row while recall B embeds enough rows to evict it.
  const result = await Effect.runPromise(Effect.gen(function*() {
    const gate = yield* Deferred.make<void>()
    const waiting = yield* Deferred.make<void>()
    const model = yield* EmbeddingModel.make({
      embedMany: ({ inputs }) =>
        Effect.as(
          inputs.includes("slow car") ? Effect.andThen(Deferred.succeed(waiting, void 0), Deferred.await(gate)) : Effect.void,
          { results: inputs.map(vectorOf), usage: { inputTokens: undefined } }
        )
    })
    const ranking = yield* Effect.provideService(Memory.semantic(), EmbeddingModel.EmbeddingModel, model)
    const store = Memory.makeMemoryStore()
    const program = Effect.gen(function*() {
      yield* Memory.remember({ bank: "user-ada", key: "transport", text: "drives an old automobile" })
      yield* Effect.forEach(
        Array.from({ length: 4_200 }, (_, index) => index),
        (index) => Memory.remember({ bank: "user-bob", key: `fact-${index}`, text: `plays chess game ${index}` }),
        { discard: true }
      )
      // The row's vector is cached.
      yield* Memory.recall({ banks: ["user-ada"], query: "a vehicle" })
      const slow = yield* Effect.forkChild(Memory.recall({ banks: ["user-ada"], query: "slow car" }))
      yield* Deferred.await(waiting)
      yield* Memory.recall({ banks: ["user-bob"], query: "chess", maxBytes: 1_000 })
      yield* Deferred.succeed(gate, void 0)
      return yield* Fiber.join(slow)
    })
    return yield* Effect.provide(program, Memory.layerStore(store, { recall: ranking }))
  }).pipe(Effect.timeout(Duration.seconds(30))))
  expect(result.map((row) => row.key)).toEqual(["transport"])
}, 40_000)

test("semantic: recalls that fail after their first batch do not grow the vector cache past its bound", async () => {
  // Each bank holds 70 rows, so a recall embeds two batches: the query and
  // 63 rows, then 7 rows. While `down`, the second batch fails.
  const banks = 70
  const sent: Array<ReadonlyArray<string>> = []
  let down = true
  const result = await Effect.runPromise(Effect.gen(function*() {
    const model = yield* EmbeddingModel.make({
      embedMany: ({ inputs }) => {
        sent.push(inputs)
        return down && !inputs.some((text) => text.startsWith("query "))
          ? Effect.fail(AiError.make({ module: "Test", method: "embedMany", reason: new AiError.InternalProviderError({ description: "down" }) }))
          : Effect.succeed({ results: inputs.map(vectorOf), usage: { inputTokens: undefined } })
      }
    })
    const ranking = yield* Effect.provideService(Memory.semantic(), EmbeddingModel.EmbeddingModel, model)
    const program = Effect.gen(function*() {
      for (let bank = 0; bank < banks; bank++) {
        yield* Effect.forEach(
          Array.from({ length: 70 }, (_, index) => index),
          (index) => Memory.remember({ bank: `user-u${bank}`, key: `fact-${String(index).padStart(2, "0")}`, text: `car ${bank} ${index}` }),
          { discard: true }
        )
      }
      const codes: Array<string> = []
      for (let bank = 0; bank < banks; bank++) {
        codes.push((yield* Effect.flip(Memory.recall({ banks: [`user-u${bank}`], query: `query car ${bank}` }))).code)
      }
      // 70 first batches of 64 texts are 4,480 vectors, more than the 4,096
      // the cache keeps: the first recall's are the oldest, and are gone.
      down = false
      sent.length = 0
      const rows = yield* Memory.recall({ banks: ["user-u0"], query: "query car 0", maxBytes: 65_536 })
      return { codes: new Set(codes), rows: rows.length }
    })
    return yield* Effect.provide(program, Memory.layerStore(Memory.makeMemoryStore(), { recall: ranking }))
  }).pipe(Effect.timeout(Duration.seconds(60))))
  expect([...result.codes]).toEqual(["embedding_unavailable"])
  expect(result.rows).toBeGreaterThan(0)
  // Evicted, so asked for again: the query and all 70 rows.
  expect(sent.flat()).toHaveLength(71)
}, 90_000)

test("semantic: an embedding model that cannot be reached fails the recall with embedding_unavailable", async () => {
  const layer = Memory.sqlite({ filename: database(), recall: "semantic" }).pipe(Layer.provide(embedding([], () => true)))
  const recall = Effect.andThen(Memory.remember({ bank: "user-ada", key: "k", text: "a car" }), Memory.recall({ banks: ["user-ada"], query: "car" }))
  expect(await codeOf(recall, layer)).toBe("embedding_unavailable")
})

// A project that has the runtime and everything it needs installed except
// the PostgreSQL driver: the runtime's built files are copied, so the driver
// is looked for in this project and not beside the runtime's own sources.
const projectWithoutDriver = () => {
  const project = mkdtempSync(join(scratch, "no-driver-"))
  const packageDir = fileURLToPath(new URL("..", import.meta.url))
  const modules = join(project, "node_modules")
  mkdirSync(join(modules, "vibelang-runtime"), { recursive: true })
  cpSync(join(packageDir, "package.json"), join(modules, "vibelang-runtime", "package.json"))
  cpSync(join(packageDir, "dist"), join(modules, "vibelang-runtime", "dist"), { recursive: true })
  const link = (from: string, to: string) => {
    for (const name of readdirSync(from)) {
      if (name.startsWith(".")) continue
      if (name.startsWith("@")) {
        mkdirSync(join(to, name), { recursive: true })
        link(join(from, name), join(to, name))
      } else if (name !== "sql-pg") symlinkSync(join(from, name), join(to, name), "dir")
    }
  }
  link(join(packageDir, "node_modules"), modules)
  writeFileSync(join(project, "package.json"), '{"type":"module"}')
  return project
}

test("postgres: without its driver the layer fails with code store and says what to install, and does not quote the url", async () => {
  const project = projectWithoutDriver()
  expect(existsSync(join(project, "node_modules", "@effect", "sql-pg"))).toBe(false)
  writeFileSync(join(project, "main.mjs"), `
import { Cause, Effect } from "effect"
import { Memory } from "vibelang-runtime/experimental"
const layer = Memory.postgres({ url: "postgres://ada:hunter2@127.0.0.1:1/memory" })
const exit = await Effect.runPromiseExit(Effect.provide(Memory.recall({ banks: ["global-notes"], query: "x" }), layer))
const error = exit._tag === "Failure" ? Cause.findErrorOption(exit.cause) : undefined
console.log(JSON.stringify({ code: error?.value?.code, message: error?.value?.message, exit: JSON.stringify(exit) }))
`)
  const result = await spawnBounded(["node", "--no-warnings", "main.mjs"], { cwd: project })
  expect(String(result.stderr)).toBe("")
  const seen = JSON.parse(String(result.stdout)) as { readonly code: string; readonly message: string; readonly exit: string }
  expect(seen.code).toBe("store")
  expect(seen.message).toBe("Memory.postgres needs @effect/sql-pg: install it beside vibelang-runtime")
  expect(seen.exit).not.toContain("hunter2")
}, 60_000)

test("postgres: with the driver, a server that refuses the connection fails with code store, and the failure does not quote the url", async () => {
  const layer = Memory.postgres({ url: "postgres://ada:hunter2@127.0.0.1:1/memory" })
  const exit = await Effect.runPromiseExit(Effect.provide(Memory.recall({ banks: ["global-notes"], query: "x" }), layer))
  if (Exit.isSuccess(exit)) throw new Error("expected a failure")
  const error = Cause.findErrorOption(exit.cause)
  if (error._tag === "None") throw new Error(Cause.pretty(exit.cause))
  expect(error.value.code).toBe("store")
  // The driver connects on first use, so the first statement meets the refusal.
  expect(error.value.message).toStartWith("could not create the memory tables")
  expect(error.value.message).not.toContain("needs @effect/sql-pg")
  expect(JSON.stringify(exit)).not.toContain("hunter2")
  expect(Cause.pretty(exit.cause)).not.toContain("hunter2")
}, 60_000)

// A real PostgreSQL server, named by VIBELANG_TEST_POSTGRES_URL. The test is
// skipped, and reported as skipped, when the variable is not set.
const postgresUrl = process.env["VIBELANG_TEST_POSTGRES_URL"]

test.skipIf(postgresUrl === undefined || postgresUrl === "")(
  "postgres: a later connection recalls what an earlier one remembered, by keyword and by full text",
  async () => {
    const bank = `user-pg${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`
    const other = `${bank}b`
    const keywordLayer = Memory.postgres({ url: postgresUrl! })
    const ftsLayer = Memory.postgres({ url: postgresUrl!, recall: "fts" })
    await run(
      Effect.gen(function*() {
        yield* Memory.remember({ bank, key: "editor", text: "uses vim" })
        yield* Memory.remember({ bank, key: "deploy", text: "deploy on Tuesday after the deploy checklist; a deploy needs two approvals" })
        yield* Memory.remember({ bank, key: "once", text: "we deploy rarely, and mostly we write long documents about the weather and other topics that pad this row out" })
        yield* Memory.remember({ bank, key: "lunch", text: "the team eats lunch near the deployment office" })
        yield* Memory.remember({ bank: other, key: "editor", text: "uses vim too" })
        yield* Memory.note(bank, "the vault holds the token", { id: `${bank}-old` })
        yield* Memory.note(bank, "the keychain holds the token", { id: `${bank}-new`, supersedes: `${bank}-old` })
        yield* Memory.remember({ bank, key: "editor", text: "uses helix" })
      }),
      keywordLayer
    )
    // A second layer is a second connection pool, as a later process has.
    const result = await run(
      Effect.gen(function*() {
        return {
          deploy: (yield* Memory.recall({ banks: [bank], query: "deploy" })).map((row) => row.key),
          replaced: yield* Memory.recall({ banks: [bank], query: "vim" }),
          fresh: (yield* Memory.recall({ banks: [bank], query: "helix" })).map((row) => `${row.bank}/${row.text}`),
          otherBank: (yield* Memory.recall({ banks: [other], query: "vim" })).map((row) => row.text),
          token: (yield* Memory.recall({ banks: [bank], query: "token" })).map((row) => row.text),
          punctuation: yield* Memory.recall({ banks: [bank], query: "'; DROP TABLE memory_facts; --" })
        }
      }),
      ftsLayer
    )
    // Whole words: "deployment" is not "deploy". The row that says it more ranks first.
    expect(result.deploy).toEqual(["deploy", "once"])
    expect(result.replaced).toEqual([])
    expect(result.fresh).toEqual([`${bank}/uses helix`])
    expect(result.otherBank).toEqual(["uses vim too"])
    expect(result.token).toEqual(["the keychain holds the token"])
    expect(result.punctuation).toEqual([])
    const keyword = await run(Memory.recall({ banks: [bank], query: "helix" }), keywordLayer)
    expect(keyword.map((row) => row.text)).toEqual(["uses helix"])
  },
  60_000
)
