// Calls a tool of a toolkit with handlers, as a model's tool call does, and
// narrows what comes back from `unknown`.
import { Effect, Stream } from "effect"

/** A toolkit with handlers, by the one member a call needs. */
export interface Callable<R = never> {
  readonly handle: (name: never, params: never) => Effect.Effect<Stream.Stream<unknown, unknown, R>, unknown, R>
}

/** The last result a handler's stream gave. */
export interface Outcome {
  readonly isFailure: boolean
  readonly result: unknown
}

/** `value` as an object with string keys, or a thrown error that says what it was. */
export const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null) throw new Error(`expected an object, got ${JSON.stringify(value)}`)
  return value as Record<string, unknown>
}

/** `value` as an array, or a thrown error that says what it was. */
export const list = (value: unknown): ReadonlyArray<unknown> => {
  if (!Array.isArray(value)) throw new Error(`expected an array, got ${JSON.stringify(value)}`)
  return value
}

/** Calls tool `name` with `params` and gives the last result of its stream. */
export const callTool = <R = never>(kit: Callable<R>, name: string, params: unknown): Effect.Effect<Outcome, unknown, R> =>
  Effect.flatMap(kit.handle(name as never, params as never), (stream) => Stream.runCollect(stream)).pipe(
    Effect.map((results) => {
      const last = record(Array.from(results).at(-1))
      return { isFailure: last["isFailure"] === true, result: last["result"] }
    })
  )
