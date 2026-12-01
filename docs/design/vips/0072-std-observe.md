# VIP-72: `Experimental.Otlp`: logs, metrics and traces over OTLP, scrubbed and bounded

**Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Otlp` and `Experimental.Logger` (2026-11-30): `Otlp.layer`, `Otlp.relay`, `Otlp.dropped` and `Logger.journal`, tested against an in-process collector and a durable journal. As of 2026-11-30 rule 7 holds for durable runs and steps: each step is a span, through Effect's `Activity`, and `Otlp.layer` counts and times runs and steps (`flows_run_completed`, `flows_run_duration_ms`, `flows_step_completed`, `flows_step_duration_ms`) labeled by workflow or step name and outcome, never by run id; the names follow open question 2's recommendation, but the reference engine's exact `RunMetrics` names were not available to check. A replayed step's span is counted again. `Logger.journal` appends a run's records in the order they were logged. As of 2026-11-30, on every store the engine can be built over (plain, frozen, proxied, or a class instance), a step's completion waits for the records the step logged and a run's completion waits for every record the run logged, so a completed run's history holds its last record: the step and the run wait in their own scopes, and the store is not changed for this. Over a store the layer can change in place (it orders that store's writes and gives them back when it closes) or one wrapped by `Logger.journalStore`, every engine write for a run also waits for the records logged before it, so a record sits between the steps it was logged between, and an engine write interrupted while it waits is never written. Over a store that refuses the change, a record the workflow body logs outside a step may land after the next step's entries; ordering those needs the durable engine to own the queue, which is not done. A record logged while an engine write for its run is under way is not ordered against that write. A resumed run replays over the `LogRecorded` entries in its journal and logs again. The durable engine itself is unchanged. `Logger.drain(run)` waits for one run's records. The [coverage table](reviews/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.

## Will's words

> Ok so give me a list of [the reference engine's] features. We need to figure out what the VIP should look like. Some of the features outside of durable execution likely should simply be in the standard library I'm guessing but we should enumerate all of them

## Summary

**One sentence.** Logging, metrics and tracing are Effect's and already in scope, Effect's own OTLP exporter already compiles in Vibe 0.0.13, and `Experimental.Otlp` adds the three things an agentic program needs on top: redaction, a bounded transport that counts what it drops, and a copy of each run's logs in its journal.

**One paragraph.** This is the smallest VIP in the set, and it says so. A Vibe program already writes `try logInfo(…)`, `try withSpan(effect { … }, "name")` and `Metric.counter(…)`, and `provide Otlp.layerJson({ baseUrl, resource })` already sends all three to a collector. The observability package of the reference engine (an existing Effect durable-execution framework these built-ins are modelled on) composes that same exporter "with the journal's redaction rules", so a credential in a log line never leaves the process, and bounds the transport so telemetry cannot grow without limit. It allocates no OpenTelemetry SDK and resolves no `node:` built-in, so it runs unchanged on Node, on Bun and in a browser. This VIP ports that composition. Telemetry describes a run; it is never the run's record, and losing it never fails a step.

```text
 try logInfo("triage started")        ─┐
 try withSpan(effect { … }, "triage")  ├─► Effect's Logger, Tracer, Metric ─► Experimental.Otlp.layer ─► scrub ─► batch ─► collector
 Metric.counter("issues_labeled")     ─┘                              │   over the size cap: drop, count, warn once a minute
                                                                      └─► Experimental.Logger.journal ─► the run's journal
```

## Decision

```ts
// proposed
export effect function triage() {
  provide Experimental.Otlp.layer({ url: "http://localhost:4318", service: "triage" }) {
    try withSpan(logInfo("triage started"), "triage")
  }
}
```

The same program compiles under `vibelang` 0.0.13 today with Effect's exporter, unscrubbed and unbounded:

```ts
export effect function triageToday() {
  provide Otlp.layerJson({ baseUrl: "http://localhost:4318", resource: { serviceName: "triage" } }) {
    try withSpan(logInfo("triage started"), "triage")
  }
}
```

### Module

Two additions, each named after the Effect module it extends, as [VIP-33](0033-platform-stdlib.md) rules. Both are in scope with no import, and their code is `vibelang-runtime/experimental/Otlp` and `…/Logger`. They port the reference engine's observability package. `Logger`, `Tracer`, `Metric`, `Otlp`, `OtlpTracer`, `OtlpLogger`, `OtlpMetrics` and `PrometheusMetrics` stay Effect's.

| Call | Meaning | Reference engine |
| --- | --- | --- |
| `Experimental.Otlp.layer({ url, service, version?, attributes?, headers? })` | A layer that exports logs, metrics and traces over OTLP/HTTP, scrubbed and bounded | `Otlp.layerFetch`, `Resource` |
| `Experimental.Otlp.relay(options)` | An HTTP handler that receives a browser's OTLP exports on your own route | `OtlpRelay.serve` |
| `Experimental.Otlp.dropped` | The counter of discarded batches | `flows_observability_otlp_dropped` |
| `Experimental.Logger.journal` | A layer that mirrors each log record of a durable run into that run's journal | `JournalLogger` |

### Rules

1. **Removing the layer removes telemetry and changes nothing else.** An export that fails never fails or retries the step that logged.
2. **Records are scrubbed before export.** The rules are the journal's: a value shaped like a credential becomes `[REDACTED]`.
3. **A resource is validated when the layer is built.** Identity fields and attribute keys hold at most 1,024 UTF-16 code units. A bad resource fails with `InvalidResourceConfiguration`.
4. **The transport is capped at 1 MiB a request.** A batch over the cap is discarded, counted, and reported by one `Warn` log with code `otlp_export_discarded` and a reason (`oversized`, `stalled` or `saturated`), at most once a minute. The warning never enters the exporter.
5. **Ambient resource configuration is ignored.** An environment variable cannot enlarge a resource after it was validated.
6. **No SDK.** `Experimental.Otlp.layer` uses Effect's exporter and `HttpClient`. A host that wants the OpenTelemetry SDK imports the reference engine's `NodeOtel` or `BrowserOtel` from npm.
7. **What the standard library emits.** Every module in this set records spans and metrics for its own work: a span per durable step, per model call with token usage, per tool call. A failed span carries its failure's tag and code, never its message. A metric label is a bounded vocabulary: a run id is never a label. A replayed step is not counted as a new model call. Effect's `Telemetry` module in `effect/ai` already defines the model-call attributes, and the reference engine's `RunMetrics` in its flow package defines the run and step metrics.
8. **Content is off by default.** Prompts, completions, file contents and shell output are not exported. Turning them on is a separate, named option, not a log level.

### Host needs

`HttpClient`. `Experimental.Logger.journal` also needs the journal, which [std-durable](0060-std-durable.md) provides.

## Maintainers' decisions

This record comes from the 2026-11-09 built-in set review. The Status line above records Will’s subsequent ruling.

- The same program compiles under `vibelang` 0.0.13 today with Effect's exporter, unscrubbed and unbounded: [Design](#decision) · [Review](reviews/2026-11-09-built-in-set.md).
- Two additions, each named after the Effect module it extends, as [VIP-33](0033-platform-stdlib.md) rules. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- Both are in scope with no import, and their code is `vibelang-runtime/experimental/Otlp` and `…/Logger`. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- They port the reference engine's observability package. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- `Logger`, `Tracer`, `Metric`, `Otlp`, `OtlpTracer`, `OtlpLogger`, `OtlpMetrics` and `PrometheusMetrics` stay Effect's. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- Call `Experimental.Otlp.layer({ url, service, version?, attributes?, headers? })`: Meaning: A layer that exports logs, metrics and traces over OTLP/HTTP, scrubbed and bounded; Reference engine: `Otlp.layerFetch`, `Resource`. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- Call `Experimental.Otlp.relay(options)`: Meaning: An HTTP handler that receives a browser's OTLP exports on your own route; Reference engine: `OtlpRelay.serve`. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- Call `Experimental.Otlp.dropped`: Meaning: The counter of discarded batches; Reference engine: `flows_observability_otlp_dropped`. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- Call `Experimental.Logger.journal`: Meaning: A layer that mirrors each log record of a durable run into that run's journal; Reference engine: `JournalLogger`. [Design](#module) · [Review](reviews/2026-11-09-built-in-set.md).
- **Removing the layer removes telemetry and changes nothing else.** An export that fails never fails or retries the step that logged. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **Records are scrubbed before export.** The rules are the journal's: a value shaped like a credential becomes `[REDACTED]`. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **A resource is validated when the layer is built.** Identity fields and attribute keys hold at most 1,024 UTF-16 code units. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- A bad resource fails with `InvalidResourceConfiguration`. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **The transport is capped at 1 MiB a request.** A batch over the cap is discarded, counted, and reported by one `Warn` log with code `otlp_export_discarded` and a reason (`oversized`, `stalled` or `saturated`), at most once a minute. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- The warning never enters the exporter. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **Ambient resource configuration is ignored.** An environment variable cannot enlarge a resource after it was validated. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **No SDK.** `Experimental.Otlp.layer` uses Effect's exporter and `HttpClient`. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- A host that wants the OpenTelemetry SDK imports the reference engine's `NodeOtel` or `BrowserOtel` from npm. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **What the standard library emits.** Every module in this set records spans and metrics for its own work: a span per durable step, per model call with token usage, per tool call. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- A failed span carries its failure's tag and code, never its message. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- A metric label is a bounded vocabulary: a run id is never a label. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- A replayed step is not counted as a new model call. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- Effect's `Telemetry` module in `effect/ai` already defines the model-call attributes, and the reference engine's `RunMetrics` in its flow package defines the run and step metrics. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- **Content is off by default.** Prompts, completions, file contents and shell output are not exported. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- Turning them on is a separate, named option, not a log level. [Design](#rules) · [Review](reviews/2026-11-09-built-in-set.md).
- `HttpClient`. [Design](#host-needs) · [Review](reviews/2026-11-09-built-in-set.md).
- `Experimental.Logger.journal` also needs the journal, which [std-durable](0060-std-durable.md) provides. [Design](#host-needs) · [Review](reviews/2026-11-09-built-in-set.md).

### Adopted review answers

- Keep `Experimental.X` names under VIP-33. Promotion to a bare module name requires a later decision. [Review question 1](reviews/2026-11-09-built-in-set.md#1-experimentalagent-or-agent).

## Compared

The same program in the reference engine 1.x. It type-checks against the reference engine's observability package 1.0.0-rc.16.

```ts
import { Otlp } from "@smthrs/observability"
import { Effect } from "effect"

const Telemetry = Otlp.layerFetch({ baseUrl: "http://localhost:4318", serviceName: "triage" })

export const program = Effect.logInfo("triage started").pipe(
  Effect.withSpan("triage"),
  Effect.provide(Telemetry)
)
```

| Program | Tokens (o200k_base) | Lines |
| --- | --- | --- |
| Vibe, proposed | 51 | 5 |
| Vibe 0.0.13 today, with Effect's `Otlp.layerJson` | 58 | 5 |
| Reference engine 1.x | 83 | 9 |

**Checked.** Both Vibe examples use only existing syntax. The second compiles under `vibelang` 0.0.13 with nothing declared: `Otlp`, `withSpan` and `logInfo` are Effect's. The first compiles against a declaration of `Experimental.Otlp.layer`. The reference engine program type-checks as shown.

## Principles

- **TypeScript-first.** A layer.
- **Effect-second.** The strongest case in the set. Logging, tracing, metrics and the exporter are Effect's. This VIP adds a composition, not a system.
- **Optimized for agentic programs.** A prompt and a tool result are the largest log lines a program writes and the likeliest to hold a secret. Scrubbing and a size cap are the two properties an agent's telemetry needs.
- **Highly forkable.** A fork adds an exporter by providing a layer.
- **Factory-first.** Published run records can include prompts, model calls, tool calls and decisions. `Experimental.Logger.journal` adds the run’s logs to its journal.

## What this changes

- `Experimental.Otlp` and `Experimental.Logger` are new, with four exports between them. No grammar changes.
- The banned `console` global ([VIP-33](0033-platform-stdlib.md)) keeps its replacement: `log`, `logInfo` and `Console`.

## Alternatives

- **Add nothing.** Effect's `Otlp.layerJson` works today. A program then exports whatever it logs, unscrubbed and unbounded. For an agentic program that is the failure this module exists to prevent.
- **One module named `Observe`.** A fifth name beside `Otlp`, `Logger`, `Tracer` and `Metric`. VIP-33 names an addition after the Effect module it extends, and each of these two extends one.
- **The OpenTelemetry SDK as the default.** It pulls `async_hooks` and cannot bundle for a browser. The reference engine keeps it at a separate subpath for that reason.
- **A `trace` or `span` keyword.** `withSpan` is one call, and `Effect.fn("name")` already names a function's span.

## Follow-up questions

1. **Scrubbing upstream.** Redaction before export belongs in Effect's exporter. Recommendation: propose it to Effect and retire `Experimental.Otlp.layer` when it lands.
2. **Span and metric names.** Rule 7 defers the table. The reference engine's names today carry a prefix named after the engine and a `flows_` prefix. Should Vibe's standard library keep them, so the reference engine's dashboards work, or rename to `vibe_`? Recommendation: keep the reference engine's names; a rename breaks every existing dashboard for no gain.
3. **A local sink when the collector is down.** The drop warning goes to the program's own logger. Is that enough for a headless host? Recommendation: yes for the first release; the counter is the durable signal.

## Depends on

- Nothing in this set. `Experimental.Logger.journal` takes the journal as a requirement.
