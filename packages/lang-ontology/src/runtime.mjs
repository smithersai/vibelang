// Run time, static strategy (design 9.5): the compile-time interpreter over run-time values, with no Unknown.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { ABSENT, evaluatePredicate, nameFieldOf, operandPath, plainPath, say } from "./ontology.mjs"

const RESOLVE = Symbol.for("vibelang-lang-ontology.resolve")
// The durable route needs vibelang-runtime; guard and evaluateAction work without it.
const core = await import("vibelang-runtime/core").catch(() => undefined)

const RuleFailureSchema = Schema.Struct({ action: Schema.String, code: Schema.String, rule: Schema.String, message: Schema.String, values: Schema.Record(Schema.String, Schema.Unknown) })

export class ActionNotAllowed extends Schema.TaggedError()("ActionNotAllowed", { failures: Schema.Array(RuleFailureSchema) }) {
  get message() {
    return this.failures.map((f) => `${f.rule}: ${f.message}`).join("\n")
  }
}

/** A run-time value as the interpreter sees it: a record with a name compares by that name, as a reference does at compile time. */
function node(value, nameField) {
  if (value === undefined) return ABSENT
  if (Array.isArray(value)) return value.map((x) => node(x, nameField))
  if (value === null || typeof value !== "object") return value
  return { name: nameField ? value[nameField] : undefined, [RESOLVE]: (step) => (Object.hasOwn(value, step) ? node(value[step], nameField) : ABSENT) }
}
const plain = (v) => v === ABSENT ? undefined : Array.isArray(v) ? v.map(plain) : v !== null && typeof v === "object" && RESOLVE in v ? (v.name ?? "<record>") : v

function resolver(language, subject) {
  const root = node(subject, nameFieldOf(language))
  return (path) => plainPath(root, path)
}

/** Two-valued verdict of one rule: true when it holds (a `when` that is false makes it hold), with the values it read. */
function decide(rule, resolve) {
  const values = {}
  const visit = (leaf, value) => {
    const o = operandPath(leaf)
    values[leaf.path] = plain(value)
    if (o !== undefined) values[o] = plain(resolve(o))
  }
  if (rule.when && evaluatePredicate(rule.when, resolve) !== true) return { holds: true, values }
  return { holds: evaluatePredicate(rule.require, resolve, visit) === true, values }
}

const findAction = (language, name) => {
  const a = language.actions.find((x) => x.name === name)
  if (!a) throw new TypeError(say("noAction", { language: language.name, name, actions: language.actions.map((x) => x.name).join(", ") || "none" }))
  return a
}

export function evaluateAction(language, action, subject) {
  const a = findAction(language, action), resolve = resolver(language, subject)
  return a.rules.flatMap((rule) => {
    const r = decide(rule, resolve)
    return r.holds ? [] : [{ action: a.name, code: rule.code, rule: rule.id, message: rule.message, values: r.values }]
  })
}

export function evaluateRules(language, type, subject) {
  const resolve = resolver(language, subject)
  return language.rules.filter((r) => r.on === type).map((rule) => ({ rule: rule.id, code: rule.code, holds: decide(rule, resolve).holds }))
}

export function guard(language, action, subject) {
  return Effect.suspend(() => {
    const failures = evaluateAction(language, action, subject)
    return failures.length ? Effect.fail(new ActionNotAllowed({ failures })) : Effect.void
  })
}

// As a declared `task` ($task over Durable.task), so a workflow runs it with `try Action(subject)` and plans it.
export function action(language, name, options) {
  const a = findAction(language, name)
  if (!core) throw new Error(say("noRuntime"))
  const { payload, success, error, ...rest } = options ?? {}
  const at = Object.keys(payload ?? {}).indexOf("subject")
  if (at < 0) throw new TypeError(say("noSubject"))
  const keys = ["tier", "capabilities", "effects"]
  for (const k of keys) if (k in rest) throw new TypeError(say("fromDefinition", { key: k, action: a.name }))
  const declared = Object.fromEntries(keys.filter((k) => a[k]).map((k) => [k, a[k]]))
  const schemas = { payload, ...(success ? { success } : {}), error: error === undefined ? ActionNotAllowed : Schema.Union([error, ActionNotAllowed]) }
  const task = core.$task()(`${language.name}/${a.name}`, { ...rest, ...declared }, schemas)
  const toLayer = task.toLayer
  return Object.assign(task, {
    action: a.name,
    toLayer: (implementation) => toLayer((...args) => Effect.andThen(guard(language, a.name, args[at]), Effect.suspend(() => implementation(...args)))),
  })
}
