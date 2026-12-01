import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultCompiler, extract, linkModules } from "./check-snippets"

const repo = join(import.meta.dir, "../..")
const features = join(repo, "docs/user/src/vibelang-features")
const page = (name: string) => readFileSync(join(features, name), "utf8")
const guide = page("122-durable-workflows.md")
const blocks = extract(guide).filter(block => block.language === "vibe")
const blockWith = (text: string) => blocks.find(block => block.source.includes(text))!

test("the worked workflow's driver waits only on the review, which stays open until it answers", () => {
  const worked = blockWith("export workflow AgentRun")
  expect(worked.source).toContain('try parkedOn(handle.id, "event")')
  expect(worked.source).not.toContain('parkedOn(handle.id, "timer")')
  expect(worked.output).not.toContain("waiting: timer")
})

test("the retry section limits its restart guarantee to finished attempts", () => {
  expect(guide).not.toContain("neither loses nor repeats a retry")
  const retries = guide.slice(guide.indexOf("The delay before attempt"), guide.indexOf("## Wait without holding a process"))
  expect(retries).toContain("An attempt that a crash interrupts")
  expect(retries).toContain("idempotency key")
})

// durable-plan-digest.test.ts runs each row of this table against the engine.
test("the plan section holds each digest-keeping row to an unchanged ordered list, and names no loop", () => {
  expect(guide).not.toContain("cannot continue an old run on the changed steps")
  expect(guide).not.toContain("swapping the order of two calls")
  const plan = guide.slice(guide.indexOf("The plan lists tasks"), guide.indexOf("## Inspect a run"))
  // EK5506 rejects a loop in a workflow body, so no row can move a call into one.
  expect(plan).not.toMatch(/\bloop\b/)
  expect(plan).toContain("A change keeps the digest only when the entire ordered list stays the same.")
  const rows = plan.split("\n").filter(line => line.startsWith("| ") && !line.startsWith("| Change | Digest") && !line.startsWith("| ---"))
  expect(rows).toEqual([
    "| Add or remove a task, or change a task's `tier`, capabilities or key | Changes | Stops with `PlanChanged` |",
    "| Change the order in which the body first names its tasks, for example by swapping the first calls of two tasks | Changes | Stops with `PlanChanged` |",
    "| Move a call into a condition, when the entire ordered list stays the same | Same | Continues under the new code |",
    "| Call a task one more time, when the entire ordered list stays the same | Same | Continues under the new code |",
    "| Change the arguments of a call | Same | Continues under the new code |"
  ])
  expect(plan).toContain("A call of `C` between `A` and `B` makes the list `A, C, B`, so an old run stops with `PlanChanged`.")
  expect(plan).toContain("A call whose arguments changed is a new step and runs, even when the old call had finished")
})

test("every runnable sample of the guide starts itself, so a copy of it prints the output shown", () => {
  expect(guide).not.toContain("// run:")
  const runnable = blocks.filter(block => block.output !== undefined)
  expect(runnable.length).toBe(9)
  for (const block of runnable) expect(block.source, block.source.slice(0, 80)).toContain("\nawait runPromise(main())")
})

test("the crash section names the task that its sample interrupts", () => {
  expect(guide).not.toContain("`Ship`")
  expect(guide).toContain("It interrupts the first engine while `Dispatch` is running")
})

const runtimeTest = (name: string) => readFileSync(join(repo, "packages/runtime/tests", name), "utf8")

// packages/runtime/tests/trigger.test.ts runs the claim.
test("the cron section says that each fire starts a new run, which the runtime suite runs", () => {
  expect(guide).toContain("Each fire starts a new run, although the input is equal every day")
  expect(runtimeTest("trigger.test.ts")).toContain('test("each occurrence starts its own run, even with equal input"')
})

// packages/runtime/tests/agent-run-durable.test.ts and model-step-scope.test.ts run the claims.
test("both guides give the same journal boundary for an agent inside a task", () => {
  const agents = page("123-building-agents.md")
  expect(agents).not.toContain("every tool call is a recorded step")
  expect(agents).toContain("The call that the crash interrupted has no recorded result, so it runs again and can reach its destination a second time.")
  expect(agents).toContain("idempotency key that the destination checks")
  expect(guide).toContain("each tool call that `Experimental.Agent.run` makes are recorded as steps of their own under the task")
  expect(runtimeTest("agent-run-durable.test.ts")).toContain('test("a resumed run replays settled tool calls and runs only the one that did not settle"')
  expect(runtimeTest("model-step-scope.test.ts")).toContain('test("a task and its model call persist under distinct replay keys"')
})

// packages/runtime/tests/experimental-durable-sql.test.ts runs two processes on one SQLite file for the fence claims.
test("the SQL fence is promised for journal writes only, with an idempotency key for the effect outside", () => {
  expect(runtimeTest("experimental-durable-sql.test.ts")).toContain('test("two processes executing one run on one SQLite file record each step once"')
  expect(guide).not.toContain("do not run the same step at once")
  const sql = guide.slice(guide.indexOf("`layerSql` creates the tables"), guide.indexOf("A parked run does not wake by itself"))
  expect(sql).toContain("The fence covers journal writes. It does not cover what a task does outside the journal.")
  expect(sql).toContain("both requests can reach the payment service")
  expect(sql).toContain("Both processes then send the same key")
})

test("the cron example starts its scheduler", () => {
  expect(blockWith("Experimental.Trigger.cron(Report").source).toEndWith("\n}\n\nawait runPromise(main())")
})

// examples/agent-workflow arrives with the alpha/durable lane. Until that lane is
// merged, the guide's link is dead, and this test fails to say so.
test("the kill-and-resume walkthrough links the example on main, and the example holds the commands the guide gives", () => {
  expect(guide).toContain("https://github.com/smithersai/vibelang/tree/main/examples/agent-workflow")
  expect(guide).not.toMatch(/tree\/[0-9a-f]{40}\/examples/)
  const example = join(repo, "examples/agent-workflow")
  if (!existsSync(example)) throw new Error("examples/agent-workflow is not in this checkout: merge alpha/durable before the durable guide is published")
  const readme = readFileSync(join(example, "README.md"), "utf8")
  for (const text of ['node dist/entry.js run "write the release notes"', 'node dist/entry.js approve "write the release notes" grace', "ClockScheduled Durable.sleep#1", "StepStarted Durable.signal/reviewed/wait"]) {
    expect(guide).toContain(text)
    expect(readme).toContain(text)
  }
  expect(JSON.parse(readFileSync(join(example, "package.json"), "utf8")).scripts.build).toBeDefined()
})

test("the release notes name the limitations entry by its words, not by its position", () => {
  const notes = readFileSync(join(repo, "docs/user/src/setup/release-notes.md"), "utf8")
  expect(notes).not.toContain("See the first entry under")
  expect(notes).toContain('See the entry that begins "Closed the remaining limitations"')
  expect(readFileSync(join(repo, "docs/user/changes/remove-known-limitations.md"), "utf8")).toStartWith("Closed the remaining limitations")
})

test("the first workflow example starts itself, so vibe run prints its output", () => {
  const first = blockWith("export workflow Triage")
  expect(first.source).toContain("\nawait runPromise(main())\n")
  expect(first.run).toBeUndefined()
  expect(first.output).toBe("fetching acme/app\n#1 bug, #2 docs\n#1 bug, #2 docs")
})

const notices = ["120-fuzzing.md", "122-durable-workflows.md", "123-building-agents.md", "129-sandboxes.md",
  "130-testing-agentic-programs.md", "131-patterns-and-package-vibe.md"]

test("every experimental notice gives the whole setting for both config files", () => {
  for (const name of notices) {
    expect(page(name), name).toContain('`{ "vibe": { "experimental": ["builtins"] } }` in `tsconfig.json` or `vibe.config.json`')
    expect(page(name), name).not.toMatch(/uses `\{ "experimental"/)
  }
})

const compiler = defaultCompiler()

// The setting keeps one shape in both files: vibe.config.json takes the same "vibe" object as tsconfig.json.
// A missing compiler fails this test: six pages state what it checks.
// The journal stores a declaration's name without the package name, in a package that has a name.
test("a task and a workflow in a named package are stored under their own names, as the guide's samples print them", () => {
  if (!existsSync(compiler)) throw new Error(`No compiler at ${compiler}: build typescript/built/local/tsc or set VIBELANG_BINARY`)
  expect(guide).toContain("| `key` | The name the journal stores for the task | The declaration's name |")
  expect(guide).toContain("This release stores the name without the package name")
  expect(guide).not.toContain("`<package name>#<TaskName>`")
  const root = mkdtempSync(join(tmpdir(), "durable-key-"))
  try {
    linkModules(root)
    const dir = join(root, "shop")
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "package.json"), '{"name":"shop","type":"module"}')
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, module: "NodeNext", target: "ES2022", rootDir: "src", outDir: "dist", skipLibCheck: true, types: [] },
      include: ["src/**/*.vibe"], vibe: { experimental: ["builtins"] }
    }))
    const sample = blockWith("export workflow Welcome").source.replace("const handle =", "try Console.log(Welcome.plan.nodes.map((node) => node.key).join())\n    const handle =")
    writeFileSync(join(dir, "src/main.vibe"), sample)
    const built = Bun.spawnSync([compiler, "--pretty", "false", "-p", dir], { cwd: dir, timeout: 60_000 })
    expect({ exitCode: built.exitCode, output: built.stdout.toString() + built.stderr.toString() }).toEqual({ exitCode: 0, output: "" })
    const ran = Bun.spawnSync(["node", "dist/main.js"], { cwd: dir, timeout: 30_000 })
    expect(ran.stderr.toString()).toBe("")
    expect(ran.stdout.toString().split("\n")).toEqual(["Greet", "Hello, Ada", "1 RunStarted", "2 PlanRecorded", "3 StepStarted", "4 StepCompleted", "5 RunCompleted", "Welcome succeeded", ""])
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 120_000)

test("the compiler accepts the documented setting in either config file, and not a root experimental key", () => {
  if (!existsSync(compiler)) throw new Error(`No compiler at ${compiler}: build typescript/built/local/tsc or set VIBELANG_BINARY`)
  const root = mkdtempSync(join(tmpdir(), "experimental-shape-"))
  linkModules(root)
  const options = { compilerOptions: { strict: true, module: "NodeNext", noEmit: true, skipLibCheck: true, types: [] }, include: ["src/**/*.vibe"] }
  const compile = (files: Record<string, unknown>) => {
    const dir = mkdtempSync(join(root, "p-"))
    mkdirSync(join(dir, "src"))
    writeFileSync(join(dir, "src/main.vibe"), "task Greet {\n  effect call(name: string): string!never { return name }\n}\n")
    for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value))
    const result = Bun.spawnSync([compiler, "--pretty", "false", "-p", dir], { cwd: dir })
    return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() }
  }
  try {
    const documented = { vibe: { experimental: ["builtins"] } }
    expect(compile({ "tsconfig.json": { ...options, ...documented } })).toEqual({ exitCode: 0, output: "" })
    expect(compile({ "tsconfig.json": options, "vibe.config.json": { ...options, ...documented } })).toEqual({ exitCode: 0, output: "" })
    const rejected = compile({ "tsconfig.json": options, "vibe.config.json": { ...options, experimental: ["builtins"] } })
    expect(rejected.exitCode).not.toBe(0)
    expect(rejected.output).toContain("EK3013")
  } finally { rmSync(root, { recursive: true, force: true }) }
})
