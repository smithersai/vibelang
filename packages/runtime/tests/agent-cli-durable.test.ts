import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Workflow } from "effect/workflow"
import { Agent, Durable } from "vibelang-runtime/experimental"

// VIP-63 rule 8: a CLI session is one step. Inside a task a finished session
// is recorded, so a resumed run reads its result and starts no CLI. A session
// a crash cut short is reported as lost: the CLI's work is its diff, and the
// step never runs the session a second time on its own. The CLI is the real
// process fixtures/acp-agent.mjs.

const agent = fileURLToPath(new URL("./fixtures/acp-agent.mjs", import.meta.url))
const profiles = Agent.layerCli({ coder: { command: process.execPath, args: [agent] } })

const Result = Schema.Struct({ summary: Schema.String, changed: Schema.Array(Schema.String) })
const Fix = Durable.task("test#CliFix", {
  payload: { cwd: Schema.String, prompt: Schema.String },
  success: Result,
  error: Agent.AgentFailed
})
const Flow = Workflow.make("test#CliFlow", {
  payload: { id: Schema.String, cwd: Schema.String, prompt: Schema.String },
  success: Result,
  error: Agent.AgentFailed,
  idempotencyKey: ({ id }) => id
})

const flowLayer = (store: Durable.Store, after?: Deferred.Deferred<void>) =>
  Flow.toLayer(({ cwd, prompt }) => Fix({ cwd, prompt })).pipe(
    Layer.provide(Fix.toLayer(({ cwd, prompt }) =>
      Effect.gen(function*() {
        const result = yield* Agent.cli("coder", { cwd, prompt })
        // The process dies after the session finished, before the task did.
        if (after !== undefined) yield* Effect.andThen(Deferred.succeed(after, void 0), Effect.never)
        return result
      })
    )),
    Layer.provide(profiles),
    Layer.provideMerge(Durable.layerStore(store)),
    Layer.provide(NodeServices.layer)
  )

// One process. `until` says when it dies; without it the run finishes.
const once = (store: Durable.Store, payload: { readonly id: string; readonly cwd: string; readonly prompt: string }, until?: "after-session" | (() => boolean)) =>
  Effect.runPromise(Effect.gen(function*() {
    const after = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute(payload).pipe(
      Effect.provide(flowLayer(store, until === "after-session" ? after : undefined))
    )))
    if (until === undefined) return yield* Fiber.join(fiber)
    if (until === "after-session") yield* Deferred.await(after)
    else yield* Effect.repeat(Effect.sleep(20), { until })
    yield* Fiber.interrupt(fiber)
    return "died" as const
  }).pipe(Effect.timeout(Duration.seconds(30))))

const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).length

test("rule 8: a finished session is one recorded step: a resumed run reads its result and starts no CLI", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  try {
    const store = Durable.makeMemoryStore()
    const payload = { id: "finished", cwd, prompt: "add the line `ran` to `log.txt`\nsay `fixed`" }
    expect(await once(store, payload, "after-session")).toBe("died")
    expect(lines(join(cwd, "log.txt"))).toBe(1)
    expect(await once(store, payload)).toEqual(Exit.succeed({ summary: "fixedDone.", changed: ["log.txt"] }))
    // A second session would have added a second line.
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: a session a crash cut short is reported as lost, and is not run again", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  try {
    const store = Durable.makeMemoryStore()
    const payload = { id: "lost", cwd, prompt: "add the line `ran` to `log.txt`\nwait" }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")))).toBe("died")
    const resumed = await once(store, payload)
    if (resumed === "died" || Exit.isSuccess(resumed)) throw new Error(`expected a failure, got ${JSON.stringify(resumed)}`)
    const error = Cause.squash(resumed.cause) as Agent.AgentFailed
    expect(error._tag).toBe("AgentFailed")
    expect(error.reason).toBe("session_lost")
    expect(lines(join(cwd, "log.txt"))).toBe(1)
    // The loss is the step's recorded outcome: asking again gives the same answer.
    const again = await once(store, payload)
    expect(again !== "died" && Exit.isFailure(again) && (Cause.squash(again.cause) as Agent.AgentFailed).reason).toBe("session_lost")
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 60_000)
