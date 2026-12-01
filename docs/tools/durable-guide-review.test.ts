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
test("the plan section says which changes keep the digest, and that a swap of two first calls does not", () => {
  expect(guide).not.toContain("cannot continue an old run on the changed steps")
  expect(guide).not.toContain("swapping the order of two calls")
  const plan = guide.slice(guide.indexOf("The plan lists tasks"), guide.indexOf("## Inspect a run"))
  expect(plan).toContain("| Swap the first calls of two tasks | Changes | Stops with `PlanChanged` |")
  expect(plan).toContain("| Move a call into a condition or a loop without changing which task the body names first | Same | Continues under the new code |")
  expect(plan).toContain("`PlanChanged` does not protect a run from a change in the last two rows")
})

test("the SQL fence is promised for journal writes only, with an idempotency key for the effect outside", () => {
  expect(guide).not.toContain("do not run the same step at once")
  const sql = guide.slice(guide.indexOf("`layerSql` creates the tables"), guide.indexOf("A parked run does not wake by itself"))
  expect(sql).toContain("The fence covers journal writes. It does not cover what a task does outside the journal.")
  expect(sql).toContain("both requests can reach the payment service")
  expect(sql).toContain("Both processes then send the same key")
})

test("the cron example starts its scheduler", () => {
  expect(blockWith("Experimental.Trigger.cron(Report").source).toEndWith("\n}\n\nawait runPromise(main())")
})

test("the kill-and-resume walkthrough links the commit its commands were run against", () => {
  expect(guide).toContain("https://github.com/smithersai/vibelang/tree/8f6417681e34216cdb8fa1a85e3c8fabfdcc7baf/examples/agent-workflow")
  expect(guide).not.toContain("tree/main/examples/agent-workflow")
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
