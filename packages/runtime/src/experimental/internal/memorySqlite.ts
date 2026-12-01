/**
 * Effect's `SqlClient` over the SQLite the host already has: `bun:sqlite` on
 * Bun, `node:sqlite` on Node. `Experimental.Memory.sqlite` uses it, so a
 * program that keeps memory in one file installs no driver.
 *
 * One connection serves the client, behind a semaphore; a transaction is
 * `BEGIN IMMEDIATE`, so two processes on one file take turns through
 * SQLite's own lock.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import { Reactivity } from "effect/reactivity"
import { SqlClient, SqlError, Statement } from "effect/sql"

type Row = Record<string, unknown>

/** What the client needs of a database, on either host. */
interface Database {
  readonly all: (sql: string, params: ReadonlyArray<unknown>) => ReadonlyArray<Row>
  readonly inTransaction: () => boolean
  readonly close: () => void
}

interface BunDatabase {
  readonly inTransaction: boolean
  query(sql: string): { all(...params: ReadonlyArray<unknown>): ReadonlyArray<Row> }
  run(sql: string): unknown
  close(): void
}

interface NodeDatabase {
  readonly isTransaction?: boolean
  prepare(sql: string): { all(...params: ReadonlyArray<unknown>): ReadonlyArray<Row> }
  exec(sql: string): void
  close(): void
}

const isBun = (): boolean => (globalThis as { readonly Bun?: unknown }).Bun !== undefined

// The specifier is a value, so a bundler for a host with neither module does
// not try to resolve it.
const load = <A>(specifier: string): Promise<A> => import(/* @vite-ignore */ specifier) as Promise<A>

const pragmas = ["PRAGMA busy_timeout = 5000", "PRAGMA journal_mode = WAL"]

const openBun = async (filename: string): Promise<Database> => {
  const module = await load<{ readonly Database: new(filename: string, options: { readonly create: boolean }) => BunDatabase }>(["bun", "sqlite"].join(":"))
  const db = new module.Database(filename, { create: true })
  for (const pragma of pragmas) db.run(pragma)
  return {
    all: (sql, params) => db.query(sql).all(...params),
    inTransaction: () => db.inTransaction,
    close: () => db.close()
  }
}

const openNode = async (filename: string): Promise<Database> => {
  const module = await load<{ readonly DatabaseSync: new(filename: string) => NodeDatabase }>(["node", "sqlite"].join(":"))
  const db = new module.DatabaseSync(filename)
  for (const pragma of pragmas) db.exec(pragma)
  let depth = 0
  return {
    all: (sql, params) => {
      const rows = db.prepare(sql).all(...params)
      // Older Node releases do not report a transaction, so it is tracked.
      if (/^\s*BEGIN\b/i.test(sql)) depth = 1
      else if (/^\s*(COMMIT|ROLLBACK)\s*;?\s*$/i.test(sql)) depth = 0
      return rows
    },
    inTransaction: () => db.isTransaction ?? depth > 0,
    close: () => db.close()
  }
}

const failed = (operation: string) => (cause: unknown): SqlError.SqlError =>
  new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause, message: String(cause), operation }) })

/** A `SqlClient` over the SQLite file `filename`, created if missing. */
export const layer = (filename: string): Layer.Layer<SqlClient.SqlClient, SqlError.SqlError> =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function*() {
      const db = yield* Effect.acquireRelease(
        Effect.tryPromise({ try: () => (isBun() ? openBun(filename) : openNode(filename)), catch: failed("connect") }),
        (opened) => Effect.sync(() => opened.close())
      )
      const all = (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.try({ try: () => db.all(sql, params), catch: failed("execute") })
      const values = (sql: string, params: ReadonlyArray<unknown>) =>
        Effect.map(all(sql, params), (rows) => rows.map((row) => Object.values(row)))
      const run = (sql: string, params: ReadonlyArray<unknown>, transform?: (rows: ReadonlyArray<Row>) => ReadonlyArray<Row>) =>
        transform === undefined ? all(sql, params) : Effect.map(all(sql, params), transform)
      const connection = {
        execute: run,
        executeRaw: all,
        executeStream: () => Stream.fail(failed("stream")(new Error("streaming is not supported"))),
        executeValues: values,
        executeValuesUnprepared: values,
        executeUnprepared: (sql: string, params: ReadonlyArray<unknown> | undefined, transform?: (rows: ReadonlyArray<Row>) => ReadonlyArray<Row>) =>
          run(sql, params ?? [], transform)
      }
      const acquirers = SqlClient.makeSqliteAcquirers({
        connection: Effect.succeed(connection as never),
        semaphore: yield* Semaphore.make(1),
        isTransaction: () => db.inTransaction()
      })
      return yield* SqlClient.make({
        ...acquirers,
        compiler: Statement.makeCompilerSqlite(),
        driver: isBun() ? "bun-sqlite" : "node-sqlite",
        spanAttributes: [],
        beginTransaction: "BEGIN IMMEDIATE",
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`
      })
    })
  ).pipe(Layer.provide(Reactivity.layer))
