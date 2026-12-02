// vibelang-lang-ontology/runtime (design 9.5): the static strategy at run time.
import type * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"
import type * as Durable from "vibelang-runtime/experimental/Durable"
import type { Task } from "vibelang-runtime/core"
import type { Language, Tier } from "vibelang-lang"

export interface RuleFailure { readonly action: string; readonly code: string; readonly rule: string; readonly message: string; readonly values: Readonly<Record<string, unknown>> }

/** Tagged error: `_tag: "ActionNotAllowed"`. At run time it is also the Schema that journals it (`Schema.TaggedError`). */
export class ActionNotAllowed extends Error {
  /** @throws {never} */
  constructor(args: { readonly failures: readonly RuleFailure[] })
  readonly _tag: "ActionNotAllowed"
  readonly failures: readonly RuleFailure[]
}

/** Two-valued evaluation of the action's rules over a run-time value (the lowered object). Pure. */
export function evaluateAction(language: Language, action: string, subject: unknown): readonly RuleFailure[]

/** Additive: every rule (invariant or action rule) whose `on` is `type`, decided over a run-time value. `holds` is true when the rule is satisfied or its `when` is false. Pure. */
export function evaluateRules(language: Language, type: string, subject: unknown): ReadonlyArray<{ readonly rule: string; readonly code: string; readonly holds: boolean }>

/**
 * Fails with ActionNotAllowed when any rule of the action is false for `subject`, or an invariant (a rule with only
 * `on`) of the action's type or of an object `subject` reaches through the definition's links is false. A rule left
 * undecided at compile time is decided here; the failures list the action rules first.
 */
export function guard(language: Language, action: string, subject: unknown): Effect.Effect<void, ActionNotAllowed>

/** `Durable.TaskOptions` without the members the definition supplies (tier, capabilities, effects). */
export type ActionOptions<Subject extends Schema.Top, Success extends Schema.Top, Error extends Schema.Top> =
  Omit<Durable.TaskOptions<{ readonly subject: Subject }, Success, Error>, "tier" | "capabilities" | "effects">

/** The error schema of an action's task: the written one, or ActionNotAllowed from the guard. */
export type ActionError<Error extends Schema.Top> = Schema.Codec<Error["Type"] | ActionNotAllowed, unknown>

/**
 * A guarded `Durable.task` in the shape of a declared `task` (VIP-55): a workflow runs it with `try Action(subject)`,
 * its plan lists its tier and capabilities, and `toLayer` gives its implementation, which runs after the guard.
 */
export type ActionTask<Subject extends Schema.Top, Success extends Schema.Top, Error extends Schema.Top> =
  Task<[subject: Subject["Type"]], Success["Type"], Error["Type"] | ActionNotAllowed, never, { readonly payload: { readonly subject: Subject }; readonly success: Success; readonly error: ActionError<Error> }>
  & { readonly action: string }

/**
 * Builds a `Durable.task` (vibelang-runtime/experimental) named `${language.name}/${action}` whose tier,
 * capability ceiling and effects come from the definition, and whose handler runs `guard` first.
 * The options follow `Durable.task(key, TaskOptions)` of vibelang-runtime 0.0.15 without tier, capabilities and
 * effects; `options.payload` is `{ subject: <Schema> }`.
 */
export function action<Subject extends Schema.Top, Success extends Schema.Top = Schema.Void, Error extends Schema.Top = Schema.Never>(
  language: Language, action: string, options: ActionOptions<Subject, Success, Error>
): ActionTask<Subject, Success, Error>
