import "./version.js"
import * as Brand from "effect/Brand"
import * as Effect from "effect/Effect"
import type * as Option from "effect/Option"
import type * as Result from "effect/Result"
import type * as Schema from "effect/Schema"
import { customMatcher } from "./custom-matcher-symbol.js"
import type { MatchHint } from "./match.js"

/**
 * A nominal brand constructor declared with `brand Name = Base` (VIP-83).
 * Calling it is pure, infallible, and zero-cost at runtime.
 */
export interface NominalBrand<B extends Brand.Brand<any>, Input = Brand.Brand.Unbranded<B>> {
  (value: Input): B
  readonly brand: Brand.Constructor<B>
  readonly _vibeNominalBrand: true
}

/**
 * A refined or composed brand constructor declared with `brand Name = Base where (x) => …`
 * or `brand Name = A & B` (VIP-83). Calling it returns an Effect that fails with
 * `Brand.BrandError`, never throwing an untyped exception.
 */
export interface RefinedBrand<B extends Brand.Brand<any>, Input = Brand.Brand.Unbranded<B>> {
  (value: Input): Effect.Effect<B, Brand.BrandError>
  is(value: unknown): value is B
  option(value: Input): Option.Option<B>
  result(value: Input): Result.Result<B, Brand.BrandError>
  unsafe(value: Input): B
  readonly brand: Brand.Constructor<B>
  [customMatcher](subject: unknown, hint: MatchHint): boolean
}

function attachMatcher<B extends Brand.Brand<any>, Input>(
  ctor: Brand.Constructor<B>,
): RefinedBrand<B, Input> {
  const fn = ((value: Input) => Effect.fromResult(ctor.result(value as Brand.Brand.Unbranded<B>))) as unknown as RefinedBrand<B, Input>
  const props: Record<PropertyKey, unknown> = {
    is: (value: unknown): value is B => {
      try {
        return ctor.is(value as Brand.Brand.Unbranded<B>)
      } catch {
        return false
      }
    },
    option: (value: Input) => ctor.option(value as Brand.Brand.Unbranded<B>),
    result: (value: Input) => ctor.result(value as Brand.Brand.Unbranded<B>),
    unsafe: (value: Input) => ctor(value as Brand.Brand.Unbranded<B>),
    brand: ctor,
    [customMatcher](subject: unknown, hint: MatchHint): boolean {
      if (hint.matchType === "extractor") return false
      try {
        return ctor.is(subject as Brand.Brand.Unbranded<B>)
      } catch {
        return false
      }
    },
  }
  return Object.assign(fn, props)
}

/** Runtime helper emitted for nominal `brand Name = Base` declarations (VIP-83). */
export function $brandNominal<B extends Brand.Brand<any>, Input = Brand.Brand.Unbranded<B>>(): NominalBrand<B, Input> {
  const ctor = Brand.nominal<B>()
  const fn = ((value: Input): B => value as unknown as B) as unknown as NominalBrand<B, Input>
  return Object.assign(fn, { brand: ctor, _vibeNominalBrand: true as const })
}

/** Runtime helper emitted for refined `brand Name = Base where pred` declarations (VIP-83). */
export function $brandRefined<B extends Brand.Brand<any>, Input = Brand.Brand.Unbranded<B>>(
  predicate: (value: Input) => Schema.FilterOutput,
): RefinedBrand<B, Input> {
  const ctor = Brand.make<B>(predicate as unknown as (value: Brand.Brand.Unbranded<B>) => Schema.FilterOutput)
  return attachMatcher<B, Input>(ctor)
}

/** Runtime helper emitted for composed `brand Name = A & B` declarations (VIP-83). */
export function $brandAll<B extends Brand.Brand<any>, Input = Brand.Brand.Unbranded<B>>(
  ...brands: ReadonlyArray<{ readonly brand: Brand.Constructor<any> }>
): RefinedBrand<B, Input> {
  const ctors = brands.map((entry) => entry.brand)
  const ctor = (Brand.all as unknown as (...args: ReadonlyArray<Brand.Constructor<any>>) => Brand.Constructor<B>)(...ctors)
  return attachMatcher<B, Input>(ctor)
}
