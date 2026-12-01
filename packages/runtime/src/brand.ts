import "./version.js"
import * as Brand from "effect/Brand"
import * as Effect from "effect/Effect"
import type * as Option from "effect/Option"
import type * as Result from "effect/Result"
import type * as Schema from "effect/Schema"
import { customMatcher } from "./custom-matcher-symbol.js"
import type { MatchHint } from "./match.js"

type BrandRecord = { readonly "~effect/Brand": Readonly<Record<string, string>> }
type BrandKeysOf<B extends BrandRecord> = keyof B["~effect/Brand"] & string
type UnionToIntersection<U> =
  (U extends unknown ? (k: U) => void : never) extends ((k: infer I) => void) ? I : never
type BrandsOf<B extends BrandRecord> = UnionToIntersection<{ [K in BrandKeysOf<B>]: Brand.Brand<K> }[BrandKeysOf<B>]>
type UnbrandedOf<B> = B extends BrandRecord ? (B extends infer U & BrandsOf<B> ? U : B) : B

interface BrandCtor<B> {
  (unbranded: UnbrandedOf<B>): B
  option(unbranded: UnbrandedOf<B>): Option.Option<B>
  result(unbranded: UnbrandedOf<B>): Result.Result<B, Brand.BrandError>
  is(unbranded: UnbrandedOf<B>): unbranded is UnbrandedOf<B> & B
}

/**
 * A nominal brand constructor declared with `brand Name = Base` (VIP-83).
 * Calling it is pure, infallible, and zero-cost at runtime.
 */
export interface NominalBrand<B, Input = UnbrandedOf<B>> {
  (value: Input): B
  readonly brand: BrandCtor<B>
  readonly _vibeNominalBrand: true
}

/**
 * A refined or composed brand constructor declared with `brand Name = Base where (x) => …`
 * or `brand Name = A & B` (VIP-83). Calling it returns an Effect that fails with
 * `Brand.BrandError`, never throwing an untyped exception.
 */
export interface RefinedBrand<B, Input = UnbrandedOf<B>> {
  (value: Input): Effect.Effect<B, Brand.BrandError>
  is(value: unknown): value is B
  option(value: Input): Option.Option<B>
  result(value: Input): Result.Result<B, Brand.BrandError>
  unsafe(value: Input): B
  readonly brand: BrandCtor<B>
  [customMatcher](subject: unknown, hint: MatchHint): boolean
}

function attachMatcher<B, Input>(
  ctor: BrandCtor<B>,
): RefinedBrand<B, Input> {
  const fn = ((value: Input) => Effect.fromResult(ctor.result(value as unknown as UnbrandedOf<B>))) as unknown as RefinedBrand<B, Input>
  const props: Record<PropertyKey, unknown> = {
    is: (value: unknown): value is B => {
      try {
        return ctor.is(value as UnbrandedOf<B>)
      } catch {
        return false
      }
    },
    option: (value: Input) => ctor.option(value as unknown as UnbrandedOf<B>),
    result: (value: Input) => ctor.result(value as unknown as UnbrandedOf<B>),
    unsafe: (value: Input) => ctor(value as unknown as UnbrandedOf<B>),
    brand: ctor,
    [customMatcher](subject: unknown, hint: MatchHint): boolean {
      if (hint.matchType === "extractor") return false
      try {
        return ctor.is(subject as UnbrandedOf<B>)
      } catch {
        return false
      }
    },
  }
  return Object.assign(fn, props)
}

/** Runtime helper emitted for nominal `brand Name = Base` declarations (VIP-83). */
export function $brandNominal<B, Input = UnbrandedOf<B>>(): NominalBrand<B, Input> {
  const ctor = (Brand.nominal as unknown as () => BrandCtor<B>)()
  const fn = ((value: Input): B => value as unknown as B) as unknown as NominalBrand<B, Input>
  return Object.assign(fn, { brand: ctor, _vibeNominalBrand: true as const })
}

/** Runtime helper emitted for refined `brand Name = Base where pred` declarations (VIP-83). */
export function $brandRefined<B, Input = UnbrandedOf<B>>(
  predicate: (value: Input) => Schema.FilterOutput,
): RefinedBrand<B, Input> {
  const ctor = (Brand.make as unknown as (pred: (value: Input) => Schema.FilterOutput) => BrandCtor<B>)(predicate)
  return attachMatcher<B, Input>(ctor)
}

/** Runtime helper emitted for composed `brand Name = A & B` declarations (VIP-83). */
export function $brandAll<B, Input = UnbrandedOf<B>>(
  ...brands: ReadonlyArray<{ readonly brand: unknown }>
): RefinedBrand<B, Input> {
  const ctors = brands.map((entry) => entry.brand)
  const ctor = (Brand.all as unknown as (...args: ReadonlyArray<unknown>) => BrandCtor<B>)(...ctors)
  return attachMatcher<B, Input>(ctor)
}
