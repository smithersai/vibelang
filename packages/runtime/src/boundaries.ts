import "./version.js"
import * as Effect from "effect/Effect"
import { $expected } from "./regions.js"

/** A class whose instances a trusted call throws as expected failures. */
export type FailureClass<E> = abstract new (...args: ReadonlyArray<never>) => E

/**
 * D5, D23: a call whose contract lists expected failures, such as a function
 * tagged `@vibelang trusted` with `@throws {PortError}`, or `JSON.parse`,
 * whose shipped contract lists `SyntaxError`. The compiler passes the listed
 * classes. An exception that is an instance of one of them fails the Effect;
 * any other exception is a defect.
 */
export const $trusted = <A, E>(thunk: () => A, classes: ReadonlyArray<FailureClass<E>>): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(thunk())
    } catch (e) {
      return classes.some((c) => e instanceof c) ? Effect.fail(e as E) : Effect.die(e)
    }
  })

/**
 * D54: the same call inside a `try` with a `catch` in a function that
 * compiles to plain JavaScript. A listed exception is thrown as an expected
 * failure, which the function's `catch` receives; any other propagates as a
 * defect, which it does not.
 */
export const $trustedPlain = <A>(thunk: () => A, classes: ReadonlyArray<FailureClass<unknown>>): A => {
  try {
    return thunk()
  } catch (e) {
    throw classes.some((c) => e instanceof c) ? $expected(e) : e
  }
}

/**
 * D249, D514: the key under which a `trusted` value carries the classes its
 * calls throw as expected failures.
 */
export const $errors: unique symbol = Symbol.for("vibelang/errors")

/**
 * D514: the type of `trusted(impl, [Errors])`: impl's own type, which a
 * TypeScript caller calls as it calls impl, with the listed classes.
 */
export type Trusted<F, Errors extends ReadonlyArray<FailureClass<unknown>>> = F & { readonly [$errors]: Errors }

// What trusted accepts: a synchronous function. The first signature keeps a
// generic impl generic for the caller: its F has no function constraint,
// which TypeScript would use as a contextual signature and instantiate a
// generic impl against (T as never). The second types a function literal
// whose parameters carry no annotation, which needs that contextual signature.
// Both test the whole F at once ([F], which does not distribute over a
// union) and then the union of every alternative's result: one alternative
// that returns a Promise, or is no function, rejects the union. So does one
// call signature of an overloaded function, wherever it is declared.
type TrustedCallable = (...args: ReadonlyArray<never>) => unknown
// TrustedResult reads the result of every call signature. `F extends (...) =>
// infer R` reads an overloaded F's last signature alone, so an overload that
// returns a Promise ahead of a synchronous one would pass. A pattern of
// several signatures that share one `infer R` collects each result; a shorter
// F fills the pattern's leading signatures from its first one. TypeScript
// drops the signatures of an F longer than the pattern, so the first two
// pattern signatures infer their own parameters and results: they agree when
// F has at most ten signatures (both read its first) and differ when it has
// more, and such an F counts as asynchronous, because some of its signatures
// were never read. Wrap it in a function with one signature. The inferred
// parameters need their array constraint: without it TypeScript fails to
// match a readonly rest parameter, as Parameters<F> does.
type TrustedUnread = PromiseLike<never>
type TrustedRest = ReadonlyArray<never>
type TrustedResult<F> = F extends {
  (...args: infer A0 extends ReadonlyArray<unknown>): infer R0
  (...args: infer A1 extends ReadonlyArray<unknown>): infer R1
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
  (...args: TrustedRest): infer R
} ? ([A0, R0] extends [A1, R1] ? ([A1, R1] extends [A0, R0] ? R0 | R : TrustedUnread) : TrustedUnread) : TrustedUnread
type TrustedSync<R> = Extract<R, PromiseLike<unknown> | Effect.Effect<unknown, unknown, unknown>> extends never ? unknown : never
/**
 * D514: the type of `trusted` itself, exported so that the entry modules'
 * declarations can name it. See the comment above for its two signatures.
 */
export interface TrustedFunction {
  <F extends object, const Classes extends ReadonlyArray<FailureClass<unknown>>>(
    impl: F & ([F] extends [TrustedCallable] ? TrustedSync<TrustedResult<F>> : never),
    classes: Classes
  ): Trusted<F, Classes>
  <F extends TrustedCallable, const Classes extends ReadonlyArray<FailureClass<unknown>>>(
    impl: F & ([F] extends [TrustedCallable] ? TrustedSync<TrustedResult<F>> : never),
    classes: Classes
  ): Trusted<F, Classes>
}

/**
 * D249, D514: keep a synchronous foreign function's failure contract in its
 * value. The value is one plain function that calls impl with its arguments
 * and returns what impl returns, so a TypeScript caller receives a function
 * of impl's type that throws what impl throws. A VibeLang call of it is a
 * trusted call: an instance of a listed class is an expected failure where
 * the call stands, and any other exception is a defect.
 */
export const trusted = ((impl: TrustedCallable, classes: ReadonlyArray<FailureClass<unknown>>): unknown => {
  const call = function (this: unknown, ...args: Array<unknown>) {
    return Reflect.apply(impl, undefined, args)
  }
  return Object.defineProperty(call, $errors, { value: classes })
}) as unknown as TrustedFunction
