/**
 * A durable run's logs, kept in its journal (VIP-72).
 *
 * Logging is Effect's: `logInfo`, `annotateLogs` and every `Logger` keep
 * their meaning. {@link journal} adds one logger beside the program's own,
 * which copies each record a durable run logs into that run's journal, so a
 * published run record holds its logs next to its steps:
 *
 * ```ts
 * provide Experimental.Logger.journal {
 *   try Triage.execute({ id })
 * }
 * ```
 *
 * Rules:
 *
 * 1. **Telemetry describes a run; it is never the run's record.** A journal
 *    that refuses a record loses that record and fails nothing. The engine
 *    never reads a log entry when it resumes a run.
 * 2. **Records are scrubbed by the journal's rules.** Every string passes
 *    the same redaction as `Experimental.Otlp`, and an annotation whose key
 *    names a credential becomes `[REDACTED]`.
 * 3. **Only a run's records.** A record logged outside a durable run is left
 *    to the program's other loggers.
 * 4. **A resumed body logs again.** Its records are journaled again, after
 *    the resume, where they were logged.
 *
 * Ported from the reference engine's observability package (`JournalLogger`).
 *
 * @since 0.0.15
 */
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as EffectLogger from "effect/Logger"
import * as References from "effect/References"
import * as Scope from "effect/Scope"
import { WorkflowEngine } from "effect/workflow"
import * as Durable from "./Durable.js"
import * as redaction from "./internal/otlpRedaction.js"

/**
 * The journal event type of a mirrored log record.
 *
 * @category constants
 * @since 0.0.15
 */
export const eventType = "LogRecorded"

/**
 * A mirrored log record: the payload of a {@link eventType} journal entry.
 *
 * @category models
 * @since 0.0.15
 */
export interface Record {
  /** Effect's log level: `Info`, `Warn`, `Error`, … */
  readonly level: string
  /** The logged values, scrubbed. A value with no JSON form is its string, or its tag when it has none. */
  readonly message: ReadonlyArray<unknown>
  /** The fiber's log annotations, scrubbed. */
  readonly annotations: { readonly [key: string]: unknown }
  /** The failure logged with the record, rendered and scrubbed. */
  readonly cause?: string | undefined
  /** When it was logged, in milliseconds since the epoch. */
  readonly at: number
}

// A value's string form, which never throws: an object with no usable
// `toString` (a null prototype, say) is its tag, and failing that a placeholder.
const stringForm = (value: unknown): string => {
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return "[unprintable]"
    }
  }
}

const jsonForm = (value: unknown): unknown => {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return stringForm(value)
  if (typeof value === "bigint") return value.toString()
  try {
    const text = JSON.stringify(value)
    return text === undefined ? stringForm(value) : JSON.parse(text)
  } catch {
    return stringForm(value)
  }
}

const scrubbed = (value: unknown): unknown => redaction.redactPayload(jsonForm(value), { content: false })

const annotationsOf = (annotations: { readonly [key: string]: unknown }) => {
  const out: { [key: string]: unknown } = {}
  for (const [key, value] of Object.entries(annotations)) {
    out[key] = redaction.isSensitiveKey(key) ? redaction.placeholder : scrubbed(value)
  }
  return out
}

/**
 * The record a log call makes, as it is journaled.
 *
 * @category models
 * @since 0.0.15
 */
export const record = (options: EffectLogger.Options<unknown>): Record => {
  const message = Array.isArray(options.message) ? options.message : [options.message]
  const out: Record = {
    level: options.logLevel,
    message: message.map(scrubbed),
    annotations: annotationsOf(options.fiber.getRef(References.CurrentLogAnnotations)),
    at: options.date.getTime()
  }
  return options.cause.reasons.length === 0
    ? out
    : { ...out, cause: redaction.redactText(Cause.pretty(options.cause)) }
}

// Each run's journal writes, one after another in the order they were
// made: the log records, and the engine's own writes behind them. A write
// holds a place in its run's line until it ends.
const appendQueue = (store: Durable.Store) => {
  const append = store.append.bind(store)
  const tails = new Map<string, Promise<void>>()
  // Takes the next place in `run`'s line. `ready` resolves when every
  // earlier write has ended; `done` gives the place up.
  const reserve = (run: string) => {
    const ready = tails.get(run) ?? Promise.resolve()
    let done!: () => void
    const mine = new Promise<void>((resolve) => {
      done = resolve
    })
    const tail = ready.then(() => mine)
    tails.set(run, tail)
    void tail.then(() => {
      if (tails.get(run) === tail) tails.delete(run)
    })
    return { ready, done }
  }
  // A log record has no fiber to wait in, so it is written from a fiber of
  // its own. Telemetry never fails the run: a refused record is dropped.
  const enqueue = (run: string, entry: Record) => {
    const place = reserve(run)
    const write = Effect.ignoreCause(append(run, [{ eventType, payload: entry }], entry.at))
    void place.ready.then(() => Effect.runPromiseExit(write)).then(place.done, place.done)
  }
  // An engine write runs in the fiber that made it, once the writes before
  // it have ended. Interrupted while it waits, it gives its place up and
  // never runs. With nothing queued it runs at once.
  const ordered = <A, E>(run: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) => {
      if (!tails.has(run)) return restore(effect)
      const place = reserve(run)
      const ready = Effect.callback<void>((resume) => void place.ready.then(() => resume(Effect.void)))
      return restore(Effect.andThen(ready, effect)).pipe(Effect.ensuring(Effect.sync(place.done)))
    })
  const drainRun = (run: string) =>
    Effect.promise(async () => {
      while (tails.has(run)) await tails.get(run)
    })
  // Every write `run` has queued so far, and none made later.
  const settle = (run: string) => Effect.suspend(() => {
    const tail = tails.get(run)
    return tail === undefined ? Effect.void : Effect.promise(() => tail)
  })
  const drain = Effect.promise(async () => {
    while (tails.size > 0) await Promise.all(tails.values())
  })
  return { enqueue, ordered, drainRun, settle, drain }
}
type Queue = ReturnType<typeof appendQueue>

type Write = "append" | "commit" | "truncate"
const writes: ReadonlyArray<Write> = ["append", "commit", "truncate"]
interface Installed {
  readonly queue: Queue
  users: number
  readonly restore: () => void
}

// Which queue orders a store's writes, by store. The store itself carries
// no mark, so a frozen one is found as well. Every copy of this module in
// the process shares the table, which is made when the first store needs it.
const registryKey = Symbol.for("vibelang/experimental/Logger/queues")
const registry = (): WeakMap<object, Queue | Installed> => {
  const scope = globalThis as { [registryKey]?: WeakMap<object, Queue | Installed> }
  return scope[registryKey] ??= new WeakMap()
}
const isInstalled = (value: Queue | Installed): value is Installed => "users" in value
const queueOf = (store: Durable.Store): Queue | undefined => {
  const found = registry().get(store)
  return found === undefined ? undefined : isInstalled(found) ? found.queue : found
}

const orderedWrites = (store: Durable.Store, queue: Queue): Pick<Durable.Store, Write> => {
  const append = store.append.bind(store)
  const commit = store.commit.bind(store)
  const truncate = store.truncate.bind(store)
  return {
    commit: (run, entry, at) => queue.ordered(run, commit(run, entry, at)),
    append: (run, events, at) => queue.ordered(run, append(run, events, at)),
    truncate: (run, seq, owner, at) => queue.ordered(run, truncate(run, seq, owner, at))
  }
}

/**
 * `store`, with its run writes ordered after the log records {@link journal}
 * has queued for the same run. {@link journal} orders the writes of the
 * store its engine was built over by itself when that store can be changed
 * in place; use this for one that cannot (a frozen one), building the
 * engine over the result: `Durable.layerStore(Logger.journalStore(store))`.
 * Every other operation goes to `store` itself, as `store` would run it.
 *
 * @category layers
 * @since 0.0.15
 */
export const journalStore = (store: Durable.Store): Durable.Store => {
  const queue = appendQueue(store)
  const ordered: { readonly [key: PropertyKey]: unknown } = orderedWrites(store, queue)
  const bound = new Map<PropertyKey, unknown>()
  const read = (key: PropertyKey): unknown => {
    if (Object.hasOwn(ordered, key)) return ordered[key]
    const value: unknown = Reflect.get(store, key, store)
    if (typeof value !== "function") return value
    // A method keeps `store` as its receiver, wherever the store keeps it.
    if (!bound.has(key)) bound.set(key, value.bind(store))
    return bound.get(key)
  }
  // The view stands on an object of its own: a frozen store's properties
  // could not be answered with other values through the store itself.
  const view = new Proxy({} as Durable.Store, {
    get: (_, key) => read(key),
    has: (_, key) => key in store,
    ownKeys: () => [],
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false
  })
  registry().set(view, queue)
  return view
}

// Puts `ordered` over `target`'s writes, and reports whether the store now
// answers with them. A store that refuses the change, or accepts it and
// keeps its own writes, is left as it was.
const replaceWrites = (target: { -readonly [K in Write]: Durable.Store[K] }, ordered: Pick<Durable.Store, Write>) => {
  const own = writes.map((key) => [key, Object.getOwnPropertyDescriptor(target, key)] as const)
  const restore = () => {
    for (const [key, descriptor] of own) {
      try {
        if (descriptor === undefined) delete target[key]
        else Object.defineProperty(target, key, descriptor)
      } catch {
        // The store refuses changes: nothing was changed.
      }
    }
  }
  try {
    Object.assign(target, ordered)
  } catch {
    // Refused: fall through to the check.
  }
  if (writes.every((key) => target[key] === ordered[key])) return restore
  restore()
  return undefined
}

// Orders `store`'s own writes behind the records queued for the same run,
// in place, so the engine already built over it waits for them. The store
// gets its writes back when the last layer using it closes. A store that
// refuses the change (a frozen one) keeps its writes; its steps and its
// completion still wait for the records, in the run's own scope (`mirror`).
const install = (store: Durable.Store): Effect.Effect<Queue, never, Scope.Scope> => {
  const acquire = Effect.sync((): Queue => {
    const queues = registry()
    const found = queues.get(store)
    if (found !== undefined && !isInstalled(found)) return found
    if (found !== undefined) {
      found.users++
      return found.queue
    }
    const queue = appendQueue(store)
    const restore = replaceWrites(store, orderedWrites(store, queue))
    queues.set(store, {
      queue,
      users: 1,
      restore: () => {
        restore?.()
        queues.delete(store)
      }
    })
    return queue
  })
  const release = (queue: Queue) =>
    Effect.andThen(
      queue.drain,
      Effect.sync(() => {
        const found = registry().get(store)
        if (found !== undefined && isInstalled(found) && found.queue === queue && --found.users === 0) found.restore()
      })
    )
  return Effect.acquireRelease(acquire, release)
}

/**
 * Waits until every log record `run` has logged so far is in its journal.
 * A run's own steps and its completion already wait for them; this is for
 * a reader that looks at a run still in flight.
 *
 * @category combinators
 * @since 0.0.15
 */
export const drain = (run: string): Effect.Effect<void, never, Durable.Durable> =>
  Effect.flatMap(Effect.service(Durable.Durable), (durable) => queueOf(durable.internals.store)?.drainRun(run) ?? Effect.void)

// The step or run a record was logged in ends by closing its scope, before
// the engine writes its completion. A finalizer there waits for the run's
// queued records, so the completion follows them on a store whose writes
// could not be ordered as well. One finalizer serves an instance's records.
const awaited = new WeakSet<object>()
const awaitAtClose = (instance: WorkflowEngine.WorkflowInstance["Service"], queue: Queue) => {
  if (awaited.has(instance)) return
  awaited.add(instance)
  const scope = instance.scope
  if (scope.state._tag === "Closed") return
  Effect.runSync(Scope.addFinalizer(scope, queue.settle(instance.executionId)))
}

const mirror = (queue: Queue) =>
  EffectLogger.make((options) => {
    const instance = Context.getOption(options.fiber.context, WorkflowEngine.WorkflowInstance)
    if (instance._tag === "None") return
    // Telemetry never fails the run: a record that cannot be made is dropped.
    let entry: Record
    try {
      entry = record(options)
    } catch {
      return
    }
    queue.enqueue(instance.value.executionId, entry)
    try {
      awaitAtClose(instance.value, queue)
    } catch {
      // The scope closed meanwhile: the record is still appended, unawaited.
    }
  })

/**
 * A layer that mirrors each log record of a durable run into that run's
 * journal, beside the program's own loggers. It reads the journal from the
 * `Experimental.Durable` engine around it.
 *
 * A run's records are appended in the order they were logged. On every
 * store, a step's completion waits for the records the step logged and a
 * run's completion waits for every record the run logged: whoever reads a
 * completed run's history finds its last record. The step and the run wait
 * in their own scopes, so the store is not changed for this.
 *
 * Over a store that can be changed in place, or a {@link journalStore},
 * every engine write for a run (each step's entries, the completion) also
 * waits for the records logged before it, so a record sits between the
 * steps it was logged between. Such a write runs in the fiber that made it,
 * so one interrupted while it waits is never written. Over a store that
 * refuses the change (a frozen one), a record the workflow body logs
 * outside a step may land after the next step's entries. A record logged
 * while an engine write for its run is already under way is not ordered
 * against that write. Closing the layer waits until every record logged
 * under it has been appended.
 *
 * @category layers
 * @since 0.0.15
 */
export const journal: Layer.Layer<never, never, Durable.Durable> = Layer.unwrap(
  Effect.gen(function*() {
    const durable = yield* Durable.Durable
    const queue = yield* install(durable.internals.store)
    return EffectLogger.layer([mirror(queue)], { mergeWithExisting: true })
  })
)
