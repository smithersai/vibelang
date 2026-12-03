# `Experimental.Otlp`

- **Plugin:** `tooling`
- **Feature:** `Experimental.Otlp`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-72

## Overview

`Experimental.Otlp` and `Experimental.Logger` are standard-library modules (no compiler or grammar changes) layered directly on Effect's built-in `Logger`, `Tracer`, `Metric`, and `Otlp` exporters. While `try logInfo(…)`, `try withSpan(…)`, `Metric.counter(…)`, and `Otlp.layerJson(…)` already work out of the box, `Experimental.Otlp` adds credential redaction matching durable journal rules, a bounded 1 MiB transport that counts discarded batches, and a journal logger (`Experimental.Logger.journal`)—without pulling in the OpenTelemetry SDK or `node:` built-ins, so it runs on Node.js, Bun, and browsers alike. Telemetry describes a run; losing telemetry never fails a step.

```text
try logInfo("triage started")        ─┐
try withSpan(effect { … }, "triage")  ├─► Effect's Logger, Tracer, Metric ─► Experimental.Otlp.layer ─► scrub ─► batch ─► collector
Metric.counter("issues_labeled")     ─┘                              │   over the size cap: drop, count, warn once a minute
                                                                     └─► Experimental.Logger.journal ─► the run's journal
```

## Specification

```ts
export effect function triage() {
  provide Experimental.Otlp.layer({ url: "http://localhost:4318", service: "triage" }) {
    try withSpan(logInfo("triage started"), "triage")
  }
}
```

For reference, Effect's unscrubbed, unbounded exporter works directly with no extra module:

```ts
export effect function triageToday() {
  provide Otlp.layerJson({ baseUrl: "http://localhost:4318", resource: { serviceName: "triage" } }) {
    try withSpan(logInfo("triage started"), "triage")
  }
}
```

### Module Surface

Both modules extend their corresponding Effect modules under `Experimental` ([platform stdlib](../effect/platform-stdlib.md)) and are in scope without imports. Their runtime subpaths are `vibelang-runtime/experimental/Otlp` and `vibelang-runtime/experimental/Logger`. Effect's `Logger`, `Tracer`, `Metric`, `Otlp`, `OtlpTracer`, `OtlpLogger`, `OtlpMetrics`, and `PrometheusMetrics` keep their own names and implementations; banned `console` continues to point to `log`, `logInfo`, and `Console`.

| Call | Meaning | Reference engine counterpart |
| --- | --- | --- |
| `Experimental.Otlp.layer({ url, service, version?, attributes?, headers? })` | Layer exporting logs, metrics, and traces over OTLP/HTTP, scrubbed and bounded | `Otlp.layerFetch`, `Resource` |
| `Experimental.Otlp.relay(options)` | HTTP handler receiving browser OTLP exports on an application route | `OtlpRelay.serve` |
| `Experimental.Otlp.dropped` | Counter of discarded export batches | `flows_observability_otlp_dropped` |
| `Experimental.Logger.journal` | Layer mirroring each log record of a durable run into that run's journal | `JournalLogger` |

### Rules

1. **Non-intrusive failure isolation.** Removing the telemetry layer removes telemetry and changes nothing else; a failed export never fails or retries the step that logged.
2. **Pre-export redaction.** Records are scrubbed before export using the durable journal's redaction rules so credential-shaped values become `[REDACTED]`.
3. **Resource validation.** Resources are validated when the layer is built. Identity fields and attribute keys are capped at 1,024 UTF-16 code units; invalid resources fail with `InvalidResourceConfiguration`.
4. **1 MiB transport cap.** Requests exceeding 1 MiB are discarded, counted in `Experimental.Otlp.dropped`, and logged at most once per minute as a `Warn` with code `otlp_export_discarded` and reason `oversized`, `stalled`, or `saturated`. That warning never re-enters the exporter.
5. **No ambient resource overrides.** Environment variables cannot enlarge or override a validated resource after construction.
6. **No OpenTelemetry SDK dependency.** `Experimental.Otlp.layer` composes Effect's OTLP exporter over `HttpClient`. Hosts wanting the full OpenTelemetry SDK can import `NodeOtel` or `BrowserOtel` explicitly.
7. **Standard-library telemetry conventions.** Standard-library modules emit spans and metrics for durable steps, model calls (with token usage via `effect/ai`'s `Telemetry` attributes), and tool calls. Failed spans record failure tag and code—never the failure message. Metric labels use bounded vocabularies (never run IDs). Replayed durable steps are not double-counted as new model calls.
8. **Content off by default.** Prompts, completions, file contents, and shell output are never exported unless explicitly enabled through a dedicated named option (never via log level).

### Host Needs

`HttpClient`. `Experimental.Logger.journal` additionally requires the durable journal provided by [`Experimental.Durable`](../durable/std-durable.md).

## Comparison

Equivalent setup in the reference engine 1.x:

```ts
import { Otlp } from "@smthrs/observability"
import { Effect } from "effect"

const Telemetry = Otlp.layerFetch({ baseUrl: "http://localhost:4318", serviceName: "triage" })

export const program = Effect.logInfo("triage started").pipe(
  Effect.withSpan("triage"),
  Effect.provide(Telemetry)
)
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Vibe (`Experimental.Otlp.layer`) | 51 | 5 |
| Vibe (Effect's `Otlp.layerJson`) | 58 | 5 |
| Reference engine 1.x | 83 | 9 |

## Dependencies

- None required for `Experimental.Otlp`.
- [`Experimental.Durable`](../durable/std-durable.md) — journal requirement for `Experimental.Logger.journal`.


## Carried over from VIP-72 (main, through 2026-12-08)

Status in VIP-72 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Otlp` and `Experimental.Logger` (2026-11-30): `Otlp.layer`, `Otlp.relay`, `Otlp.dropped` and `Logger.journal`, tested against an in-process collector and a durable journal. As of 2026-11-30 rule 7 holds for durable runs and steps: each step is a span, through Effect's `Activity`, and `Otlp.layer` counts and times runs and steps (`flows_run_completed`, `flows_run_duration_ms`, `flows_step_completed`, `flows_step_duration_ms`) labeled by workflow or step name and outcome, never by run id; the names follow open question 2's recommendation, but the reference engine's exact `RunMetrics` names were not available to check. A replayed step's span is counted again. `Logger.journal` appends a run's records in the order they were logged. As of 2026-11-30, on every store the engine can be built over (plain, frozen, proxied, or a class instance), a step's completion waits for the records the step logged and a run's completion waits for every record the run logged, so a completed run's history holds its last record: the step and the run wait in their own scopes, and the store is not changed for this. Over a store the layer can change in place (it orders that store's writes and gives them back when it closes) or one wrapped by `Logger.journalStore`, every engine write for a run also waits for the records logged before it, so a record sits between the steps it was logged between, and an engine write interrupted while it waits is never written. Over a store that refuses the change, a record the workflow body logs outside a step may land after the next step's entries; ordering those needs the durable engine to own the queue, which is not done. A record logged while an engine write for its run is under way is not ordered against that write. A resumed run replays over the `LogRecorded` entries in its journal and logs again. The durable engine itself is unchanged. `Logger.drain(run)` waits for one run's records. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
