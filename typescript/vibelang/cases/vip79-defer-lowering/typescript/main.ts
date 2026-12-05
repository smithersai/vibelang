import { Data, Effect } from "effect"

const note = (log: Array<string>, label: string) =>
  Effect.sync(() => {
    log.push(label)
  })

export class Boom extends Data.TaggedError("Boom")<{}> {}

export function syncForm(log: Array<string>) {
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.sync(() => { log.push("sync") }))
    log.push("body")
  })
}

export function expressionForm(log: Array<string>) {
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* note(log, "ran")
      })
    )
    log.push("body")
  })
}

export function blockForm(log: Array<string>) {
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* note(log, "b2")
        log.push("b1")
      })
    )
    log.push("body")
  })
}

export function exitForm(log: Array<string>, fail: boolean): Effect.Effect<number, Boom, import("effect/Scope").Scope> {
  return Effect.gen(function* () {
    yield* Effect.addFinalizer((exit) =>
      Effect.gen(function* () {
        log.push(exit._tag)
      })
    )
    log.push("body")
    if (fail) return yield* new Boom()
    return 1
  })
}

export declare function main(): Effect.Effect<{
  sync: Array<string>
  expression: Array<string>
  block: Array<string>
  exit: Array<string>
  failed: Array<string>
  order: Array<string>
}, Boom>
