import { Data, Effect } from "effect"

export class NotFound extends Data.TaggedError("NotFound")<{ readonly key: string }> {}
export class RateLimited extends Data.TaggedError("RateLimited")<{ readonly retryAfter: number }> {}
export class DbDown extends Data.TaggedError("DbDown")<{}> {}

export declare function fetchItem(id: string): Effect.Effect<string, NotFound | RateLimited | DbDown>

export function guarded(id: string) {
  return Effect.catch(fetchItem(id), (err): Effect.Effect<string, NotFound | DbDown> =>
    err._tag === "NotFound" && err.key === "missing"
      ? Effect.succeed("exact")
      : err._tag === "RateLimited"
      ? Effect.succeed("limited")
      : Effect.fail(err))
}

export function either(id: string) {
  return Effect.catchTags(fetchItem(id), {
    NotFound: () => Effect.succeed("either"),
    RateLimited: () => Effect.succeed("either"),
  })
}

export function rethrown(id: string) {
  return Effect.catchTags(fetchItem(id), {
    NotFound: () => Effect.fail(new DbDown()),
    RateLimited: () => Effect.succeed("limited"),
  })
}

export function effectful(id: string) {
  return Effect.catch(fetchItem(id), (): Effect.Effect<string> => Effect.succeed("rest"))
}

export function objectTag(id: string) {
  return Effect.catchTag(fetchItem(id), "DbDown", () => Effect.succeed(1))
}

export declare function main(): Effect.Effect<{
  guarded: Array<string>
  either: Array<string>
  rethrown: string
  effectful: Array<string>
  objectTag: string | number
  asi: string
  tryHead: string
  residual: string
}>
