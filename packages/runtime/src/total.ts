/**
 * Total forms of the built-ins that VibeLang 0.0.14 and later track as
 * throwing, for plain code that cannot run an Effect, and `check` for test
 * assertions in effect code. Each total form returns a fallback where the
 * built-in would throw, so a plain function may call it. Make the caller an
 * `effect function` instead when the failure matters.
 */
import "./version.js"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

/** The replacer `JSON.stringify` accepts. */
export type JsonReplacer = ((this: unknown, key: string, value: unknown) => unknown) | ReadonlyArray<number | string> | null

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const wellFormed = (text: string): string => text.replace(loneSurrogate, "�")

/**
 * `JSON.stringify(value, replacer, space)`, or `"null"` when it would throw:
 * a cycle, a `BigInt`, or a `toJSON` or replacer that throws. A value that
 * `JSON.stringify` writes as `undefined`, such as a function, is also `"null"`.
 * @throws {never}
 */
export function jsonText(value: unknown, replacer?: JsonReplacer, space?: string | number): string {
  try {
    const text = typeof replacer === "function"
      ? JSON.stringify(value, replacer as (this: unknown, key: string, value: unknown) => unknown, space)
      : JSON.stringify(value, replacer == null ? null : [...replacer], space)
    return text ?? "null"
  } catch {
    return "null"
  }
}

/**
 * `encodeURIComponent(value)`, with each lone surrogate written as U+FFFD
 * instead of throwing a `URIError`.
 * @throws {never}
 */
export function uriComponent(value: string | number | boolean): string {
  return encodeURIComponent(typeof value === "string" ? wellFormed(value) : value)
}

/**
 * `encodeURI(value)`, with each lone surrogate written as U+FFFD instead of
 * throwing a `URIError`.
 * @throws {never}
 */
export function uriText(value: string): string {
  return encodeURI(wellFormed(value))
}

/**
 * `value.toFixed(digits)`, or `String(value)` when `digits` is outside 0 to
 * 100 and `toFixed` would throw a `RangeError`.
 * @throws {never}
 */
export function fixed(value: number, digits?: number): string {
  try {
    return value.toFixed(digits)
  } catch {
    return String(value)
  }
}

/**
 * `text.repeat(count)`, or `""` when `count` is negative or infinite, or the
 * result too long, and `repeat` would throw a `RangeError`.
 * @throws {never}
 */
export function repeated(text: string, count: number): string {
  try {
    return text.repeat(count)
  } catch {
    return ""
  }
}

/**
 * `Redacted.value(secret)`, or `""` once the secret has been wiped with
 * `Redacted.wipeUnsafe` and `Redacted.value` would throw.
 * @throws {never}
 */
export function revealed<A extends string>(secret: Redacted.Redacted<A>): A | "" {
  try {
    return Redacted.value(secret)
  } catch {
    return ""
  }
}

/**
 * A function that may throw, such as an assertion from `@effect/vitest` or
 * `node:assert`.
 */
export interface Assertion<Args extends ReadonlyArray<unknown>, A> {
  /** @throws {unknown} */
  (...args: Args): A
}

/**
 * Runs `assertion(...args)` as an Effect that fails with `UnknownError` when
 * the assertion throws. The arguments are evaluated before the call, in the
 * caller's effect code, so they may themselves run effects:
 *
 *     try check(assert.equal, try load(), 1)
 *     try check((actual) => expect(actual).toBe(1), try load())
 *
 * Pass an assertion unbound only when it does not use `this`; `assert.*`
 * from `@effect/vitest` and `node:assert` do not.
 * @throws {never}
 */
export function check<Args extends ReadonlyArray<unknown>, A>(
  assertion: Assertion<Args, A>,
  ...args: Args
): Effect.Effect<A, Cause.UnknownError> {
  return Effect.try(() => assertion(...args))
}

/**
 * `Effect.runSync(effect)` for an effect that cannot fail and needs no
 * services, such as a module-level value. An effect that can fail does not
 * typecheck: wrap it in `Effect.orDie` first, which is what `runSync` did to
 * its failure. An asynchronous effect is still a defect, as with `runSync`.
 * @throws {never}
 */
export function ranSync<A>(effect: Effect.Effect<A>): A {
  return Effect.runSync(effect)
}
