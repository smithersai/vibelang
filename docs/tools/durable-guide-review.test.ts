import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { extract } from "./check-snippets"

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

test("the plan section limits PlanChanged to a change of the recorded plan digest", () => {
  expect(guide).not.toContain("cannot continue an old run on the changed steps")
  const plan = guide.slice(guide.indexOf("The plan lists tasks"), guide.indexOf("## Inspect a run"))
  expect(plan).toContain("keeps the digest")
  expect(plan).toMatch(/does not stop the resume/)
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

const compiler = process.env.VIBELANG_BINARY || join(repo, "typescript/built/local/tsc")

// The setting keeps one shape in both files: vibe.config.json takes the same "vibe" object as tsconfig.json.
test.skipIf(!existsSync(compiler))("the compiler accepts the documented setting in either config file, and not a root experimental key", () => {
  const root = mkdtempSync(join(tmpdir(), "experimental-shape-"))
  const options = { compilerOptions: { strict: true, module: "NodeNext", noEmit: true }, include: ["src/**/*.vibe"] }
  const gated = (files: Record<string, unknown>) => {
    const dir = mkdtempSync(join(root, "p-"))
    mkdirSync(join(dir, "src"))
    writeFileSync(join(dir, "src/main.vibe"), "task Greet {\n  effect call(name: string): string!never { return name }\n}\n")
    for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value))
    const result = Bun.spawnSync([compiler, "--pretty", "false", "-p", dir], { cwd: dir })
    return (result.stdout.toString() + result.stderr.toString()).includes("EK3013")
  }
  try {
    const documented = { vibe: { experimental: ["builtins"] } }
    expect(gated({ "tsconfig.json": { ...options, ...documented } })).toBe(false)
    expect(gated({ "tsconfig.json": options, "vibe.config.json": { ...options, ...documented } })).toBe(false)
    expect(gated({ "tsconfig.json": options, "vibe.config.json": { ...options, experimental: ["builtins"] } })).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
