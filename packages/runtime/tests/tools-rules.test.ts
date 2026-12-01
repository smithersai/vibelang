import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import { LanguageModel, Tool, Toolkit } from "effect/ai"
import { Workflow } from "effect/workflow"
import * as Agent from "../dist/experimental/Agent.js"
import * as Durable from "../dist/experimental/Durable.js"
import * as Memory from "../dist/experimental/Memory.js"
import * as Tools from "../dist/experimental/Tools.js"
import { callTool, list, record } from "./toolkit-call"

// Experimental.Tools (VIP-64), the parts tools.test.ts leaves out: which
// tools each toolkit holds, a failing test run, every language-server query,
// ripgrep behind the search service, and a direct call as a recorded step.

let dir = ""
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-tools-rules-"))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = <A, E>(effect: Effect.Effect<A, E, unknown>) =>
  Effect.runPromise(Effect.provide(effect, NodeServices.layer) as Effect.Effect<A, E>)
const names = (kit: Effect.Effect<{ readonly tools: Record<string, unknown> }, never, unknown>) =>
  run(Effect.map(kit, (made) => Object.keys(made.tools).sort()))

test("each toolkit holds the tools the VIP names, and there is no Tools.all", async () => {
  expect(await names(Tools.filesystem)).toEqual(["applyPatch", "edit", "glob", "grep", "ls", "read", "write"])
  expect(await names(Tools.shell)).toEqual(["bash", "test"])
  expect(await names(Tools.http)).toEqual(["fetch", "post"])
  expect(await names(Tools.web)).toEqual(["webfetch", "websearch"])
  expect(await names(Tools.lsp)).toEqual(["definition", "diagnostics", "hover", "references", "symbols"])
  expect("all" in Tools).toBe(false)
})

test("rule 10: readOnly holds exactly the tools whose capabilities are read actions", async () => {
  const reads = new Set<string>(["fs:read", "net:get"])
  const expected = Object.entries(Tools.capabilities)
    .filter(([, asks]) => asks.every((action) => reads.has(action)))
    .map(([name]) => name)
    .sort()
  expect(await names(Tools.readOnly)).toEqual(expected)
  for (const changing of ["write", "edit", "applyPatch", "bash", "test", "post"]) expect(expected).not.toContain(changing)
})

test("rule 2: a failing test run is a value: passed is false with the exit code and output", async () => {
  const failed = await run(Tools.test({ command: "echo 1 failed; exit 3" }))
  expect(failed.passed).toBe(false)
  expect(failed.exitCode).toBe(3)
  expect(failed.stdout).toContain("1 failed")
  const hung = await run(Tools.test({ command: "sleep 5", timeoutMs: 200 }))
  expect(hung.passed).toBe(false)
  expect(hung.timedOut).toBe(true)
})

test("every language-server query reaches the installed service with a resolved path", async () => {
  const asked: Array<string> = []
  const at = (kind: string) => (position: { readonly path: string; readonly line: number; readonly character: number }) => {
    asked.push(`${kind}:${position.path}:${position.line}:${position.character}`)
    return Effect.succeed([{ path: position.path, line: position.line + 1, character: 1 }])
  }
  const server = Tools.layerLanguageServer({
    definition: at("definition"),
    references: at("references"),
    hover: (position) => Effect.succeed(`type of ${position.path}:${position.line}`),
    diagnostics: (path) => Effect.succeed([{ path, line: 2, character: 3, severity: "error" as const, message: "bad" }]),
    symbols: (path) => Effect.succeed([{ name: "f", kind: "function", path, line: 1, character: 1 }])
  })
  const file = join(dir, "a.ts")
  const position = { path: file, line: 4, character: 2 }
  const result = await run(Effect.provide(
    Effect.all({
      definition: Tools.definition(position),
      references: Tools.references(position),
      hover: Tools.hover(position),
      diagnostics: Tools.diagnostics({ path: file })
    }),
    server
  ))
  expect(asked).toEqual([`definition:${file}:4:2`, `references:${file}:4:2`])
  expect(JSON.stringify(result.definition)).toContain(`"line":5`)
  expect(JSON.stringify(result.references)).toContain(file)
  expect(JSON.stringify(result.hover)).toContain(`type of ${file}:4`)
  expect(JSON.stringify(result.diagnostics)).toContain("bad")
})

test("rule 9: the native search runs rg through the spawner, bounds its matches and says so", async () => {
  // A stand-in `rg` that prints ripgrep's JSON lines and its own arguments,
  // so the test reads what the layer asked for and how it read the answer.
  const bin = join(dir, "bin")
  mkdirSync(bin, { recursive: true })
  const lines = [
    { type: "begin", data: { path: { text: "./src/a.ts" } } },
    { type: "match", data: { path: { text: "./src/a.ts" }, line_number: 3, lines: { text: "// TODO one\n" } } },
    { type: "match", data: { path: { text: "./src/a.ts" }, line_number: 9, lines: { text: "// TODO two\r\n" } } },
    { type: "begin", data: { path: { text: "./src/b.ts" } } },
    { type: "match", data: { path: { text: "./src/b.ts" }, line_number: 1, lines: { text: "TODO three\n" } } }
  ]
  writeFileSync(join(bin, "rg"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${dir}/rg-args"\npwd > "${dir}/rg-cwd"\ncat <<'JSON'\n${lines.map((line) => JSON.stringify(line)).join("\n")}\nnot json\nJSON\n`)
  chmodSync(join(bin, "rg"), 0o755)
  const root = join(dir, "repo")
  mkdirSync(root, { recursive: true })
  const previous = process.env.PATH
  process.env.PATH = `${bin}:${previous}`
  try {
    const search = (maxMatches?: number) =>
      run(Effect.provide(
        Tools.grep({ pattern: "TODO", root, ignoreCase: true, glob: "*.ts", ...(maxMatches === undefined ? {} : { maxMatches }) }),
        Tools.layerNativeSearch
      ))
    const all = await search()
    expect(all.matches).toEqual([
      { path: "src/a.ts", line: 3, text: "// TODO one" },
      { path: "src/a.ts", line: 9, text: "// TODO two" },
      { path: "src/b.ts", line: 1, text: "TODO three" }
    ])
    expect(all.filesSearched).toBe(2)
    expect(all.truncated).toBe(false)
    const args = await Bun.file(join(dir, "rg-args")).text()
    expect(args).toContain("--json --no-config")
    expect(args).toContain("-i --glob *.ts --glob !node_modules")
    expect(args.trim().endsWith("-e TODO .")).toBe(true)
    expect((await Bun.file(join(dir, "rg-cwd")).text()).trim().endsWith("/repo")).toBe(true)
    const capped = await search(2)
    expect(capped.matches.length).toBe(2)
    expect(capped.truncated).toBe(true)
  } finally {
    process.env.PATH = previous
  }
})

// Rule 11. The task writes a file with a direct call, then dies; the resumed
// run reads the recorded result and does not write again.
const Step = Durable.task("test#ToolsStep", { payload: { id: Schema.String }, success: Schema.String, error: Schema.Unknown })
const Flow = Workflow.make("test#ToolsFlow", {
  payload: { id: Schema.String },
  success: Schema.String,
  error: Schema.Unknown,
  idempotencyKey: ({ id }) => id
})

const flowLayer = (store: Durable.Store, counter: string, died?: Deferred.Deferred<void>) =>
  Flow.toLayer(({ id }) => Step({ id })).pipe(
    Layer.provide(Step.toLayer(() =>
      Effect.gen(function*() {
        const first = yield* Tools.bash({ command: `echo run >> ${counter}; wc -l < ${counter}` })
        if (died !== undefined) yield* Effect.andThen(Deferred.succeed(died, void 0), Effect.never)
        const second = yield* Tools.bash({ command: `wc -l < ${counter}` })
        return `${first.stdout.trim()},${second.stdout.trim()}`
      })
    )),
    Layer.provideMerge(Durable.layerStore(store)),
    Layer.provide(NodeServices.layer)
  )

const once = (store: Durable.Store, counter: string, dies: boolean) =>
  Effect.runPromise(Effect.gen(function*() {
    const died = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute({ id: "run" }).pipe(
      Effect.provide(flowLayer(store, counter, dies ? died : undefined))
    )))
    if (!dies) return yield* Fiber.join(fiber)
    yield* Deferred.await(died)
    yield* Fiber.interrupt(fiber)
    return "died"
  }).pipe(Effect.timeout(Duration.seconds(30))))

test("rule 11: inside a task a direct call is a recorded step, and outside one it is live", async () => {
  const counter = join(dir, "counter.txt")
  const store = Durable.makeMemoryStore()
  expect(await once(store, counter, true)).toBe("died")
  // The first command appended one line. Had the resumed run repeated it,
  // the file would hold two.
  expect(await once(store, counter, false)).toEqual(Exit.succeed("1,1"))
  const live = join(dir, "live.txt")
  const twice = Effect.andThen(
    Tools.bash({ command: `echo run >> ${live}; wc -l < ${live}` }),
    Tools.bash({ command: `echo run >> ${live}; wc -l < ${live}` })
  )
  expect((await run(twice)).stdout.trim()).toBe("2")
})

// Rule 12: a custom tool is Effect's, and joins the standard set.
const Shout = Tool.make("shout", { parameters: Schema.Struct({ text: Schema.String }), success: Schema.String })
const Custom = Toolkit.make(Shout)
const custom = Custom.pipe(Effect.provide(Custom.toLayer({ shout: ({ text }) => Effect.succeed(text.toUpperCase()) })))

test("rule 12: Tools.merge joins a custom toolkit and a memory toolkit to the standard set, each call reaching its own handler", async () => {
  const file = join(dir, "merged.txt")
  writeFileSync(file, "from disk")
  const store = Memory.makeMemoryStore()
  const result = await run(Effect.gen(function*() {
    const kit = yield* Tools.merge(Tools.readOnly, custom, Memory.tools("agent-reviewer"))
    const last = (name: string, params: unknown) => Effect.map(callTool(kit, name, params), (outcome) => outcome.result)
    yield* last("remember", { key: "style", text: "prefer early returns" })
    return {
      names: Object.keys(kit.tools).sort(),
      read: record(yield* last("read", { path: file }))["content"],
      shout: yield* last("shout", { text: "hi" }),
      recall: list(yield* last("recall", { query: "returns" })).map((row) => record(row)["text"])
    }
  }).pipe(Effect.provide(Memory.layerStore(store))))
  expect(result.names).toEqual([...(await names(Tools.readOnly)), "recall", "remember", "shout"].sort())
  expect(result.read).toBe("from disk")
  expect(result.shout).toBe("HI")
  expect(result.recall).toEqual(["prefer early returns"])
})

test("rule 12: two toolkits that both name a tool do not merge", async () => {
  const exit = await Effect.runPromiseExit(Effect.provide(Tools.merge(Tools.filesystem, Tools.readOnly), NodeServices.layer) as Effect.Effect<unknown, Tools.ToolError>)
  expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("invalid_input")
  expect(JSON.stringify(exit)).toContain("read")
})

test("rule 12: a tool named __proto__ is merged like any other, and its call reaches its handler", async () => {
  const Proto = Tool.make("__proto__", { parameters: Schema.Struct({ text: Schema.String }), success: Schema.String })
  // The toolkit an MCP server or a hand-built object can give: the tool is an
  // own enumerable entry of `tools`.
  const tools: Record<string, Tool.Any> = Object.defineProperty({}, "__proto__", { value: Proto, enumerable: true, writable: true, configurable: true })
  const calls: Array<string> = []
  const odd = {
    tools,
    handle: (name: string) =>
      Effect.sync(() => {
        calls.push(name)
        return Stream.empty
      })
  }
  const kit = await run(Tools.merge(custom, odd))
  expect(Object.keys(kit.tools).sort()).toEqual(["__proto__", "shout"])
  expect(Object.entries(kit.tools).find(([name]) => name === "__proto__")?.[1]).toBe(Proto)
  await run(kit.handle("__proto__", { text: "hi" }))
  expect(calls).toEqual(["__proto__"])
})

test("rule 12: a merged toolkit refuses a name no toolkit declared, and no handler is called", async () => {
  const calls: Array<string> = []
  const counting = {
    tools: { shout: Shout },
    handle: (name: string) =>
      Effect.sync(() => {
        calls.push(name)
        return Stream.empty
      })
  }
  const kit = await run(Tools.merge(counting))
  // The misspelling is not in the kit's type; a model's tool call is a string.
  const named: string = "shuot"
  const exit = await Effect.runPromiseExit(
    (kit.handle as (name: string, params: unknown) => ReturnType<typeof counting.handle>)(named, { text: "hi" })
  )
  expect(calls).toEqual([])
  expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("ToolNotFoundError")
  expect(JSON.stringify(exit)).toContain("shuot")
})

test("an agent run takes a merged toolkit", async () => {
  const model = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () =>
      Effect.succeed([
        { type: "text", text: "```cell\nconst loud = await tools.shout({ text: \"ok\" })\nconst listed = await tools.ls({ path: " + JSON.stringify(dir) + " })\ndone({ loud, entries: listed.entries.length > 0 })\n```" },
        { type: "finish", reason: "stop", usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }
      ]),
    streamText: () => Stream.empty
  }))
  const result = await run(Effect.provide(
    Agent.run({ prompt: "Shout", output: Schema.Struct({ loud: Schema.String, entries: Schema.Boolean }), tools: Tools.merge(Tools.readOnly, custom) }),
    model
  ))
  expect(result.output).toEqual({ loud: "OK", entries: true })
})
