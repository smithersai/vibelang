// The generic lazy runtime of design 9.7 (documented in lazy.d.mts).
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"

export class RequireFailed extends Schema.TaggedError()("RequireFailed", { where: Schema.String, rule: Schema.String, message: Schema.String }) {}

export const ActionContext = Context.Service("vibelang-lang-ontology/lazy/ActionContext")

const lift = (value) => Effect.isEffect(value) ? value : Effect.succeed(value)
// A body may throw RequireFailed synchronously (a lowered `require` outside an effect body); that is a failure, not a defect.
const run = (thunk) => Effect.suspend(() => {
  try {
    return lift(thunk())
  } catch (error) {
    if (error instanceof RequireFailed) return Effect.fail(error)
    throw error
  }
})

export const prop = (name, body) => ({ kind: "prop", name, body })
export const link = (name, to, many, body) => ({ kind: "link", name, to, many, body })

export function objectType(meta, members) {
  // Never throws (lowered code calls it at module top level). A member named like a reference member (LK0102 at compile
  // time) is left out, and a member declared twice dies when asked for; both are listed in `problems`.
  const problems = [], RESERVED = ["type", "keyField", "key", "toJSON", "backing"]
  const counted = new Map()
  for (const m of members) counted.set(m.name, (counted.get(m.name) ?? 0) + 1)
  for (const m of members) if (RESERVED.includes(m.name)) problems.push(`\`${m.name}\` is reserved by the object reference`)
  for (const [name, n] of counted) if (n > 1) problems.push(`\`${name}\` is declared ${n} times`)
  const make = (key) => {
    const memo = new Map()
    const ref = { type: meta.name, keyField: meta.key, key, toJSON: () => ({ $type: meta.name, $key: typeof key === "bigint" ? `${key}` : key }) }
    if (meta.backing !== undefined) ref.backing = meta.backing
    for (const m of members) {
      if (RESERVED.includes(m.name) || Object.hasOwn(ref, m.name)) continue
      const evaluate = m.kind === "prop" ? () => run(() => m.body(ref))
        : () => Effect.map(run(() => m.body(ref)), (keys) => {
          const target = m.to()
          const toRef = (k) => k !== null && typeof k === "object" && "key" in k ? k : target(k)
          return m.many ? Array.from(keys, toRef) : toRef(keys)
        })
      const cached = counted.get(m.name) > 1 ? Effect.die(new TypeError(`${meta.name}: member \`${m.name}\` is declared ${counted.get(m.name)} times.`))
        // Single flight: concurrent requests wait for the first; a failure is not kept, so a later request retries.
        : Effect.suspend(() => {
          if (memo.has(m.name)) return Deferred.await(memo.get(m.name))
          const done = Deferred.makeUnsafe()
          memo.set(m.name, done)
          return Effect.onExit(evaluate(), (exit) => (Exit.isFailure(exit) && memo.delete(m.name), Deferred.done(done, exit)))
        })
      Object.defineProperty(ref, m.name, { enumerable: false, value: cached })
    }
    return Object.freeze(ref)
  }
  return Object.assign(make, {
    typeName: meta.name,
    keyField: meta.key,
    meta,
    problems,
    propertyNames: [...new Set(members.filter((m) => m.kind === "prop").map((m) => m.name))],
    linkNames: [...new Set(members.filter((m) => m.kind === "link").map((m) => m.name))],
  })
}

export function actionType(meta, body) {
  const as = (lead) => (...args) => run(() => body(lead, ...args))
  const call = (...args) => Effect.flatMap(ActionContext, (context) => as(context.sender)(...args))
  return Object.assign(call, { actionName: meta.name, params: meta.params ?? [], as })
}
