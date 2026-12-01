import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Workflow } from "effect/workflow"
import * as fc from "fast-check"
import { Agent, Durable } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-63 rules 7 and 8, `Agent.cli`), against the real process
// fixtures/acp-agent.mjs.
//
// 1. `changed` is every file that differs between the moment before the CLI
//    was started and the end of its turn. The generated case chooses the
//    files already in `cwd`, the file the CLI writes while it makes its
//    session (a new one or one of the caller's), what its turn then writes,
//    appends and deletes, and whether the CLI can load a session again.
// 2. A call that finished is a recorded step: a run resumed on another host
//    replays its result and starts no CLI, whichever profiles that host has.
//    The generated case chooses the profile's name, the turn, and the
//    resuming host's profiles (none, others, the same name over a binary
//    that does not exist).
//
// Review findings covered: CLI startup writes disappear from `changed`; a
// finished CLI call can replay as `profile_unknown`.

const seed = 0x70f0227
const agent = fileURLToPath(new URL("./fixtures/acp-agent.mjs", import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), "p0-fuzz-agent-cli-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let cases = 0
const fresh = (kind: string): string => {
  const directory = join(scratch, `${kind}-${++cases}`)
  mkdirSync(directory)
  return directory
}

const file = fc.constantFrom("a.txt", "b.txt", "setup.txt", "src/c.ts")
const instruction = fc.oneof(
  fc.record({ kind: fc.constant("write" as const), file, text: fc.constantFrom("x", "set up", "") }),
  fc.record({ kind: fc.constant("add" as const), file, text: fc.constantFrom("line", "set up") }),
  fc.record({ kind: fc.constant("delete" as const), file })
)
type Instruction = typeof instruction extends fc.Arbitrary<infer A> ? A : never
const line = (step: Instruction): string =>
  step.kind === "write"
    ? `write \`${step.file}\` \`${step.text}\``
    : step.kind === "add"
    ? `add the line \`${step.text}\` to \`${step.file}\``
    : `delete \`${step.file}\``

const startup = fc.record({
  files: fc.dictionary(file, fc.constantFrom("x\n", "set up\n", "longer text\n"), { maxKeys: 3 }),
  setup: fc.option(file, { nil: undefined }),
  turn: fc.array(instruction, { maxLength: 3 }),
  resumable: fc.boolean()
})

test("P0 fuzz: changed names every file that differs from before the CLI started, startup writes included", async () => {
  await fc.assert(
    fc.asyncProperty(startup, async ({ files, setup, turn, resumable }) => {
      const cwd = fresh("cwd")
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(dirname(join(cwd, name)), { recursive: true })
        writeFileSync(join(cwd, name), content)
      }
      // The fixture writes its setup file without making the directory.
      if (setup !== undefined) mkdirSync(dirname(join(cwd, setup)), { recursive: true })
      // A touched file's modification time must differ from the one it had before the CLI started.
      await new Promise((resolve) => setTimeout(resolve, 3))
      const env = {
        ...(setup === undefined ? {} : { ACP_AGENT_SETUP_FILE: setup }),
        ...(resumable ? { ACP_AGENT_SESSIONS: fresh("sessions") } : {})
      }
      const exit = await Effect.runPromiseExit(Effect.provide(
        Agent.cli("coder", { cwd, prompt: [...turn.map(line), "say `ok`"].join("\n") }),
        Layer.mergeAll(NodeServices.layer, Agent.layerCli({ coder: { command: process.execPath, args: [agent], env } }))
      ))
      const touched = new Set([...(setup === undefined ? [] : [setup]), ...turn.map((step) => step.file)])
      const expected = [...touched].filter((name) => name in files || existsSync(join(cwd, name))).sort()
      expect(Exit.isSuccess(exit) ? [...exit.value.changed].sort() : String(exit)).toEqual(expected)
    }),
    { seed, numRuns: 200 }
  )
}, 300_000)

const Result = Schema.Struct({ summary: Schema.String, changed: Schema.Array(Schema.String) })
const names = ["coder", "reviewer", "constructor"] as const
const Fix = Durable.task("p0-fuzz-agent-cli#Fix", {
  payload: { profile: Schema.String, cwd: Schema.String, prompt: Schema.String },
  success: Result,
  error: Agent.AgentFailed
})
const Flow = Workflow.make("p0-fuzz-agent-cli#Flow", {
  payload: { id: Schema.String, profile: Schema.String, cwd: Schema.String, prompt: Schema.String },
  success: Result,
  error: Agent.AgentFailed,
  idempotencyKey: ({ id }) => id
})
type Payload = { readonly id: string; readonly profile: string; readonly cwd: string; readonly prompt: string }

// One process over `store`. With `dies`, it is killed after the session finished and before the task did.
const once = (store: Durable.Store, payload: Payload, profiles: Parameters<typeof Agent.layerCli>[0], dies: boolean) =>
  Effect.runPromise(Effect.gen(function*() {
    const after = yield* Deferred.make<void>()
    const layer = Flow.toLayer(({ profile, cwd, prompt }) => Fix({ profile, cwd, prompt })).pipe(
      Layer.provide(Fix.toLayer(({ profile, cwd, prompt }) =>
        Effect.gen(function*() {
          const result = yield* Agent.cli(profile, { cwd, prompt })
          if (dies) yield* Effect.andThen(Deferred.succeed(after, void 0), Effect.never)
          return result
        })
      )),
      Layer.provide(Agent.layerCli(profiles)),
      Layer.provideMerge(Durable.layerStore(store)),
      Layer.provide(NodeServices.layer)
    )
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute(payload).pipe(Effect.provide(layer))))
    if (!dies) return yield* Fiber.join(fiber)
    yield* Deferred.await(after)
    yield* Fiber.interrupt(fiber)
    return "died" as const
  }).pipe(Effect.timeout(Duration.seconds(30))))

const replay = fc.record({
  profile: fc.constantFrom(...names),
  said: fc.constantFrom("fixed", "", "two words"),
  wrote: fc.option(fc.constantFrom("a.txt", "src/c.ts"), { nil: undefined }),
  host: fc.constantFrom("no profiles" as const, "other profiles" as const, "the name over a missing binary" as const, "the same profile" as const)
})

test("P0 fuzz: a finished Agent.cli call replays its recorded result on any host, and starts no second session", async () => {
  await fc.assert(
    fc.asyncProperty(replay, async ({ profile, said, wrote, host }) => {
      const cwd = fresh("cwd")
      const real = { command: process.execPath, args: [agent] }
      const prompt = ["add the line `ran` to `log.txt`", ...(wrote === undefined ? [] : [`write \`${wrote}\` \`x\``]), `say \`${said}\``].join("\n")
      const payload = { id: `case-${cases}`, profile, cwd, prompt }
      const store = Durable.makeMemoryStore()
      expect(await once(store, payload, { [profile]: real }, true)).toBe("died")
      const missing = { command: join(scratch, "no-such-cli-binary") }
      const later = host === "no profiles"
        ? {}
        : host === "other profiles"
        ? Object.fromEntries(names.filter((name) => name !== profile).map((name) => [name, missing]))
        : host === "the name over a missing binary"
        ? { [profile]: missing }
        : { [profile]: real }
      const resumed = await once(store, payload, later, false)
      expect(resumed === "died" || Exit.isFailure(resumed) ? String(resumed) : resumed.value).toEqual({
        summary: `${said}Done.`,
        changed: ["log.txt", ...(wrote === undefined ? [] : [wrote])].sort()
      })
      // A second session would have added a second line.
      expect(readFileSync(join(cwd, "log.txt"), "utf8")).toBe("ran\n")
    }),
    { seed, numRuns: 200 }
  )
}, 300_000)
