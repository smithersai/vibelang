import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Workflow } from "effect/workflow"
import { Agent, Durable } from "vibelang-runtime/experimental"

// VIP-63 rule 8: a CLI session is one step. Inside a task a finished session
// is recorded, so a resumed run reads its result and starts no CLI. A session
// a crash cut short is loaded again where the CLI's protocol can, and is
// reported as lost where it cannot: the step never starts a second session
// on its own. The CLI is the real process fixtures/acp-agent.mjs.

const agent = fileURLToPath(new URL("./fixtures/acp-agent.mjs", import.meta.url))
// `sessions` names where a CLI that can load a session again keeps them.
// `<sessions>/drop`, while it exists, makes that CLI exit when it is asked to load one.
const profilesOf = (sessions?: string) =>
  Agent.layerCli({
    coder: {
      command: process.execPath,
      args: [agent],
      ...(sessions === undefined ? {} : { env: { ACP_AGENT_SESSIONS: sessions, ACP_AGENT_LOAD_FAULT: join(sessions, "drop") } })
    }
  })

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

const flowLayer = (store: Durable.Store, after?: Deferred.Deferred<void>, sessions?: string, profiles = profilesOf(sessions)) =>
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
const once = (
  store: Durable.Store,
  payload: { readonly id: string; readonly cwd: string; readonly prompt: string },
  until?: "after-session" | (() => boolean),
  sessions?: string,
  profiles?: ReturnType<typeof profilesOf>
) =>
  Effect.runPromise(Effect.gen(function*() {
    const after = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute(payload).pipe(
      Effect.provide(flowLayer(store, until === "after-session" ? after : undefined, sessions, profiles))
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

test("rule 8: a finished session replays its recorded result on a host that no longer has the profile", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  try {
    const store = Durable.makeMemoryStore()
    const payload = { id: "moved", cwd, prompt: "add the line `ran` to `log.txt`\nsay `fixed`" }
    expect(await once(store, payload, "after-session")).toBe("died")
    // The resumed host configures no `coder` profile: nothing is started, so none is needed.
    expect(await once(store, payload, undefined, undefined, Agent.layerCli({}))).toEqual(
      Exit.succeed({ summary: "fixedDone.", changed: ["log.txt"] })
    )
    expect(lines(join(cwd, "log.txt"))).toBe(1)
    // A call that has to start a CLI still says the profile is unknown.
    const unknown = await once(store, { ...payload, id: "moved-fresh" }, undefined, undefined, Agent.layerCli({}))
    expect(unknown !== "died" && Exit.isFailure(unknown) && (Cause.squash(unknown.cause) as Agent.AgentFailed).reason).toBe("profile_unknown")
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: a session a crash cut short, of a CLI that cannot load a session, is reported as lost and is not run again", async () => {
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

test("rule 8: a CLI that can load its session finishes the session a crash cut short, and starts no second one", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const store = Durable.makeMemoryStore()
    const payload = { id: "resumed", cwd, prompt: "add the line `ran` to `log.txt`\nwait\nwrite `done.txt` `yes`\nsay `fixed`" }
    // The first process dies while the CLI is in the middle of its turn.
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    expect(existsSync(join(cwd, "done.txt"))).toBe(false)
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    expect(log()).toHaveLength(1)
    const made = log()[0]!.replace(/^new /, "")
    // The resumed run loads that session and the CLI goes on from where it stopped.
    expect(await once(store, payload, undefined, sessions)).toEqual(
      Exit.succeed({ summary: "fixedDone.", changed: ["done.txt", "log.txt"] })
    )
    expect(log()).toEqual([`new ${made}`, `load ${made}`])
    // The work before the crash was not done a second time.
    expect(lines(join(cwd, "log.txt"))).toBe(1)
    // The finished session is recorded: a later run starts no CLI at all.
    expect(await once(store, payload, undefined, sessions)).toEqual(
      Exit.succeed({ summary: "fixedDone.", changed: ["done.txt", "log.txt"] })
    )
    expect(log()).toHaveLength(2)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: a session the CLI no longer has is reported as lost, and no second session is started", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const store = Durable.makeMemoryStore()
    const payload = { id: "forgotten", cwd, prompt: "add the line `ran` to `log.txt`\nwait" }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    const made = log()[0]!.replace(/^new /, "")
    rmSync(join(sessions, `${made}.json`))
    const resumed = await once(store, payload, undefined, sessions)
    if (resumed === "died" || Exit.isSuccess(resumed)) throw new Error(`expected a failure, got ${JSON.stringify(resumed)}`)
    expect((Cause.squash(resumed.cause) as Agent.AgentFailed).reason).toBe("session_lost")
    expect(log()).toEqual([`new ${made}`])
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: a connection that closes while the session loads is a CLI failure, not a lost session", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    const prompt = "add the line `ran` to `log.txt`\nwait\nwrite `done.txt` `yes`\nsay `fixed`"
    // The first process dies mid-turn; the second meets a CLI whose process
    // ends while it loads the session.
    const store = Durable.makeMemoryStore()
    const payload = { id: "dropped", cwd, prompt }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    const made = log()[0]!.replace(/^new /, "")
    writeFileSync(join(sessions, "drop"), "")
    const dropped = await once(store, payload, undefined, sessions)
    if (dropped === "died" || Exit.isSuccess(dropped)) throw new Error(`expected a failure, got ${JSON.stringify(dropped)}`)
    const error = Cause.squash(dropped.cause) as Agent.AgentFailed
    expect(error.reason).toBe("cli_failed")
    expect(error.message).toBe("The coder CLI's session broke: session/load ended closed.")
    // The CLI still has the session, and no second one was started.
    expect(existsSync(join(sessions, `${made}.json`))).toBe(true)
    expect(log()).toEqual([`new ${made}`])
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: an internal error from session/load is a CLI failure, and the same session loads once the CLI recovers", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    const store = Durable.makeMemoryStore()
    const payload = { id: "errored", cwd, prompt: "add the line `ran` to `log.txt`\nwait\nwrite `done.txt` `yes`\nsay `fixed`" }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    const made = log()[0]!.replace(/^new /, "")
    // The CLI still has the session and answers the load with -32603.
    writeFileSync(join(sessions, "drop"), "error")
    const errored = await once(store, payload, undefined, sessions)
    if (errored === "died" || Exit.isSuccess(errored)) throw new Error(`expected a failure, got ${JSON.stringify(errored)}`)
    const error = Cause.squash(errored.cause) as Agent.AgentFailed
    expect(error.reason).toBe("cli_failed")
    expect(error.message).toBe("The coder CLI's session broke: session/load ended remote (-32603).")
    expect(log()).toEqual([`new ${made}`])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)

// A process that meets the failed load and dies before its task ends, as one
// under a supervisor that restarts it does: the task is asked again.
const failures: Array<string> = []
const dyingLayer = (store: Durable.Store, failed: Deferred.Deferred<void>, sessions: string, profiles = profilesOf(sessions)) =>
  Flow.toLayer(({ cwd, prompt }) => Fix({ cwd, prompt })).pipe(
    Layer.provide(Fix.toLayer(({ cwd, prompt }) =>
      Agent.cli("coder", { cwd, prompt }).pipe(
        Effect.tapError((error) =>
          Effect.andThen(Effect.sync(() => void failures.push(error.reason)), Effect.andThen(Deferred.succeed(failed, void 0), Effect.never))
        )
      )
    )),
    Layer.provide(profiles),
    Layer.provideMerge(Durable.layerStore(store)),
    Layer.provide(NodeServices.layer)
  )

test("rule 8: a load that failed with an internal error is tried again by a later run, and loads the same session id", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    const store = Durable.makeMemoryStore()
    const payload = { id: "recovers", cwd, prompt: "add the line `ran` to `log.txt`\nwait\nwrite `done.txt` `yes`\nsay `fixed`" }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    const made = log()[0]!.replace(/^new /, "")
    // The second process meets a CLI that answers the load with -32603, and dies.
    writeFileSync(join(sessions, "drop"), "error")
    failures.length = 0
    await Effect.runPromise(Effect.gen(function*() {
      const failed = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute(payload).pipe(Effect.provide(dyingLayer(store, failed, sessions)))))
      yield* Deferred.await(failed)
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.timeout(Duration.seconds(30))))
    expect(failures).toEqual(["cli_failed"])
    expect(log()).toEqual([`new ${made}`])
    // The CLI recovers. The third process loads the session the first made.
    rmSync(join(sessions, "drop"))
    expect(await once(store, payload, undefined, sessions)).toEqual(
      Exit.succeed({ summary: "fixedDone.", changed: ["done.txt", "log.txt"] })
    )
    expect(log()).toEqual([`new ${made}`, `load ${made}`])
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)

test("rule 8: a load that timed out is tried again by a later run, and loads the same session id", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "vibelang-cli-durable-"))
  const sessions = mkdtempSync(join(tmpdir(), "vibelang-cli-sessions-"))
  try {
    const log = () => readFileSync(join(sessions, "log"), "utf8").trim().split("\n")
    const store = Durable.makeMemoryStore()
    const payload = { id: "slow", cwd, prompt: "add the line `ran` to `log.txt`\nwait\nwrite `done.txt` `yes`\nsay `fixed`" }
    expect(await once(store, payload, () => existsSync(join(cwd, "log.txt")), sessions)).toBe("died")
    const made = log()[0]!.replace(/^new /, "")
    // The second process meets a CLI that answers slower than the profile allows, and dies.
    const slow = Agent.layerCli({
      coder: { command: process.execPath, args: [agent], startMs: 200, env: { ACP_AGENT_SESSIONS: sessions, ACP_AGENT_DELAY_MS: "2000" } }
    })
    failures.length = 0
    await Effect.runPromise(Effect.gen(function*() {
      const failed = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute(payload).pipe(Effect.provide(dyingLayer(store, failed, sessions, slow)))))
      yield* Deferred.await(failed)
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.timeout(Duration.seconds(30))))
    // The caller is told what it was told before: the CLI was not there in time.
    expect(failures).toEqual(["cli_unavailable"])
    expect(log()).toEqual([`new ${made}`])
    // The CLI recovers. The third process loads the session the first made.
    expect(await once(store, payload, undefined, sessions)).toEqual(
      Exit.succeed({ summary: "fixedDone.", changed: ["done.txt", "log.txt"] })
    )
    expect(log()).toEqual([`new ${made}`, `load ${made}`])
    expect(lines(join(cwd, "log.txt"))).toBe(1)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
    rmSync(sessions, { recursive: true, force: true })
  }
}, 60_000)
