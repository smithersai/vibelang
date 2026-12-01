/**
 * What every recording in `Experimental.Test` shares (VIP-71): the credential
 * rules a recording refuses, one serialized and atomic writer per file, and
 * JSON with tagged BigInt. `Test.record` (model calls) and the typed-service
 * recordings import these, so there is one credential list and one writer.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Semaphore from "effect/Semaphore"

/**
 * The token-shaped rules of a journal redactor: each matches a credential by
 * its own shape, not by a field name, so an ordinary schema field named
 * `token` or `maxTokens` never matches.
 */
export const credentialRules: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }> = [
  {
    id: "private-key-block",
    pattern: /-----BEGIN[^-]*PRIVATE KEY(?: BLOCK)?-----/
  },
  {
    id: "jwt",
    pattern:
      /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-])([A-Za-z0-9_-]*?)\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/
  },
  { id: "api-key", pattern: /(?<![A-Za-z0-9])(?:sk|pk)[-_][A-Za-z0-9][A-Za-z0-9_-]{7,}/ },
  { id: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9])/ },
  { id: "github-fine-grained-token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])/ },
  { id: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/ },
  { id: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35,}(?![0-9A-Za-z_-])/ }
]

/** The id of the first rule that matches any of `texts`, in rule order. */
export const credentialIn = (texts: ReadonlyArray<string>): string | undefined =>
  credentialRules.find((rule) => texts.some((text) => rule.pattern.test(text)))?.id

/**
 * One writer per file. `locked` runs its body holding the file's
 * `Semaphore(1)`; the body's `save` makes the parent directory, writes
 * `<path>.<Date.now()>.tmp` and renames it over `path`, so a crash leaves the
 * old file or the new one. A failed write is a defect. `write(text)` is
 * `locked` around a single save.
 */
export interface JournalWriter {
  readonly write: (text: string) => Effect.Effect<void>
  readonly locked: <A, E, R>(
    body: (save: (text: string) => Effect.Effect<void>) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>
}

export const journalWriter = (path: string): Effect.Effect<JournalWriter, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const lock = yield* Semaphore.make(1)
    const slash = path.lastIndexOf("/")
    const directory = slash > 0 ? path.slice(0, slash) : undefined
    const save = (text: string): Effect.Effect<void> =>
      Effect.gen(function*() {
        if (directory !== undefined) yield* fs.makeDirectory(directory, { recursive: true })
        const temporary = `${path}.${Date.now()}.tmp`
        yield* fs.writeFileString(temporary, text)
        yield* fs.rename(temporary, path)
      }).pipe(Effect.orDie)
    const locked: JournalWriter["locked"] = (body) => lock.withPermits(1)(body(save))
    return { write: (text) => locked((saveText) => saveText(text)), locked }
  })

/** Why a value has no JSON form, and where in it. */
export interface Unencodable {
  readonly path: string
  readonly reason: string
}

class Refused {
  constructor(readonly path: string, readonly reason: string) {}
}

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const member = (path: string, key: string) => identifier.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`

const loneSurrogate = (text: string): boolean => {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const kindOf = (value: object): string => {
  if (value instanceof Map) return "a Map"
  if (value instanceof Set) return "a Set"
  if (value instanceof Date) return "a Date"
  if (Redacted.isRedacted(value)) return "a Redacted value"
  const name = (Object.getPrototypeOf(value) as { readonly constructor?: { readonly name?: unknown } } | null)?.constructor?.name
  return typeof name === "string" && name !== "" ? `an instance of ${name}` : "an object with a prototype"
}

/**
 * JSON with BigInt. A `bigint` becomes `{ "$bigint": "<decimal>" }`, and an
 * object whose only key is `"$bigint"` is refused, so decoding is never
 * ambiguous. Plain objects and arrays are copied; `undefined` follows JSON
 * (omitted from objects, `null` in arrays, absent at the top). A function, a
 * symbol, a class instance (a `Map`, a `Set`, a `Date`, a `Redacted`), a
 * cycle, a non-finite number or a lone surrogate is refused with its path.
 */
export const encodeJsonValue = (value: unknown, path: string): Result.Result<unknown, Unencodable> => {
  const open = new Set<object>()
  const encode = (current: unknown, at: string, top: boolean): unknown => {
    switch (typeof current) {
      case "undefined":
        return top ? undefined : null
      case "boolean":
        return current
      case "string":
        if (loneSurrogate(current)) throw new Refused(at, "a string with a lone surrogate is not JSON")
        return current
      case "number":
        if (!Number.isFinite(current)) throw new Refused(at, `${current} is not a JSON number`)
        return current
      case "bigint":
        return { $bigint: current.toString() }
      case "function":
        throw new Refused(at, "a function is not data")
      case "symbol":
        throw new Refused(at, "a symbol is not data")
    }
    if (current === null) return null
    const object = current as object
    if (open.has(object)) throw new Refused(at, "a cycle has no JSON form")
    const prototype = Object.getPrototypeOf(object)
    if (Array.isArray(object)) {
      if (prototype !== Array.prototype) throw new Refused(at, `${kindOf(object)} is not a plain array`)
      open.add(object)
      const out = Array.from(object, (item, index) => encode(item, `${at}[${index}]`, false))
      open.delete(object)
      return out
    }
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Refused(at, `${kindOf(object)} has no JSON form; give the method a codec in its ServiceSchema`)
    }
    if (Object.getOwnPropertySymbols(object).length > 0) throw new Refused(at, "a symbol-keyed property has no JSON form")
    const keys = Object.keys(object)
    if (keys.length === 1 && keys[0] === "$bigint") {
      throw new Refused(at, "an object whose only key is \"$bigint\" is reserved for BigInt")
    }
    open.add(object)
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      const item = (object as Record<string, unknown>)[key]
      if (item !== undefined) out[key] = encode(item, member(at, key), false)
    }
    open.delete(object)
    return out
  }
  try {
    return Result.succeed(encode(value, path, true))
  } catch (error) {
    if (error instanceof Refused) return Result.fail({ path: error.path, reason: error.reason })
    throw error
  }
}

/** The inverse of {@link encodeJsonValue}: `{ "$bigint": "<decimal>" }` becomes a `bigint`. */
export const decodeJsonValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(decodeJsonValue)
  if (typeof value !== "object" || value === null) return value
  const keys = Object.keys(value)
  const tagged = (value as Record<string, unknown>).$bigint
  if (keys.length === 1 && typeof tagged === "string" && /^-?\d+$/.test(tagged)) return BigInt(tagged)
  const out: Record<string, unknown> = {}
  for (const key of keys) out[key] = decodeJsonValue((value as Record<string, unknown>)[key])
  return out
}
