/**
 * Full-text search for the SQL memory store (VIP-66, `recall: "fts"`): the
 * database matches and ranks, and only matching rows leave it.
 *
 * - SQLite: two FTS5 tables, `memory_facts_fts` and `memory_notes_fts`, kept
 *   current by triggers, so a fact another program writes is indexed too. An
 *   entry belongs to a row's identity (a fact's bank and key, a note's id),
 *   which `memory_facts_fts_docs` and `memory_notes_fts_docs` map to it, so
 *   a row replaced under another rowid keeps one entry. They are created, and filled
 *   from the rows already there, the first time a search runs; a store that
 *   never searches full text gets no extra table. Rank is BM25.
 * - PostgreSQL: `to_tsvector` and `ts_rank` with the `simple` configuration,
 *   computed by the query.
 * - Any other database, or a SQLite built without FTS5, fails with
 *   `fts_not_enabled`.
 *
 * A search returns the rows `searchRows` would (facts that have not expired,
 * notes no accepted note supersedes) that match at least one term.
 *
 * @internal
 */
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type { SqlClient } from "effect/sql"
import type { MemoryError, Namespace, SearchRow } from "../Memory.js"
import type { Fail } from "./memoryStore.js"

interface Hit {
  readonly key: string
  readonly text: string
  readonly at: number | string | bigint
  readonly score: number | string
}

const factBody = (row: string): string =>
  `${row}.fact_key || ' ' || CASE WHEN json_valid(${row}.value_json)
    THEN COALESCE(json_extract(${row}.value_json, '$.content'), ${row}.value_json) ELSE ${row}.value_json END`

// One table's index. A row is indexed under its logical identity, `columns`,
// not its rowid: `<name>_fts_docs` gives each identity the rowid of its entry
// in `<name>_fts`. A program that replaces a row with `INSERT OR REPLACE`
// while `recursive_triggers` is off fires no delete trigger and may move the
// row to another rowid; its insert trigger still finds the entry by identity
// and replaces it, so no entry is left for a later row to inherit.
const indexOf = (table: string, columns: ReadonlyArray<string>, body: (row: string) => string): ReadonlyArray<string> => {
  const fts = `${table}_fts`
  const docs = `${table}_fts_docs`
  const list = columns.join(", ")
  const same = (row: string) => columns.map((column) => `${column} = ${row}.${column}`).join(" AND ")
  const forget = (row: string) => `DELETE FROM ${fts} WHERE rowid IN (SELECT doc FROM ${docs} WHERE ${same(row)});`
  const put = `${forget("new")}
    INSERT INTO ${docs} (${list}) SELECT ${columns.map((column) => `new.${column}`).join(", ")}
      WHERE NOT EXISTS (SELECT 1 FROM ${docs} WHERE ${same("new")});
    INSERT INTO ${fts} (rowid, body) SELECT doc, ${body("new")} FROM ${docs} WHERE ${same("new")};`
  const drop = `${forget("old")}
    DELETE FROM ${docs} WHERE ${same("old")};`
  return [
    // An index an earlier build of this module keyed by rowid is rebuilt.
    ...["insert", "update", "delete"].map((event) => `DROP TRIGGER IF EXISTS ${fts}_${event}`),
    `DROP TABLE IF EXISTS ${fts}`,
    `CREATE VIRTUAL TABLE ${fts} USING fts5(body)`,
    `CREATE TABLE ${docs} (doc INTEGER PRIMARY KEY, ${columns.map((column) => `${column} TEXT NOT NULL`).join(", ")}, UNIQUE (${list}))`,
    `CREATE TRIGGER ${fts}_insert AFTER INSERT ON ${table} BEGIN
    ${put}
  END`,
    `CREATE TRIGGER ${fts}_update AFTER UPDATE ON ${table} BEGIN
    ${drop}
    ${put}
  END`,
    `CREATE TRIGGER ${fts}_delete AFTER DELETE ON ${table} BEGIN
    ${drop}
  END`,
    `INSERT INTO ${docs} (${list}) SELECT ${list} FROM ${table}`,
    `INSERT INTO ${fts} (rowid, body) SELECT docs.doc, ${body("new")} FROM ${table} new
      JOIN ${docs} docs ON ${columns.map((column) => `docs.${column} = new.${column}`).join(" AND ")}`
  ]
}

const factIdentity = ["namespace_kind", "namespace_id", "fact_key"]

const sqliteSetup = [
  ...indexOf("memory_facts", factIdentity, factBody),
  ...indexOf("memory_notes", ["id"], (row) => `${row}.text`)
]

// SQLite's answer to `CREATE VIRTUAL TABLE ... USING fts5` without FTS5.
const noModule = (cause: unknown): boolean => {
  for (let current = cause, depth = 0; current !== undefined && current !== null && depth < 8; depth++) {
    if (/no such module:\s*fts5/i.test(String((current as { readonly message?: unknown }).message ?? current))) return true
    current = (current as { readonly cause?: unknown }).cause
  }
  return false
}

const live = `notes.status = 'accepted' AND NOT EXISTS (
  SELECT 1 FROM memory_note_supersedes edges
  JOIN memory_notes superseder ON superseder.id = edges.superseder_id
  WHERE edges.target_id = notes.id AND superseder.status = 'accepted')`

/**
 * The store's `searchText` over `sql`. `text` reads a fact's recallable text
 * from its stored JSON, as `searchRows` does.
 */
export const make = (
  sql: SqlClient.SqlClient,
  fail: Fail,
  failure: (message: string) => (cause: unknown) => MemoryError,
  text: (value: string) => string
) => {
  const disabled = (why: string) => fail("fts_not_enabled", `full-text recall is not available: ${why}`)
  // The index's marker in the database's own schema says whether it exists,
  // and is read on every search: this process remembers nothing, so an index
  // a caller's rolled-back transaction took away is built again. A search
  // that finds no marker builds the index in one transaction and looks again
  // inside it, so a crash leaves no index or a whole one and the database,
  // not a lock of this module's, orders two searches that both find none. A
  // setup that failed, because another writer held the database past the
  // busy timeout, runs again on the next search.
  const marked = Effect.map(
    sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE name = ${"memory_notes_fts_docs"}`,
    (found) => found.length > 0
  )
  const sqliteReady = Effect.flatMap(marked, (found) =>
    found ? Effect.void : sql.withTransaction(Effect.gen(function*() {
      if (yield* marked) return
      for (const statement of sqliteSetup) yield* sql.unsafe(statement)
    })).pipe(
      // Only a SQLite built without the module has no full-text search;
      // any other failure is the database's own, and is passed on.
      Effect.mapError((cause): unknown => noModule(cause) ? disabled("this SQLite has no FTS5") : cause)
    ))

  const rows = (hits: ReadonlyArray<Hit>, read: (value: string) => string) =>
    hits.map((hit): SearchRow & { readonly score: number } => ({
      key: hit.key,
      text: read(hit.text),
      updatedAtMs: Number(hit.at),
      // BM25 is smaller for a better match, and never positive.
      score: Math.max(Math.abs(Number(hit.score)), Number.MIN_VALUE)
    }))

  const sqlite = (namespace: Namespace, terms: ReadonlyArray<string>, now: number) =>
    Effect.gen(function*() {
      yield* sqliteReady
      const match = terms.map((term) => `"${term.replaceAll("\"", "")}"`).join(" OR ")
      const facts = yield* sql<Hit>`SELECT facts.fact_key AS "key", facts.value_json AS "text",
          facts.updated_at_ms AS "at", bm25(memory_facts_fts) AS "score"
        FROM memory_facts_fts JOIN memory_facts_fts_docs docs ON docs.doc = memory_facts_fts.rowid
          JOIN memory_facts facts ON ${sql.unsafe(factIdentity.map((column) => `facts.${column} = docs.${column}`).join(" AND "))}
        WHERE memory_facts_fts MATCH ${match}
          AND facts.namespace_kind = ${namespace.kind} AND facts.namespace_id = ${namespace.id}
          AND (facts.ttl_ms IS NULL OR facts.updated_at_ms + facts.ttl_ms > ${now})`
      const notes = yield* sql<Hit>`SELECT notes.id AS "key", notes.text AS "text",
          notes.created_at_ms AS "at", bm25(memory_notes_fts) AS "score"
        FROM memory_notes_fts JOIN memory_notes_fts_docs docs ON docs.doc = memory_notes_fts.rowid
          JOIN memory_notes notes ON notes.id = docs.id
        WHERE memory_notes_fts MATCH ${match}
          AND notes.namespace_kind = ${namespace.kind} AND notes.namespace_id = ${namespace.id}
          AND ${sql.unsafe(live)}`
      return [...rows(facts, text), ...rows(notes, (value) => value)]
    })

  const postgres = (namespace: Namespace, terms: ReadonlyArray<string>, now: number) =>
    Effect.gen(function*() {
      const query = terms.map((term) => `'${term.replaceAll("'", "")}'`).join(" | ")
      const body = sql.unsafe(`to_tsvector('simple', facts.fact_key || ' ' || COALESCE(facts.value_json::jsonb ->> 'content', facts.value_json))`)
      const facts = yield* sql<Hit>`SELECT facts.fact_key AS "key", facts.value_json AS "text",
          facts.updated_at_ms AS "at", ts_rank(${body}, to_tsquery('simple', ${query})) AS "score"
        FROM memory_facts facts
        WHERE facts.namespace_kind = ${namespace.kind} AND facts.namespace_id = ${namespace.id}
          AND (facts.ttl_ms IS NULL OR facts.updated_at_ms + facts.ttl_ms > ${now})
          AND ${body} @@ to_tsquery('simple', ${query})`
      const notes = yield* sql<Hit>`SELECT notes.id AS "key", notes.text AS "text", notes.created_at_ms AS "at",
          ts_rank(to_tsvector('simple', notes.text), to_tsquery('simple', ${query})) AS "score"
        FROM memory_notes notes
        WHERE notes.namespace_kind = ${namespace.kind} AND notes.namespace_id = ${namespace.id}
          AND to_tsvector('simple', notes.text) @@ to_tsquery('simple', ${query})
          AND ${sql.unsafe(live)}`
      return [...rows(facts, text), ...rows(notes, (value) => value)]
    })

  return (namespace: Namespace, terms: ReadonlyArray<string>) =>
    Effect.gen(function*() {
      if (terms.length === 0) return []
      const now = yield* Clock.currentTimeMillis
      const search = sql.onDialectOrElse({
        sqlite: () => sqlite(namespace, terms, now),
        pg: () => postgres(namespace, terms, now),
        orElse: () => Effect.fail(disabled("this database is neither SQLite nor PostgreSQL"))
      })
      return yield* Effect.mapError(search, failure("could not search memory"))
    })
}
