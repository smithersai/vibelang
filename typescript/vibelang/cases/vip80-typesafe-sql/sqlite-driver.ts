import { DatabaseSync } from "node:sqlite"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"

function snakeToCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    const camel = snakeToCamel(k)
    out[camel] = camel === "archived" ? Boolean(v) : v
  }
  return out
}

export function makeInMemorySqliteLayer(): Layer.Layer<SqlClient.SqlClient> {
  const db = new DatabaseSync(":memory:")
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      archived INTEGER NOT NULL,
      score INTEGER NOT NULL
    );
    INSERT INTO users (id, name) VALUES ('u_1', 'Ada');
  `)
  const client = ((strings: TemplateStringsArray, ...params: ReadonlyArray<unknown>) =>
    Effect.sync(() => {
      const sql = strings.join("?")
      const bound = params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p))
      const stmt = db.prepare(sql)
      if (/^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
        return stmt.all(...bound).map(normalizeRow)
      }
      stmt.run(...bound)
      return []
    })) as unknown as SqlClient.SqlClient
  return Layer.succeed(SqlClient.SqlClient, client)
}
