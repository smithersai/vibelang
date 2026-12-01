import { afterAll, beforeAll, expect, test } from "bun:test"
import { Effect, Layer, Metric, Schema } from "effect"
import { Durable } from "vibelang-runtime/experimental"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Otlp from "../src/experimental/Otlp.js"

// VIP-72: logs, metrics and traces reach a real OTLP/HTTP collector, in this
// process, over the network, as OTLP JSON. The test reads the wire payload.

// The part of the OTLP JSON wire format these tests read, decoded.
const KeyValue = Schema.Struct({ key: Schema.String, value: Schema.Record(Schema.String, Schema.Unknown) })
const Attributes = Schema.Array(KeyValue)
const Resource = Schema.Struct({ attributes: Attributes })
const LogRecord = Schema.Struct({
  body: Schema.Struct({ stringValue: Schema.optional(Schema.String) }),
  severityNumber: Schema.Number,
  traceId: Schema.optional(Schema.String)
})
const Span = Schema.Struct({ name: Schema.String, traceId: Schema.String, attributes: Attributes })
const DataPoint = Schema.Struct({
  asInt: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  asDouble: Schema.optional(Schema.Number),
  attributes: Schema.optional(Attributes)
})
const HistogramPoint = Schema.Struct({ count: Schema.Union([Schema.String, Schema.Number]), attributes: Schema.optional(Attributes) })
const MetricRecord = Schema.Struct({
  name: Schema.String,
  sum: Schema.optional(Schema.Struct({ dataPoints: Schema.Array(DataPoint) })),
  histogram: Schema.optional(Schema.Struct({ dataPoints: Schema.Array(HistogramPoint) }))
})
const WireBody = Schema.Struct({
  resourceLogs: Schema.optional(Schema.Array(Schema.Struct({
    resource: Resource,
    scopeLogs: Schema.Array(Schema.Struct({ logRecords: Schema.Array(LogRecord) }))
  }))),
  resourceSpans: Schema.optional(Schema.Array(Schema.Struct({
    resource: Resource,
    scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(Span) }))
  }))),
  resourceMetrics: Schema.optional(Schema.Array(Schema.Struct({
    resource: Resource,
    scopeMetrics: Schema.Array(Schema.Struct({ metrics: Schema.Array(MetricRecord) }))
  })))
})
const decodeBody = Schema.decodeUnknownSync(WireBody)

interface Received {
  readonly path: string
  readonly contentType: string | null
  readonly authorization: string | null
  readonly raw: unknown
  readonly body: typeof WireBody.Type
}

const received: Array<Received> = []
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      received.push({
        path: new URL(request.url).pathname,
        contentType: request.headers.get("content-type"),
        authorization: request.headers.get("authorization"),
        ...(await request.json().then((raw: unknown) => ({ raw, body: decodeBody(raw) })))
      })
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    }
  })
})
afterAll(() => server.stop(true))

const SECRET = "ghp_ABCDEFGHIJKLMNOPQRSTUVWX"

const attributes = (list: typeof Attributes.Type) =>
  Object.fromEntries(list.map(({ key, value }) => [key, Object.values(value)[0]]))

test("VIP-72: logs, metrics and traces reach an in-process collector as OTLP JSON", async () => {
  received.length = 0
  const program = Effect.gen(function*() {
    yield* Effect.logInfo(`triage started with ${SECRET}`)
    yield* Effect.annotateCurrentSpan({ "issue.count": 3, "gen_ai.prompt": "the private notes" })
    yield* Metric.update(Metric.counter("collector_issues_labeled"), 2)
  }).pipe(Effect.withSpan("triage"))
  const layer = Otlp.layer({
    url: `http://127.0.0.1:${server.port}`,
    service: "triage",
    version: "1.2.3",
    attributes: { "deployment.environment": "test" },
    headers: { authorization: "Bearer collector-token-123456" }
  }).pipe(Layer.provide(FetchHttpClient.layer))
  await Effect.runPromise(Effect.provide(program, layer))

  expect(new Set(received.map((r) => r.path))).toEqual(new Set(["/v1/logs", "/v1/metrics", "/v1/traces"]))
  for (const request of received) {
    expect(request.contentType).toContain("application/json")
    expect(request.authorization).toBe("Bearer collector-token-123456")
  }
  const wire = JSON.stringify(received.map((r) => r.raw))
  expect(wire).not.toContain(SECRET)
  expect(wire).not.toContain("the private notes")

  const of = (path: string) => received.filter((r) => r.path === path).map((r) => r.body)

  const logs = of("/v1/logs").flatMap((body) => body.resourceLogs ?? [])
  expect(attributes(logs[0]!.resource.attributes)).toMatchObject({
    "service.name": "triage",
    "service.version": "1.2.3",
    "deployment.environment": "test"
  })
  const records = logs.flatMap((r) => r.scopeLogs).flatMap((s) => s.logRecords)
  const started = records.find((r) => String(r.body.stringValue).startsWith("triage started"))!
  expect(started.body.stringValue).toBe("triage started with [REDACTED]")
  expect(started.severityNumber).toBe(9) // OTLP INFO
  expect(started.traceId).toMatch(/^[0-9a-f]{32}$/)

  const spans = of("/v1/traces").flatMap((b) => b.resourceSpans ?? []).flatMap((r) => r.scopeSpans).flatMap((s) => s.spans)
  const triage = spans.find((s) => s.name === "triage")!
  expect(triage.traceId).toBe(started.traceId)
  expect(attributes(triage.attributes)["issue.count"]).toBe(3)
  expect(Object.keys(attributes(triage.attributes))).not.toContain("gen_ai.prompt")

  const metrics = of("/v1/metrics").flatMap((b) => b.resourceMetrics ?? []).flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics)
  const labeled = metrics.find((m) => m.name === "collector_issues_labeled")!
  expect(labeled.sum!.dataPoints.map((p) => Number(p.asInt ?? p.asDouble))).toContain(2)
})

test("VIP-72 rule 1: a collector that is down fails no step", async () => {
  const layer = Otlp.layer({ url: "http://127.0.0.1:9", service: "triage", shutdownTimeout: "1 second" }).pipe(
    Layer.provide(FetchHttpClient.layer)
  )
  const result = await Effect.runPromise(Effect.provide(
    Effect.logInfo("still runs").pipe(Effect.as("done"), Effect.withSpan("step")),
    layer
  ))
  expect(result).toBe("done")
})

// Rule 7: each durable step is a span, and a run and its steps are counted
// and timed under bounded labels: the workflow or step name and the outcome.
test("VIP-72 rule 7: each durable step reaches the collector as a span named after the step", async () => {
  received.length = 0
  const Step = Durable.task("otlp#Step", { payload: { n: Schema.Number }, success: Schema.Number })
  const Flow = Durable.workflow("otlp#Flow", { payload: { n: Schema.Number }, success: Schema.Number })
  const engine = Flow.toLayer(({ n }) => Effect.flatMap(Step({ n }), (m) => Step({ n: m }))).pipe(
    Layer.provide(Step.toLayer(({ n }) => Effect.succeed(n + 1))),
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore()))
  )
  const otlp = Otlp.layer({ url: `http://127.0.0.1:${server.port}`, service: "flow" }).pipe(Layer.provide(FetchHttpClient.layer))
  expect(await Effect.runPromise(Flow.execute({ n: 1 }).pipe(Effect.provide(Layer.merge(engine, otlp))))).toBe(3)
  const spans = received.filter((r) => r.path === "/v1/traces")
    .flatMap((r) => r.body.resourceSpans ?? []).flatMap((r) => r.scopeSpans).flatMap((s) => s.spans)
  expect(spans.map((s) => s.name)).toEqual(expect.arrayContaining(["otlp#Step/1", "otlp#Step/2"]))
  const metrics = received.filter((r) => r.path === "/v1/metrics")
    .flatMap((r) => r.body.resourceMetrics ?? []).flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics)
  // The last export of each metric holds its cumulative value.
  const last = (name: string) => metrics.filter((m) => m.name === name).at(-1)
  const points = (name: string) =>
    (last(name)?.sum?.dataPoints ?? []).map((p) => ({ ...attributes(p.attributes ?? []), value: Number(p.asInt ?? p.asDouble) }))
  const counts = (name: string) =>
    (last(name)?.histogram?.dataPoints ?? []).map((p) => ({ ...attributes(p.attributes ?? []), count: Number(p.count) }))
  expect(points("flows_run_completed")).toEqual([{ workflow: "otlp#Flow", outcome: "success", value: 1 }])
  expect(points("flows_step_completed")).toEqual([{ step: "otlp#Step", outcome: "success", value: 2 }])
  expect(counts("flows_run_duration_ms")).toEqual([{ workflow: "otlp#Flow", outcome: "success", count: 1 }])
  expect(counts("flows_step_duration_ms")).toEqual([{ step: "otlp#Step", outcome: "success", count: 2 }])
  // A run id is never a label.
  const run = attributes(spans.find((s) => s.name === "otlp#Step/1")!.attributes).executionId
  expect(typeof run).toBe("string")
  expect(JSON.stringify(metrics)).not.toContain(String(run))
})
