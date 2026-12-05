declare module "node:sqlite" {
  export class StatementSync {
    all(...params: ReadonlyArray<string | number | bigint | null>): Array<Record<string, unknown>>
    run(...params: ReadonlyArray<string | number | bigint | null>): unknown
  }
  export class DatabaseSync {
    constructor(location: string)
    readonly isTransaction: boolean
    close(): void
    exec(sql: string): void
    prepare(sql: string): StatementSync
  }
}
