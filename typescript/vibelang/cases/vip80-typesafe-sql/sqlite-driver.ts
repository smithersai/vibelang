// A real SqlClient over node:sqlite: Effect's own client machinery
// (SqlClient.make, its SQLite acquirers and statement compiler) on a real
// in-memory SQLite database, as @effect/sql-sqlite-node builds one. Nothing
// here parses or rewrites SQL. `executed` records every statement exactly as
// SQLite received it, so the case can show that parameters are bound.
import { DatabaseSync } from "node:sqlite"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import * as Statement from "effect/sql/Statement"

export interface Executed {
  readonly sql: string
  readonly params: ReadonlyArray<unknown>
}

/** Every statement SQLite prepared, with the parameters bound to it. */
export const executed: Array<Executed> = []

const snakeToCamel = (key: string): string => key.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase())

type Row = Record<string, unknown>

export function makeInMemorySqliteLayer(): Layer.Layer<SqlClient.SqlClient> {
  return Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function*() {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (db) => Effect.sync(() => db.close())
      )
      db.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE notes (
          id TEXT PRIMARY KEY,
          author_id TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          archived INTEGER NOT NULL,
          score INTEGER NOT NULL,
          pinned INTEGER
        );
        INSERT INTO users (id, name) VALUES ('u_1', 'Ada');
      `)
      const fail = (cause: unknown) =>
        new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause, message: String(cause), operation: "execute" }) })
      const all = (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.try({
          try: () => {
            executed.push({ sql, params })
            return db.prepare(sql).all(...(params as Array<string | number | null>)) as ReadonlyArray<Row>
          },
          catch: fail
        })
      const values = (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.map(all(sql, params), (rows) => rows.map((row) => Object.values(row)))
      const run = (sql: string, params: ReadonlyArray<unknown>, transform?: (rows: ReadonlyArray<Row>) => ReadonlyArray<Row>) =>
        transform ? Effect.map(all(sql, params), transform) : all(sql, params)
      const connection = {
        execute: run,
        executeRaw: all,
        executeStream: () => Stream.die("executeStream is not implemented"),
        executeValues: values,
        executeValuesUnprepared: values,
        executeUnprepared: (sql: string, params: ReadonlyArray<unknown> | undefined, transform?: (rows: ReadonlyArray<Row>) => ReadonlyArray<Row>) =>
          run(sql, params ?? [], transform)
      }
      const { acquirer, borrower, onCommitFailure, transactionAcquirer, isTransaction } = SqlClient.makeSqliteAcquirers({
        connection: Effect.succeed(connection),
        semaphore: yield* Semaphore.make(1),
        isTransaction: () => db.isTransaction
      })
      return yield* SqlClient.make({
        acquirer,
        borrower,
        transactionAcquirer,
        onCommitFailure,
        isTransaction,
        compiler: Statement.makeCompilerSqlite(),
        driver: "node-sqlite-case",
        spanAttributes: [],
        beginTransaction: "BEGIN IMMEDIATE",
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
        // `naming: "snake_case"`: SQLite answers author_id, the schema says authorId.
        transformRows: Statement.defaultTransforms(snakeToCamel).array
      })
    })
  ).pipe(Layer.provide(Reactivity.layer))
}
