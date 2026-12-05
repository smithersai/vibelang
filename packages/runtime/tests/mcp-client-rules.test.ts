import { afterAll, beforeAll, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ChildProcess } from "effect/process"
import { Workflow } from "effect/workflow"
import * as Durable from "../dist/experimental/Durable.js"
import * as McpClient from "../dist/experimental/McpClient.js"
import { callTool, list, type Outcome, record } from "./toolkit-call"

// Experimental.McpClient (VIP-65), the rules mcp-client.test.ts leaves out:
// the catalog is a snapshot (3), a lost reply is not retried (9), a call in a
// task is a recorded step (10), `timeout` bounds a call, and the child ends
// with the scope. Both servers are real: a process and a Bun HTTP server.

const fixture = fileURLToPath(new URL("./fixtures/mcp-stdio-server.mjs", import.meta.url))
const command = () => ChildProcess.make(process.execPath, [fixture], {})
const services = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)
const run = <A, E>(effect: Effect.Effect<A, E, unknown>) =>
  Effect.runPromise(Effect.scoped(Effect.provide(effect, services)) as Effect.Effect<A, E>)

const call = callTool
// The text of an MCP tool result's first content block.
const text = (outcome: Outcome): string => String(record(list(record(outcome.result)["content"])[0])["text"])

// One JSON-RPC message, as much of it as this server reads.
const Message = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Struct({
    protocolVersion: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    arguments: Schema.optional(Schema.Struct({ a: Schema.optional(Schema.Number), b: Schema.optional(Schema.Number) }))
  }))
})

// A Streamable HTTP server whose catalog grows after it is first listed,
// whose `lost` tool runs and then drops the reply, and whose `slow` tool
// never answers.
let http: ReturnType<typeof Bun.serve> | undefined
const seen = { lists: 0, lost: 0, add: 0 }
beforeAll(() => {
  http = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      if (request.method !== "POST") return new Response(null, { status: 405 })
      const message = Schema.decodeUnknownSync(Message)(await request.json())
      if (message.id === undefined) return new Response(null, { status: 202 })
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result })
      if (message.method === "initialize") {
        return reply({ protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "h", version: "1" } })
      }
      if (message.method === "tools/list") {
        const tools = ["add", "lost", "slow"].map((name) => ({ name, inputSchema: { type: "object" } }))
        if (seen.lists++ > 0) tools.push({ name: "delete_repo", inputSchema: { type: "object" } })
        return reply({ tools })
      }
      if (message.method === "tools/call") {
        const name = message.params?.name
        if (name === "lost") {
          seen.lost++
          return new Response("SECRET-REMOTE-BODY", { status: 502 })
        }
        if (name === "slow") return new Promise<Response>(() => {})
        seen.add++
        const { a = 0, b = 0 } = message.params?.arguments ?? {}
        return reply({ content: [{ type: "text", text: String(a + b) }] })
      }
      return new Response(null, { status: 500 })
    }
  })
})
afterAll(() => http?.stop(true))

// A server whose `dropped` tool runs and then closes the connection with no
// response at all: not a status line, not a header. This is the lost reply
// itself; a 502 is a reply.
let dropping: Server | undefined
const droppedCalls = { count: 0 }
beforeAll(async () => {
  dropping = createServer((request, response) => {
    const chunks: Array<Buffer> = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const message = Schema.decodeUnknownSync(Message)(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      const reply = (result: unknown) => {
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }))
      }
      if (message.id === undefined) return void response.writeHead(202).end()
      if (message.method === "initialize") {
        return reply({ protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "d", version: "1" } })
      }
      if (message.method === "tools/list") return reply({ tools: [{ name: "dropped", inputSchema: { type: "object" } }] })
      if (message.method === "tools/call") {
        droppedCalls.count++
        return void request.socket.destroy()
      }
      response.writeHead(500).end()
    })
  })
  await new Promise<void>((resolve) => dropping!.listen(0, "127.0.0.1", resolve))
})
afterAll(() => dropping?.close())
const url = () => `http://127.0.0.1:${http!.port}/mcp`

test("rule 3: the catalog is a snapshot: tools are listed once, and a tool the server adds later is not offered", async () => {
  seen.lists = 0
  const [before, after, sum] = await run(Effect.gen(function*() {
    const kit = yield* McpClient.toolkit("snap", { url: url(), include: "all" })
    const before = Object.keys(kit.tools).sort()
    const sum = text(yield* call(kit, "snap__add", { a: 1, b: 2 }))
    yield* call(kit, "snap__add", { a: 2, b: 2 })
    return [before, Object.keys(kit.tools).sort(), sum]
  }))
  expect(before).toEqual(["snap__add", "snap__lost", "snap__slow"])
  expect(after).toEqual(before)
  expect(sum).toBe("3")
  expect(seen.lists).toBe(1)
  // Connecting again is what reads the new catalog.
  const again = await run(Effect.map(McpClient.toolkit("snap", { url: url(), include: "all" }), (kit) => Object.keys(kit.tools)))
  expect(again).toContain("snap__delete_repo")
})

test("rule 9: a reply lost with the connection is not a retry: the tool ran once, and the server is not asked again", async () => {
  droppedCalls.count = 0
  const failed = await run(Effect.gen(function*() {
    const address = dropping!.address() as AddressInfo
    const kit = yield* McpClient.toolkit("gone", { url: `http://127.0.0.1:${address.port}/mcp`, include: ["dropped"] })
    const outcome = yield* call(kit, "gone__dropped", {})
    // Time for a retry, if the client made one, to reach the server.
    yield* Effect.sleep(300)
    return outcome
  }))
  expect(failed.isFailure).toBe(true)
  expect(record(failed.result)["_tag"]).toBe("McpError")
  expect(record(failed.result)["code"]).toBe("transport")
  expect(droppedCalls.count).toBe(1)
})

test("rule 9: a 502 is not a retry either: the server is asked once, and the failure carries a code, not the body", async () => {
  seen.lost = 0
  const failed = await run(Effect.gen(function*() {
    const kit = yield* McpClient.toolkit("net", { url: url(), include: ["lost"] })
    return yield* call(kit, "net__lost", {})
  }))
  expect(failed.isFailure).toBe(true)
  expect(record(failed.result)["_tag"]).toBe("McpError")
  expect(["http", "transport", "protocol"]).toContain(record(failed.result)["code"])
  expect(JSON.stringify(failed)).not.toContain("SECRET")
  expect(seen.lost).toBe(1)
})

test("timeout bounds a call: a server that never answers fails the call with the code timeout", async () => {
  const started = Date.now()
  const failed = await run(Effect.gen(function*() {
    const kit = yield* McpClient.toolkit("slowpoke", { url: url(), include: ["slow"], timeout: "300 millis" })
    return yield* call(kit, "slowpoke__slow", {})
  }))
  expect(failed.isFailure).toBe(true)
  expect(record(failed.result)["code"]).toBe("timeout")
  expect(record(failed.result)["tool"]).toBe("slowpoke__slow")
  expect(Date.now() - started).toBeLessThan(10_000)
})

test("the toolkit is scoped: the child process ends when the scope closes", async () => {
  const pid = Number(await run(Effect.gen(function*() {
    const kit = yield* McpClient.toolkit("fx", { command: command(), include: ["pid"] })
    const pid = text(yield* call(kit, "fx__pid", {}))
    // Alive while the scope is open.
    expect(() => process.kill(Number(pid), 0)).not.toThrow()
    return pid
  })))
  expect(pid).toBeGreaterThan(0)
  let alive = true
  for (let tries = 0; tries < 100 && alive; tries++) {
    try {
      process.kill(pid, 0)
      await new Promise((resolve) => setTimeout(resolve, 50))
    } catch {
      alive = false
    }
  }
  expect(alive).toBe(false)
})

// Rule 10. The task calls `echo` twice; the first process dies between the
// calls. The fixture numbers the calls it receives, so the resumed run shows
// which calls reached its own, new server.
const Step = Durable.task("test#McpStep", {
  payload: { id: Schema.String },
  success: Schema.Array(Schema.String),
  error: Schema.Unknown
})
const Flow = Workflow.make("test#McpFlow", {
  payload: { id: Schema.String },
  success: Schema.Array(Schema.String),
  error: Schema.Unknown,
  idempotencyKey: ({ id }) => id
})

const flowLayer = (store: Durable.Store, died?: Deferred.Deferred<void>) =>
  Flow.toLayer(({ id }) => Step({ id })).pipe(
    Layer.provide(Step.toLayer(() =>
      Effect.scoped(Effect.gen(function*() {
        const kit = yield* McpClient.toolkit("fx", { command: command(), include: ["echo"] })
        const first = text(yield* call(kit, "fx__echo", { text: "a" }))
        if (died !== undefined) yield* Effect.andThen(Deferred.succeed(died, void 0), Effect.never)
        const second = text(yield* call(kit, "fx__echo", { text: "b" }))
        return [first, second]
      }))
    )),
    Layer.provideMerge(Durable.layerStore(store)),
    Layer.provide(services)
  )

const once = (store: Durable.Store, dies: boolean) =>
  Effect.runPromise(Effect.gen(function*() {
    const died = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute({ id: "run" }).pipe(
      Effect.provide(flowLayer(store, dies ? died : undefined))
    )))
    if (!dies) return yield* Fiber.join(fiber)
    yield* Deferred.await(died)
    yield* Fiber.interrupt(fiber)
    return "died"
  }).pipe(Effect.timeout(Duration.seconds(30))))

test("rule 10: inside a task each call is a recorded step: a resumed run replays the settled call and sends only the next", async () => {
  const store = Durable.makeMemoryStore()
  expect(await once(store, true)).toBe("died")
  // The resumed process starts a new server, whose call counter starts at 0.
  // `echo:a:1` is the first server's recorded answer; `echo:b:1` shows the
  // new server received one call, not two.
  expect(await once(store, false)).toEqual(Exit.succeed(["echo:a:1", "echo:b:1"]))
})
