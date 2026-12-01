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

// Each run's records, appended one after another in the order they were
// logged. `drain` waits for every append started so far.
const appendQueue = (store: Durable.Store) => {
  const tails = new Map<string, Promise<void>>()
  const enqueue = (run: string, entry: Record) => {
    const append = Effect.ignoreCause(store.append(run, [{ eventType, payload: entry }], entry.at))
    // Telemetry never fails the run: a refused record is dropped.
    const tail = (tails.get(run) ?? Promise.resolve()).then(() => Effect.runPromise(append)).catch(() => undefined)
    tails.set(run, tail)
    void tail.then(() => {
      if (tails.get(run) === tail) tails.delete(run)
    })
  }
  const drain = Effect.promise(async () => {
    while (tails.size > 0) await Promise.all(tails.values())
  })
  return { enqueue, drain }
}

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
 * The engine does not wait for them: with a store that takes a record at
 * once it sits between the steps it was logged between, and with a slower
 * store it can land after a later step's entries.
 *
 * @category layers
 * @since 0.0.15
 */
export const journal: Layer.Layer<never, never, Durable.Durable> = Layer.unwrap(
  Effect.gen(function*() {
    const durable = yield* Durable.Durable
    const queue = appendQueue(durable.internals.store)
    yield* Effect.addFinalizer(() => queue.drain)
    return EffectLogger.layer([mirror(queue.enqueue)], { mergeWithExisting: true })
  })
)
