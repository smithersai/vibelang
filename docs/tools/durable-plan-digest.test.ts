import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultCompiler, linkModules } from "./check-snippets"

// The durable guide says which edits to a workflow stop an old run with
// PlanChanged. Each row of its table is run here: one project per version of
// the workflow, compiled by the compiler, and one engine store shared by the
// run that crashes in B and the run that resumes under the edited code.
const compiler = defaultCompiler()
// Each task records the argument it really ran with. b holds extra members of task B.
const tasks = (b = "") => `import { state } from "./state.js"
task A { effect call(x: string): string!never { state.ran.push(\`A(\${x})\`); return \`a(\${x})\` } }
task B {
  ${b}
  effect call(x: string): string!never {
    state.ran.push(\`B(\${x})\`)
    if (state.crashing) { state.entered = true; return try never }
    return \`b(\${x})\`
  }
}
task C { effect call(x: string): string!never { state.ran.push(\`C(\${x})\`); return \`c(\${x})\` } }
`
const flow = (...body: string[]) => `export workflow Post {\n  effect call(x: string) {\n${body.map(line => `    ${line}\n`).join("")}  }\n}\n`
type Version = { from: string; source: string }
const versions: Record<string, Version> = {
  // Two tasks, A then B.
  base: { from: "base", source: tasks() + flow("const a = try A(x)", "return try B(a)") },
  branch: { from: "base", source: tasks() + flow("const a = try A(x)", "if (a.length > 100) { return try B(a) }", "return a") },
  again: { from: "base", source: tasks() + flow("const a = try A(x)", "return try A(try B(a))") },
  swapped: { from: "base", source: tasks() + flow("const b = try B(x)", "return try A(b)") },
  added: { from: "base", source: tasks() + flow("const a = try A(x)", "return try C(try B(a))") },
  removed: { from: "base", source: tasks() + flow("return try B(x)") },
  tier: { from: "base", source: tasks('static readonly tier = "irreversible"\n  static readonly idempotencyKey = (x: string) => x') + flow("const a = try A(x)", "return try B(a)") },
  capabilities: { from: "base", source: tasks('static readonly capabilities = ["fs:read:/workspace/**"]') + flow("const a = try A(x)", "return try B(a)") },
  key: { from: "base", source: tasks('static readonly key = "billing/B"') + flow("const a = try A(x)", "return try B(a)") },
  // The argument of B, the step the crash interrupted, changed.
  pendingArgument: { from: "base", source: tasks() + flow("const a = try A(x)", 'return try B(a + "!")') },
  // The argument of A, a step the journal finished, changed.
  finishedArgument: { from: "base", source: tasks() + flow('const a = try A(x + "?")', "return try B(a)") },
  // Three tasks, A, B then C.
  three: { from: "three", source: tasks() + flow("const a = try A(x)", "const b = try B(a)", "return try C(b)") },
  // One more call of C, placed between A and B: the list becomes A, C, B.
  inserted: { from: "three", source: tasks() + flow("const a = try A(x)", "const c = try C(a)", "const b = try B(c)", "return try C(b)") },
  // A workflow that never enters B: the driver must give up on it, not wait forever.
  neverB: { from: "neverB", source: tasks() + flow("return try A(x)") }
}
const state = "export const state: { crashing: boolean, entered: boolean, ran: string[] } = ((globalThis as { planState?: never }).planState ??= { crashing: false, entered: false, ran: [] } as never)\n"
const driver = `import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { Durable } from "vibelang-runtime/experimental"
const load = async (version) => (await import(\`./\${version}/dist/flow.js\`)).Post
const resume = async (version, from) => {
  const store = Durable.makeMemoryStore()
  const engine = (Post) => Layer.provideMerge(Post.layer, Durable.layerStore(store))
  const base = await load(from)
  const state = Object.assign(globalThis.planState ??= {}, { crashing: true, entered: false, ran: [] })
  const fiber = Effect.runFork(Effect.provide(base("x"), engine(base)))
  const deadline = Date.now() + 5000
  while (!state.entered) {
    if (Date.now() > deadline) {
      console.error(\`\${from} did not enter B within 5 s\`)
      process.exit(3)
    }
    await new Promise((wake) => setTimeout(wake, 5))
  }
  await Effect.runPromise(Fiber.interrupt(fiber))
  Object.assign(state, { crashing: false, ran: [] })
  const next = await load(version)
  const exit = await Effect.runPromiseExit(Effect.provide(next("x"), engine(next)))
  return [version, { planChanged: Exit.isFailure(exit) && Cause.pretty(exit.cause).includes("plan_changed"), result: Exit.isSuccess(exit) ? exit.value : null, ran: state.ran }]
}
const out = []
for (const pair of process.argv.slice(2)) out.push(await resume(...pair.split(":")))
console.log(JSON.stringify(Object.fromEntries(out)))
`

let root = ""
beforeAll(() => {
  if (!existsSync(compiler)) throw new Error(`No compiler at ${compiler}: build typescript/built/local/tsc or set VIBELANG_BINARY`)
  root = mkdtempSync(join(tmpdir(), "durable-plan-digest-"))
  linkModules(root)
  const config = {
    compilerOptions: { strict: true, module: "NodeNext", target: "ES2022", rootDir: "src", outDir: "dist", skipLibCheck: true, types: [], noEmitOnError: true },
    include: ["src/**/*.vibe", "src/**/*.ts"], vibe: { experimental: ["builtins"] }
  }
  for (const [name, version] of Object.entries(versions)) {
    const dir = join(root, name)
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(config))
    writeFileSync(join(dir, "src/state.ts"), state)
    writeFileSync(join(dir, "src/flow.vibe"), version.source)
    const built = Bun.spawnSync([compiler, "--pretty", "false", "-p", dir], { cwd: dir, timeout: 60_000 })
    if (built.exitCode !== 0) throw new Error(`${name} does not compile (exit ${built.exitCode}):\n${built.stdout.toString()}${built.stderr.toString()}`)
  }
  writeFileSync(join(root, "driver.mjs"), driver)
}, 120_000)
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }) })

// Runs the driver under a deadline that the parent enforces, and reports how
// the child ended before anything reads its output.
const drive = (names: string[]) => {
  const ran = Bun.spawnSync(["node", "driver.mjs", ...names.map(name => `${name}:${versions[name]!.from}`)], { cwd: root, timeout: 30_000, killSignal: "SIGKILL" })
  return { exitCode: ran.exitCode, timedOut: ran.exitedDueToTimeout === true, stderr: ran.stderr.toString(), stdout: ran.stdout.toString() }
}
const stopped = { planChanged: true, result: null, ran: [] }

test("a run that crashed in B resumes under each edit as the durable guide's plan table says", () => {
  const ran = drive(Object.keys(versions).filter(name => name !== "neverB"))
  expect({ ...ran, stdout: "" }).toEqual({ exitCode: 0, timedOut: false, stderr: "", stdout: "" })
  expect(JSON.parse(ran.stdout)).toEqual({
    // Unchanged code: A's result is read from the journal and B, which the crash interrupted, runs again.
    base: { planChanged: false, result: "b(a(x))", ran: ["B(a(x))"] },
    // Row "Add or remove a task, or change a task's tier, capabilities or key".
    added: stopped,
    removed: stopped,
    tier: stopped,
    capabilities: stopped,
    key: stopped,
    // Row "Change the order in which the body first names its tasks".
    swapped: stopped,
    // One more call of C, placed before B's first call: the list A, B, C becomes A, C, B.
    inserted: stopped,
    // Row "Move a call into a condition": same list, so the resume proceeds and follows the new condition.
    branch: { planChanged: false, result: "a(x)", ran: [] },
    // Row "Call a task one more time": A's second call comes after every first call, so the list is the same.
    again: { planChanged: false, result: "a(b(a(x)))", ran: ["B(a(x))", "A(b(a(x)))"] },
    // Row "Change the arguments of a call", for the step that had not finished: it runs with the new argument.
    pendingArgument: { planChanged: false, result: "b(a(x)!)", ran: ["B(a(x)!)"] },
    // The same row, for a step that had finished: the journal holds A's result for the old argument only, so A runs again.
    finishedArgument: { planChanged: false, result: "b(a(x?))", ran: ["A(x?)", "B(a(x?))"] },
    three: { planChanged: false, result: "c(b(a(x)))", ran: ["B(a(x))", "C(b(a(x)))"] }
  })
}, 60_000)

test("the driver gives up on a workflow that never enters B and says so", () => {
  const ran = drive(["neverB"])
  expect(ran).toEqual({ exitCode: 3, timedOut: false, stderr: "neverB did not enter B within 5 s\n", stdout: "" })
}, 60_000)
