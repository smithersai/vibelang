import "./version.js"
import "./custom-matcher-symbol.js"
// Runtime ABI used by generated VibeLang modules.
// Capture the intrinsics outside user scopes, where Object may be shadowed.
export const $freeze = Object.freeze
export const $defineProperty = Object.defineProperty
// The global object, for a global such as SyntaxError that a binding of the
// generated module shadows where generated code names it.
export const $global: typeof globalThis = globalThis
export * from "./calls.js"
export { $direct, $done, $eager, $fast, $isRun, $settle } from "./fastcalls.js"
export type { Fast } from "./fastcalls.js"
export * from "./regions.js"
export * from "./fork.js"
export { $Context, $control, $reference, $schemaService, $service, $worker, Control, wire } from "./services.js"
export type { ReferenceKey, SchemaServiceInfo, SchemaServiceKey, ServiceKey, WorkerHandleValue } from "./services.js"
export * from "./handlers.js"
export * from "./producers.js"
export { $iteratorFrame } from "./iterators.js"
export { $bindingIterators } from "./binding-iterator.js"
export * from "./boundaries.js"
export * from "./hatches.js"
export * from "./fibers.js"
export { $provideEntries, $provideService } from "./provide.js"
export { $handoff, $task, $workflow } from "./durable.js"
export type {
  $Handoff,
  DurableOptions,
  DurableSchemas,
  Handoff,
  Task,
  Workflow,
  WorkflowPlan,
  WorkflowPlanTask
} from "./durable.js"
// What a `foreign` block and a `@repr("C") schema` lower to (VIP-81).
export { $foreign, $reprC } from "./ffi/foreign.js"
export type { $ReprC } from "./ffi/foreign.js"
export type { FfiCallError as $FfiCallError, FfiCapability as $FfiCapability } from "./ffi/types.js"
// The decode step of a `schema database` query on SQLite and MySQL (VIP-80).
export { $sqlBooleans, $sqlNumbers } from "./sql.js"
export * from "./primitives.js"
export * from "./brand.js"
export * from "./match.js"
export * from "./main.js"
export * as Effect from "effect/Effect"
export * as Exit from "effect/Exit"
export * as Layer from "effect/Layer"
export { Schema } from "./prelude-core.js"
export * as Scope from "effect/Scope"
export { pipe } from "effect/Function"
import type * as EffectModule from "effect/Effect"
import type * as ScopeModule from "effect/Scope"
export type Effect<A, E = never, R = never> = EffectModule.Effect<A, E, R>
export type Scope = ScopeModule.Scope
export {
  $errorSubclass,
  $isError,
  $schemaErrorFamily,
  $schemaErrorMatcher,
  $schemaErrorMember,
  TaggedError,
  type $ErrorArgs
} from "./prelude-core.js"

// Effect's acquisitions, as `using` adopts their releases (D401).
export { acquireDisposable, acquireRelease } from "./resources.js"

// TypeScript adapters for asynchronous sources (D43).
export { suspend, handoff, HandoffProtocolViolation, type Resumer } from "./kernel/kernel.js"


// Migration-only symbols have no runtime exports.
export type { $awaitAll, $awaitAllSettled, $awaitRace, $awaitAny, AwaitElement } from "./legacy-await-types.js"

export { $matchCache } from "./match-cache.js"
