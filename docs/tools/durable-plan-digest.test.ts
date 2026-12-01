import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultCompiler, linkModules } from "./check-snippets"

// The durable guide says which edits to a workflow stop an old run with
// PlanChanged. Each claim is run here: one project per version of the
// workflow, compiled by the compiler, and one engine store shared by the run
// that crashes and the run that resumes.
const compiler = defaultCompiler()
const tasks = `import { state } from "./state.js"
task A { effect call(x: string): string!never { state.ran.push("A"); return \`a(\${x})\` } }
task B {
  effect call(x: string): string!never {
    state.ran.push("B")
    if (state.crashing) { state.entered = true; return try never }
    return \`b(\${x})\`
  }
}
`
const versions: Record<string, string> = {
  base: "export workflow Post {\n  effect call(x: string) {\n    const a = try A(x)\n    return try B(a)\n  }\n}\n",
  branch: "export workflow Post {\n  effect call(x: string) {\n    const a = try A(x)\n    if (a.length > 100) { return try B(a) }\n    return a\n  }\n}\n",
  again: "export workflow Post {\n  effect call(x: string) {\n    const a = try A(x)\n    return try A(try B(a))\n  }\n}\n",
  swapped: "export workflow Post {\n  effect call(x: string) {\n    const b = try B(x)\n    return try A(b)\n  }\n}\n",
  added: "task C { effect call(x: string): string!never { return `c(${x})` } }\nexport workflow Post {\n  effect call(x: string) {\n    const a = try A(x)\n    return try C(try B(a))\n  }\n}\n"
}
const state = "export const state: { crashing: boolean, entered: boolean, ran: string[] } = ((globalThis as { planState?: never }).planState ??= { crashing: false, entered: false, ran: [] } as never)\n"
const driver = `import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { Durable } from "vibelang-runtime/experimental"
const load = async (version) => (await import(\`./\${version}/dist/flow.js\`)).Post
const resume = async (version) => {
  const store = Durable.makeMemoryStore()
  const engine = (Post) => Layer.provideMerge(Post.layer, Durable.layerStore(store))
  const base = await load("base")
  const state = Object.assign(globalThis.planState ??= {}, { crashing: true, entered: false, ran: [] })
  const fiber = Effect.runFork(Effect.provide(base("x"), engine(base)))
  while (!state.entered) await new Promise((wake) => setTimeout(wake, 5))
  await Effect.runPromise(Fiber.interrupt(fiber))
  Object.assign(state, { crashing: false, ran: [] })
  const next = await load(version)
  const exit = await Effect.runPromiseExit(Effect.provide(next("x"), engine(next)))
  return [version, { planChanged: Exit.isFailure(exit) && Cause.pretty(exit.cause).includes("plan_changed"), result: Exit.isSuccess(exit) ? exit.value : null, ran: state.ran }]
}
const out = []
for (const version of process.argv.slice(2)) out.push(await resume(version))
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
  for (const [name, workflow] of Object.entries(versions)) {
    const dir = join(root, name)
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(config))
    writeFileSync(join(dir, "src/state.ts"), state)
    writeFileSync(join(dir, "src/flow.vibe"), tasks + workflow)
    const built = Bun.spawnSync([compiler, "--pretty", "false", "-p", dir], { cwd: dir })
    if (built.exitCode !== 0) throw new Error(`${name} does not compile:\n${built.stdout.toString()}${built.stderr.toString()}`)
  }
  writeFileSync(join(root, "driver.mjs"), driver)
})
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }) })

test("a run that crashed in B resumes under each edit as the durable guide's plan section says", () => {
  const ran = Bun.spawnSync(["node", "driver.mjs", ...Object.keys(versions)], { cwd: root })
  expect(ran.stderr.toString()).toBe("")
  expect(JSON.parse(ran.stdout.toString())).toEqual({
    // Unchanged code: A's result is read from the journal and B, which the crash interrupted, runs again.
    base: { planChanged: false, result: "b(a(x))", ran: ["B"] },
    // B moved into a branch: same task list, so the resume proceeds and follows the new condition.
    branch: { planChanged: false, result: "a(x)", ran: [] },
    // A called a second time: same task list, so the resume proceeds.
    again: { planChanged: false, result: "a(b(a(x)))", ran: ["B", "A"] },
    // The first calls of A and B swapped: the list order changed.
    swapped: { planChanged: true, result: null, ran: [] },
    // A third task added.
    added: { planChanged: true, result: null, ran: [] }
  })
}, 60_000)
