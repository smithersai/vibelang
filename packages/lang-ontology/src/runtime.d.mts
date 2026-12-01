// vibelang-lang-ontology/runtime (design 9.5), implemented by package ontology-runtime.
import type { Effect } from "effect"
import type { Language } from "vibelang-lang"

export interface RuleFailure { readonly action: string; readonly code: string; readonly rule: string; readonly message: string; readonly values: Readonly<Record<string, unknown>> }

/** Tagged error: `_tag: "ActionNotAllowed"`. */
export class ActionNotAllowed extends Error {
  readonly _tag: "ActionNotAllowed"
  readonly failures: readonly RuleFailure[]
}

/** Two-valued evaluation of the action's rules over a run-time value (the lowered object). Pure. */
export function evaluateAction(language: Language, action: string, subject: unknown): readonly RuleFailure[]

/** Fails with ActionNotAllowed when any rule is false for `subject`. */
export function guard(language: Language, action: string, subject: unknown): Effect.Effect<void, ActionNotAllowed>

/**
 * Builds a `Durable.task` (vibelang-runtime/experimental) named `${language.name}/${action}` whose tier,
 * capability ceiling and effects come from the definition, and whose handler runs `guard` first.
 * The exact generic signature follows `Durable.task(key, TaskOptions)` of vibelang-runtime 0.0.15;
 * `options.payload` must have a `subject` field.
 */
export function action<Options extends { readonly payload: { readonly subject: unknown } }>(
  language: Language, action: string, options: Options
): unknown
