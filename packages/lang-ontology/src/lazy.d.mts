// vibelang-lang-ontology/lazy: the generic lazy constructors of design 9.7, written against effect 4.1.1.
import type * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

/** What a failed `require ... else "message"` raises (a Schema.TaggedError at run time). */
export class RequireFailed extends Error {
  /** @throws {never} */
  constructor(args: { readonly where: string; readonly rule: string; readonly message: string })
  readonly _tag: "RequireFailed"
  readonly where: string
  readonly rule: string
}

/** Who performs an action called without `as(lead)`: its `sender` is passed as the lead argument. */
export interface ActionContext { readonly _: unique symbol }
export declare const ActionContext: Context.Service<ActionContext, { readonly sender: unknown }>

/** What a property, link or action body runs as. `R` is what it needs from the context. */
export type Fx<T, R = never> = Effect.Effect<T, RequireFailed, R>
/** What a `prop` body may be: the value, or an Effect of it. */
export type PropBody<T, R = never> = T | Fx<T, R>
type LinkKey = string | number | bigint | { readonly key: unknown }
/** What a `link` body may be: a key (or a reference), several, or an Effect of either. */
export type LinkBody<R = never> = LinkKey | Iterable<LinkKey> | Fx<LinkKey | Iterable<LinkKey>, R>

/** A reference to one object: every property is an Effect evaluated on demand and cached per reference (single flight; a failure is not cached). */
export type ObjectRef<Name extends string, K extends string, P, B = undefined, R = never> = {
  readonly type: Name
  readonly keyField: K
  readonly key: string | number | bigint
  readonly backing: B
  /** @throws {never} */
  readonly toJSON: () => { readonly $type: Name; readonly $key: string | number }
} & { readonly [N in keyof P]: Fx<P[N], R> }

export interface PropEntry<Self> { readonly kind: "prop"; readonly name: string; readonly body: (self: Self) => unknown }
export interface LinkEntry<Self> { readonly kind: "link"; readonly name: string; readonly to: () => unknown; readonly many: boolean; readonly body: (self: Self) => unknown }
/** @throws {never} */
export function prop<Self>(name: string, body: (self: Self) => unknown): PropEntry<Self>
/** @throws {never} */
export function link<Self>(name: string, to: () => unknown, many: boolean, body: (self: Self) => unknown): LinkEntry<Self>

/** A handle constructor: `Type(key)` is a reference; nothing is read until a property or link is asked for. */
export interface ObjectType<Ref, K extends string = string> {
  /** @throws {never} */
  (key: string | number | bigint): Ref
  readonly typeName: string
  readonly keyField: K
  readonly meta: { readonly name: string; readonly key: K; readonly backing?: unknown; readonly title?: string }
  readonly propertyNames: ReadonlyArray<string>
  /** Members left out or broken: reserved names, duplicates (LK0102 at compile time). */
  readonly problems: ReadonlyArray<string>
  readonly linkNames: ReadonlyArray<string>
}

/**
 * What an `object` form lowers to. Never throws: a member named like a reference member (type, keyField, key, toJSON,
 * backing) is left out and a member declared twice dies when asked for; both are listed in `problems`.
 * @throws {never}
 */
export function objectType<Ref, K extends string>(meta: { readonly name: string; readonly key: K; readonly backing?: unknown; readonly title?: string }, members: ReadonlyArray<PropEntry<Ref> | LinkEntry<Ref>>): ObjectType<Ref, K>

/** An action type: called plainly it takes its lead argument from ActionContext; `as(lead)` fixes it. */
export interface ActionType<Lead, A extends ReadonlyArray<unknown>, T, E, R> {
  /** @throws {never} */
  (...args: A): Effect.Effect<T, E, R | ActionContext>
  readonly actionName: string
  readonly params: ReadonlyArray<string>
  /** @throws {never} */
  as(lead: Lead): (...args: A) => Effect.Effect<T, E, R>
}
/** What an `action` form lowers to: its `require` rules fail with RequireFailed before the rest of its body runs. */
/** @throws {never} */
export function actionType<Lead, A extends ReadonlyArray<unknown>, T, E, R>(meta: { readonly name: string; readonly params?: ReadonlyArray<string> }, body: (lead: Lead, ...args: A) => Effect.Effect<T, E, R>): ActionType<Lead, A, T, E, R>
