import { afterAll, beforeAll, expect, test } from "bun:test"
import { Effect, Layer, Metric, Schema } from "effect"
import { Durable } from "vibelang-runtime/experimental"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Otlp from "../src/experimental/Otlp.js"

// VIP-72: logs, metrics and traces reach a real OTLP/HTTP collector, in this
// process, over the network, as OTLP JSON. The test reads the wire payload.

interface Received {
  readonly path: string
  readonly contentType: string | null
  readonly authorization: string | null
  readonly body: any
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
        body: await request.json()
      })
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    }
  })
})
afterAll(() => server.stop(true))

const SECRET = "ghp_ABCDEFGHIJKLMNOPQRSTUVWX"

const attributes = (list: ReadonlyArray<{ key: string; value: Record<string, unknown> }>) =>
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
  const wire = JSON.stringify(received.map((r) => r.body))
  expect(wire).not.toContain(SECRET)
  expect(wire).not.toContain("the private notes")

  const of = (path: string) => received.filter((r) => r.path === path).map((r) => r.body)

  const logs = of("/v1/logs").flatMap((body) => body.resourceLogs)
  expect(attributes(logs[0].resource.attributes)).toMatchObject({
    "service.name": "triage",
    "service.version": "1.2.3",
    "deployment.environment": "test"
  })
  const records = logs.flatMap((r: any) => r.scopeLogs).flatMap((s: any) => s.logRecords)
  const started = records.find((r: any) => String(r.body.stringValue).startsWith("triage started"))
  expect(started.body.stringValue).toBe("triage started with [REDACTED]")
  expect(started.severityNumber).toBe(9) // OTLP INFO
  expect(started.traceId).toMatch(/^[0-9a-f]{32}$/)

  const spans = of("/v1/traces").flatMap((b) => b.resourceSpans).flatMap((r: any) => r.scopeSpans).flatMap((s: any) => s.spans)
  const triage = spans.find((s: any) => s.name === "triage")
  expect(triage.traceId).toBe(started.traceId)
  expect(attributes(triage.attributes)["issue.count"]).toBe(3)
  expect(Object.keys(attributes(triage.attributes))).not.toContain("gen_ai.prompt")

  const metrics = of("/v1/metrics").flatMap((b) => b.resourceMetrics).flatMap((r: any) => r.scopeMetrics).flatMap((s: any) => s.metrics)
  const labeled = metrics.find((m: any) => m.name === "collector_issues_labeled")
  expect(labeled.sum.dataPoints.map((p: any) => Number(p.asInt ?? p.asDouble))).toContain(2)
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

test("VIP-72 rule 7: each durable step reaches the collector as a span named after the step, with no run id in a metric label", async () => {
  received.length = 0
  const Step = Durable.task("otlp#Step", { payload: { n: Schema.Number }, success: Schema.Number })
  const Flow = Durable.workflow("otlp#Flow", { payload: { n: Schema.Number }, success: Schema.Number })
  const engine = Flow.toLayer(({ n }) => Effect.flatMap(Step({ n }), (m) => Step({ n: m }))).pipe(
    Layer.provide(Step.toLayer(({ n }) => Effect.succeed(n + 1))),
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore()))
  )
  const otlp = Otlp.layer({ url: `http://127.0.0.1:${server.port}`, service: "flow" }).pipe(Layer.provide(FetchHttpClient.layer))
  expect(await Effect.runPromise(Flow.execute({ n: 1 }).pipe(Effect.provide(Layer.merge(engine, otlp))))).toBe(3)
  const run = await Effect.runPromise(Flow.executionId({ n: 1 }))
  const spans = received.filter((r) => r.path === "/v1/traces")
    .flatMap((r) => r.body.resourceSpans).flatMap((r: any) => r.scopeSpans).flatMap((s: any) => s.spans)
  expect(spans.map((s: any) => s.name)).toEqual(expect.arrayContaining(["otlp#Step/1", "otlp#Step/2"]))
  const metrics = JSON.stringify(received.filter((r) => r.path === "/v1/metrics").map((r) => r.body))
  expect(metrics).not.toContain(run)
})
