import { expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { extract } from "./check-snippets"
import { runTestLimit } from "./run-snippets"
import { runProgram } from "./vibe-program"

// The launch surfaces make claims a reader can test. Each behavior test below
// runs the program that shows what is true, and each wording test holds the
// surfaces to it.
const repo = join(import.meta.dir, "../..")
const drafts = readdirSync(join(repo, "docs/launch/alpha")).filter(name => name.endsWith(".md")).map(name => "docs/launch/alpha/" + name)
const home = ["site/src/index.mdx", "site/src/pages/index.mdx"]
const surfaces = ["README.md", ...home, "docs/user/src/business.md", "site/src/pages/business.mdx", ...drafts]
const read = (file: string) => readFileSync(join(repo, file), "utf8")
const paragraphs = (file: string) => read(file).split("\n").filter(line => line.trim() !== "")

const blocks = extract(read(home[0])).filter(block => block.language === "vibe")
const release = blocks.find(block => block.source.includes("export workflow Release"))!.source

test("a run on Experimental.Durable.memory ends with its process, and a second process cannot see it by id", async () => {
  const program = (body: string) => `${release}
effect function main() {
  provide Layer.provideMerge(Release.layer, Experimental.Durable.memory) {
${body}
  }
}
await runPromise(main())
`
  // The first process starts the run and stops while it waits for approval.
  const [first] = await runProgram({ "main.vibe": program(`    const run = try Experimental.Durable.spawn(Release, { build: "build-42" })
    while ((try Experimental.Durable.waiting(run.id)).length === 0) try Effect.sleep("2 millis")
    try Console.log(\`\${run.id} waiting: \${(try Experimental.Durable.waiting(run.id)).length}\`)`) })
  expect(first.exitCode).toBe(0)
  const [id, ...rest] = first.stdout.trim().split(" ")
  expect(id).toMatch(/^[\w-]+$/)
  expect(rest.join(" ")).toBe("waiting: 1")
  // A second process that knows the id finds nothing to answer.
  const [second] = await runProgram({ "main.vibe": program(`    try Console.log(\`waiting: \${(try Experimental.Durable.waiting("${id}")).length}\`)`) })
  expect(second).toEqual({ stdout: "waiting: 0\n", stderr: "", exitCode: 0 })
}, runTestLimit)

test("an exception from imported TypeScript can end a function outside its typed errors", async () => {
  const [result] = await runProgram({
    "helper.ts": `export function label(build: string): string {\n  if (build.length > 3) throw new Error("boom")\n  return build\n}\n`,
    "main.vibe": `import { label } from "./helper.js"
error TooShort { build: string }
function plain(build: string) {
  return label(build)
}
effect function name(build: string) {
  if (build.length === 0) throw new TooShort({ build })
  return plain(build)
}
effect function main() {
  // The inferred type lists TooShort and nothing else.
  const typed: string!TooShort = name("build-42")
  try Console.log(String(try Effect.exit(typed)))
}
await runPromise(main())
`,
  })
  expect(result).toEqual({ stdout: "Failure(Cause([Die(Error: boom)]))\n", stderr: "", exitCode: 0 })
}, runTestLimit)

for (const file of surfaces) {
  test(file + " promises crash recovery only on a database-backed engine", () => {
    for (const line of paragraphs(file)) {
      if (!/surviv\w* a crash|crash\w* (run )?resumes|outlive/i.test(line)) continue
      expect(line).toMatch(/layerSql|database/)
    }
  })

  test(file + " limits the typed-error claim to expected failures", () => {
    const text = read(file)
    expect(text).not.toMatch(/every (failure|error) a function can produce/)
    for (const line of paragraphs(file)) {
      if (/compiler (infers|puts) [^.]*failures? a function/.test(line)) expect(line).toMatch(/compiler (infers|puts) the expected failures a function can raise/)
    }
  })
}

for (const file of home) {
  test(file + " says the example answers in the process that started the run", () => {
    const text = read(file)
    expect(text).not.toMatch(/from anywhere/)
    expect(text).toMatch(/Start a run, answer the question and read the result in one process/)
  })

  test(file + " links only to pages this repository builds", () => {
    const targets = [...read(file).matchAll(/(?:\]\(|href=")(\/[^)"#\s]*)/g)].map(match => match[1])
    expect(targets.length).toBeGreaterThan(5)
    const missing = targets.filter(target => target !== "/" && !["site/src/pages" + target + ".mdx", "site/src/pages" + target + "/index.mdx", "site/src/pages" + target + ".tsx", "site/public" + target].some(candidate => existsSync(join(repo, candidate))))
    expect(missing).toEqual([])
  })
}

test("the one-pager labels 151 as a count of guide pages, not as snippet coverage", () => {
  const row = paragraphs("docs/launch/alpha/one-pager.md").find(line => line.includes("151"))
  expect(row).toBeDefined()
  expect(row).not.toMatch(/sample|snippet|check|compile/i)
})
