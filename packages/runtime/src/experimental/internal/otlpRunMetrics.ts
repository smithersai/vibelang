// The run and step metrics of VIP-72 rule 7, read off the spans Effect's
// workflow modules already open: `<Workflow>.execute` for a run, and an
// activity's span, named after the step, for each durable step. Both carry
// the run's `executionId`, which is never a label: a label is the workflow
// or step name, without the call's `/n` suffix, and the outcome.
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Tracer from "effect/Tracer"

const boundaries = Metric.exponentialBoundaries({ start: 1, factor: 2, count: 20 })

/** Runs that finished, by `workflow` and `outcome`. */
export const runCompleted = Metric.counter("flows_run_completed", { description: "Durable runs that finished, by workflow and outcome", incremental: true })
/** How long runs took, in milliseconds, by `workflow` and `outcome`. */
export const runDuration = Metric.histogram("flows_run_duration_ms", { description: "Durable run duration in milliseconds", boundaries })
/** Steps that finished, by `step` and `outcome`. */
export const stepCompleted = Metric.counter("flows_step_completed", { description: "Durable steps that finished, by step and outcome", incremental: true })
/** How long steps took, in milliseconds, by `step` and `outcome`. */
export const stepDuration = Metric.histogram("flows_step_duration_ms", { description: "Durable step duration in milliseconds", boundaries })

const outcomeOf = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? "success" : Exit.hasInterrupts(exit) ? "interrupted" : "failure"

// What a span measures: a run, a step, or nothing this module counts.
interface Measured {
  readonly kind: "run" | "step"
  readonly label: Readonly<Record<string, string>>
}
const classify = (name: string, attributes: ReadonlyMap<string, unknown>): Measured | undefined => {
  if (!attributes.has("executionId")) return undefined
  if (name.endsWith(".execute")) return { kind: "run", label: { workflow: name.slice(0, -".execute".length) } }
  if (name.endsWith(".poll") || name.endsWith(".interrupt") || name.endsWith(".resume")) return undefined
  return { kind: "step", label: { step: name.replace(/\/\d+$/, "") } }
}

const record = (services: Context.Context<never>, span: Tracer.Span, endTime: bigint, exit: Exit.Exit<unknown, unknown>) => {
  const measured = classify(span.name, span.attributes)
  if (measured === undefined || span.status._tag !== "Started") return
  const attributes: Record<string, string> = { ...measured.label, outcome: outcomeOf(exit) }
  const millis = Number(endTime - span.status.startTime) / 1e6
  const [count, duration] = measured.kind === "run" ? [runCompleted, runDuration] : [stepCompleted, stepDuration]
  Effect.runSync(Effect.provideContext(
    Effect.andThen(
      Metric.update(Metric.withAttributes(count, attributes), 1),
      Metric.update(Metric.withAttributes(duration, attributes), millis)
    ),
    services
  ))
}

// `tracer`, whose spans count themselves as they end. Telemetry never fails
// a run: a measurement that throws is dropped.
const metered = (tracer: Tracer.Tracer, services: Context.Context<never>): Tracer.Tracer =>
  Tracer.make({
    ...tracer,
    span(options) {
      const span = tracer.span(options)
      const end = span.end.bind(span)
      ;(span as { end: Tracer.Span["end"] }).end = (endTime, exit) => {
        try {
          record(services, span, endTime, exit)
        } catch {
          // dropped
        }
        end(endTime, exit)
      }
      return span
    }
  })

/** The tracer `layer` provides, metering durable runs and steps. */
export const layer = <A, E, R>(base: Layer.Layer<A, E, R>): Layer.Layer<A, E, R> =>
  Layer.provideMerge(
    Layer.effect(Tracer.Tracer, Effect.gen(function*() {
      const services = yield* Effect.context<never>()
      return metered(yield* Tracer.Tracer, services)
    })),
    base
  ) as Layer.Layer<A, E, R>
