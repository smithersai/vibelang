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
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as EffectLogger from "effect/Logger"
import * as References from "effect/References"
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
// made: the log records, and, under {@link journalStore}, the engine's own
// writes too. `drain` waits for every write started so far.
const appendQueue = (store: Durable.Store) => {
  const tails = new Map<string, Promise<unknown>>()
  // Runs `effect` after every write already queued for `run`.
  const chain = <A, E>(run: string, effect: Effect.Effect<A, E>): Promise<Exit.Exit<A, E>> => {
    const done = (tails.get(run) ?? Promise.resolve()).then(() => Effect.runPromiseExit(effect))
    const tail = done.catch(() => undefined)
    tails.set(run, tail)
    void tail.then(() => {
      if (tails.get(run) === tail) tails.delete(run)
    })
    return done
  }
  // Telemetry never fails the run: a refused record is dropped.
  const enqueue = (run: string, entry: Record) =>
    void chain(run, Effect.ignoreCause(store.append(run, [{ eventType, payload: entry }], entry.at)))
  const ordered = <A, E>(run: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.flatten(Effect.promise(() => chain(run, effect)))
  const drainRun = (run: string) =>
    Effect.promise(async () => {
      while (tails.has(run)) await tails.get(run)
    })
  const drain = Effect.promise(async () => {
    while (tails.size > 0) await Promise.all(tails.values())
  })
  return { enqueue, ordered, drainRun, drain }
}
type Queue = ReturnType<typeof appendQueue>

const queueKey: unique symbol = Symbol.for("vibelang/experimental/Logger/queue")
const queueOf = (store: Durable.Store): Queue | undefined => (store as { readonly [queueKey]?: Queue })[queueKey]

/**
 * `store`, with its run writes ordered after the log records {@link journal}
 * has queued for the same run. Build the engine over it
 * (`Durable.layerStore(Logger.journalStore(store))`) and a run's step
 * entries and its completion are written only after every record it logged
 * before them, so whoever reads a completed run's history finds its logs.
 *
 * @category layers
 * @since 0.0.15
 */
export const journalStore = (store: Durable.Store): Durable.Store => {
  const queue = appendQueue(store)
  return {
    ...store,
    [queueKey]: queue,
    commit: (run, commit, at) => queue.ordered(run, store.commit(run, commit, at)),
    append: (run, events, at) => queue.ordered(run, store.append(run, events, at)),
    truncate: (run, seq, owner, at) => queue.ordered(run, store.truncate(run, seq, owner, at))
  } as Durable.Store
}

/**
 * Waits until every log record `run` has logged so far is in its journal.
 * Without {@link journal} over a {@link journalStore} there is nothing to
 * wait for.
 *
 * @category combinators
 * @since 0.0.15
 */
export const drain = (run: string): Effect.Effect<void, never, Durable.Durable> =>
  Effect.flatMap(Effect.service(Durable.Durable), (durable) => queueOf(durable.internals.store)?.drainRun(run) ?? Effect.void)

const mirror = (enqueue: (run: string, entry: Record) => void) =>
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
    enqueue(instance.value.executionId, entry)
  })

/**
 * A layer that mirrors each log record of a durable run into that run's
 * journal, beside the program's own loggers. It reads the journal from the
 * `Experimental.Durable` engine around it.
 *
 * A run's records are appended in the order they were logged, and closing
 * the layer waits until every record logged under it has been appended.
 * Over a {@link journalStore} the engine's own writes wait for them too, so
 * each record sits between the steps it was logged between and before the
 * run's completion, whatever the store's speed. Over another store the
 * engine does not wait: a slow store can take a record after a later
 * step's entries, or after the run completes.
 *
 * @category layers
 * @since 0.0.15
 */
export const journal: Layer.Layer<never, never, Durable.Durable> = Layer.unwrap(
  Effect.gen(function*() {
    const durable = yield* Durable.Durable
    const store = durable.internals.store
    const queue = queueOf(store) ?? appendQueue(store)
    yield* Effect.addFinalizer(() => queue.drain)
    return EffectLogger.layer([mirror(queue.enqueue)], { mergeWithExisting: true })
  })
)
