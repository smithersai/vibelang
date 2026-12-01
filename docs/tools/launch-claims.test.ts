import { expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { extract } from "./check-snippets"
import { runTestLimit } from "./run-snippets"
import { runProgram } from "./vibe-program"
import { count, SKILL } from "./token-counts"

// The launch surfaces make claims a reader can test. Each behavior test below
// runs the program that shows what is true, and each wording test holds the
// surfaces to it.
const repo = join(import.meta.dir, "../..")
const drafts = readdirSync(join(repo, "docs/launch/alpha")).filter(name => name.endsWith(".md")).map(name => "docs/launch/alpha/" + name)
const home = ["site/src/index.mdx", "site/src/pages/index.mdx"]
const surfaces = ["README.md", ...home, "docs/user/src/business.md", "site/src/pages/business.mdx", "docs/user/src/001-onboarding.md", "docs/user/src/013-getting-started.md", ...drafts]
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

// A step is delivered at least once. The deploy service below accepts the
// request, and the worker stops before the step's result is recorded. A second
// worker on the same store runs the step again: the service sees two requests.
test("a step that stops after its outside effect and before its result is recorded runs again", async () => {
  const [result] = await runProgram({ "main.vibe": `const accepted: string[] = []
let crashing = true

task Deploy {
  static readonly tier = "irreversible"
  effect call(build: string): string!never {
    accepted.push(build)
    if (crashing) try Effect.never
    return \`\${build}: deployed\`
  }
}

${release.slice(release.indexOf("export workflow Release"))}
effect function engine(store: Experimental.Durable.Store) {
  return Layer.provideMerge(Release.layer, Experimental.Durable.layerStore(store))
}

effect function worker(store: Experimental.Durable.Store) {
  provide try engine(store) {
    const run = try Experimental.Durable.spawn(Release, { build: "build-42" })
    while ((try Experimental.Durable.waiting(run.id)).length === 0) try Effect.sleep("2 millis")
    try Experimental.Human.answer(Release, run.id, "ship", true)
    try run.result
  }
}

effect function main() {
  const store = Experimental.Durable.makeMemoryStore()
  const first = try fork(worker(store))
  while (accepted.length === 0) try Effect.sleep("2 millis")
  try Fiber.interrupt(first)
  crashing = false
  provide try engine(store) {
    const result = try Release("build-42")
    try Console.log(\`\${result}; requests accepted: \${accepted.length}\`)
  }
}
await runPromise(main())
` })
  expect(result).toEqual({ stdout: "build-42: deployed; requests accepted: 2\n", stderr: "", exitCode: 0 })
}, runTestLimit)

// A sentence that promises a run outlives its process, in any of the shapes the
// copy uses: "survives a crash", "a run that crashes resumes", "a crashed run
// resumes", "resumes after its process is killed", "outlives the process".
const crashClaim = /surviv\w*.*\b(crash|restart|kill)|\b(crash|kill)\w*\b.*\bresum|\bresum\w*\b.*\b(crash|kill)|outliv/i
// A sentence ends at a full stop followed by white space, so `Experimental.Durable.layerSql` stays whole.
const sentences = (text: string) => text.split("\n").flatMap(line => line.split(/(?<=[.!?])\s+/)).filter(sentence => sentence.trim() !== "")
// The kill-and-resume evidence (packages/runtime/tests/experimental-durable-sql.test.ts) runs
// Experimental.Durable.layerSql on a SQLite file. The sentence that makes the claim names that
// layer or SQLite itself, and names no in-memory engine: a qualifier in a neighbouring sentence
// says nothing about this one.
export const unqualifiedCrashClaims = (text: string) =>
  sentences(text).filter(sentence => crashClaim.test(sentence) && (!/SQLite|layerSql/.test(sentence) || /Durable\.memory|in-memory|memory (engine|store)|makeMemoryStore/i.test(sentence)))

test("the crash-recovery check reads the wording the copy ships", () => {
  const bare = "A run that crashes resumes where it stopped, and a step whose result was recorded isn't run again."
  expect(unqualifiedCrashClaims(bare)).toEqual([bare])
  expect(unqualifiedCrashClaims("On a database-backed engine, a run that crashes resumes where it stopped.")).toHaveLength(1)
  for (const claim of ["A run survives a crash.", "a crashed run resumes", "The run resumes after its process is killed.", "Runs outlive the process.", "A workflow survives restarts."]) {
    expect(unqualifiedCrashClaims(claim)).toEqual([claim])
  }
  expect(unqualifiedCrashClaims("On the SQLite-backed engine (`Experimental.Durable.layerSql`), a run that crashes resumes where it stopped.")).toEqual([])
  expect(unqualifiedCrashClaims("A crash loses everything in memory.")).toEqual([])
})

test("the crash-recovery check holds the claim's own sentence to the SQLite-backed layer", () => {
  // SQLite in a neighbouring sentence does not qualify a claim about the memory engine.
  expect(unqualifiedCrashClaims("SQLite is optional. A run on `Experimental.Durable.memory` survives a crash.")).toEqual(["A run on `Experimental.Durable.memory` survives a crash."])
  expect(unqualifiedCrashClaims("Vibe stores runs in SQLite. A run that crashes resumes where it stopped.")).toEqual(["A run that crashes resumes where it stopped."])
  // Naming both engines in the claim does not qualify it either.
  expect(unqualifiedCrashClaims("With SQLite or on `Experimental.Durable.memory`, a run survives a crash.")).toHaveLength(1)
  expect(unqualifiedCrashClaims("On the in-memory engine a run survives a crash, as it does on SQLite.")).toHaveLength(1)
  expect(unqualifiedCrashClaims("On `Experimental.Durable.layerSql` over a SQLite file, a run that crashes resumes where it stopped. The in-memory engine is for tests: its runs end with the process.")).toEqual([])
})

// Each passage that quotes the skill's size: a line that names the skill and
// counts tokens, or the one-pager's table row. A passage with no number, or
// with one written another way, is still a passage.
export const skillCounts = (text: string) =>
  text.split("\n")
    .filter(line => (/skill/i.test(line) && /\btokens\b/i.test(line)) || /^\| Tokens an agent loads/.test(line))
    .map(line => {
      const quoted = /(\d[\d,.\u00a0 ]*\d)(?= tokens)|\| *(\d[\d,.\u00a0 ]*\d) *\|/.exec(line)
      return { line, value: quoted ? Number((quoted[1] ?? quoted[2]).replace(/\D/g, "")) : NaN }
    })

test("the token-count check reads a count however it is written", () => {
  expect(skillCounts("The package ships an agent skill of 4712 tokens.").map(found => found.value)).toEqual([4712])
  expect(skillCounts("The package ships an agent skill of 4,713 tokens.").map(found => found.value)).toEqual([4713])
  expect(skillCounts("| Tokens an agent loads to learn the language | 4.713 |").map(found => found.value)).toEqual([4713])
  expect(skillCounts("The skill fits in about five thousand tokens.").map(found => found.value)).toEqual([NaN])
  expect(skillCounts("Vibe's source is 24% smaller in tokens.")).toEqual([])
})

// The X thread's posts, by number. An attachment note, "[image: ...]", is not post text.
const posts = new Map(read("docs/launch/alpha/x-thread.md").split(/^\*\*(\d)\*\*$/m).slice(1).reduce<[number, string][]>((all, part, index, parts) =>
  index % 2 === 0 ? [...all, [Number(part), parts[index + 1].replace(/^\[image:.*\]$/m, "").trim()]] : all, []))

for (const file of surfaces) {
  test(file + " promises crash recovery only on the SQLite-backed layer", () => {
    expect(unqualifiedCrashClaims(read(file))).toEqual([])
  })

  test(file + " says the Release example deploys only when the person approves", () => {
    expect(read(file)).not.toMatch(/then deploys|waits six hours/)
  })

  test(file + " does not put durable workflows on another engine than Experimental.Durable", () => {
    expect(read(file)).not.toMatch(/(runs?|built|based) on Smithers|Smithers'?s? (engine|runtime|workflow)|Effect's fiber scheduler and workflow engine/i)
  })

  test(file + " promises no second run only for a step whose result was recorded, and names the idempotency key", () => {
    expect(read(file)).not.toMatch(/finished step (never|doesn't|does not|won't) runs? (twice|again)|exactly[- ]once/i)
    for (const line of paragraphs(file)) {
      if (!/isn't run again|is not run again|never runs twice/i.test(line)) continue
      expect(line).toMatch(/step whose result (the journal|was) recorded isn't run again/)
      expect(line).toMatch(/idempotency key/)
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

// Lane trust-page writes docs/user/src/trust.md and its published page, and lands in the same
// release. While that source is absent, /trust is the one target the link check does not look for.
const trustInTree = existsSync(join(repo, "docs/user/src/trust.md"))
const missingTargets = (targets: string[], checkTrust: boolean) => targets.filter(target => target !== "/" && (checkTrust || target !== "/trust")
  && !["site/src/pages" + target + ".mdx", "site/src/pages" + target + "/index.mdx", "site/src/pages" + target + ".tsx", "site/public" + target].some(candidate => existsSync(join(repo, candidate))))

for (const file of home) {
  test(file + " says the example answers in the process that started the run", () => {
    const text = read(file)
    expect(text).not.toMatch(/from anywhere/)
    expect(text).toMatch(/Start a run, answer the question and read the result in one process/)
  })

  test(file + " links only to pages this repository builds" + (trustInTree ? "" : " (/trust is not checked: docs/user/src/trust.md is not in this tree, lane trust-page adds it)"), () => {
    // A link to the site's own domain is a link to a page of this build, however it is written.
    expect(read(file)).not.toMatch(/https?:\/\/(www\.)?vibelang\.sh\//)
    const targets = [...read(file).matchAll(/(?:\]\(|href=")(\/[^)"#\s]*)/g)].map(match => match[1])
    expect(targets.length).toBeGreaterThan(5)
    expect(targets).toContain("/trust")
    expect(missingTargets(targets, trustInTree)).toEqual([])
  })
}

test("the link check skips /trust only while the trust page's source is absent", () => {
  expect(missingTargets(["/", "/trust", "/no-such-page", "/013-getting-started"], false)).toEqual(["/no-such-page"])
  if (!trustInTree) expect(missingTargets(["/trust"], true)).toEqual(["/trust"])
})

// The number of guide pages changes when any lane adds a page (the trust page is one), so the
// launch files quote the snippet checker's totals and no page count of their own.
test("the one-pager quotes the snippet checker's totals and no count of guide pages", () => {
  const onePager = read("docs/launch/alpha/one-pager.md")
  expect(onePager).not.toMatch(/\| Guide pages \|/)
  expect(onePager).toContain("| Guide code samples the snippet check compiles | 886 of 974, on 139 pages; the other 88 are fragments, and none fail |")
  expect(read("docs/launch/alpha/README.md")).toContain("| 974 guide code samples on 139 pages: 886 compile, 88 are fragments, 0 fail | The `Totals` line of `bun docs/tools/check-snippets.ts --root docs/user`")
})

test("the one-pager compares Vibe's typed errors with thrown exceptions, which TypeScript can express as return types but does not infer", () => {
  const text = read("docs/launch/alpha/one-pager.md") + read("docs/launch/alpha/announcement.md")
  expect(text).not.toMatch(/type doesn't say how it fails|TypeScript can't express|no place to write (those facts|that) down/)
  expect(read("docs/launch/alpha/announcement.md")).toMatch(/doesn't infer the exceptions a function throws/)
  expect(read("docs/launch/alpha/one-pager.md")).toMatch(/doesn't infer the exceptions a function throws/)
})

test("each launch file quotes the skill's measured token count", () => {
  const measured = count(read(SKILL))
  const quoting = ["announcement.md", "x-thread.md", "hn.md", "github-release.md", "one-pager.md", "README.md"].map(name => "docs/launch/alpha/" + name)
  for (const file of quoting) {
    const found = skillCounts(read(file))
    expect(file + ": " + found.length).not.toBe(file + ": 0")
    for (const { line, value } of found) expect(`${file}: ${value} in "${line}"`).toBe(`${file}: ${measured} in "${line}"`)
  }
  // The one-pager quotes it twice: in the product list and in the proof table.
  expect(skillCounts(read("docs/launch/alpha/one-pager.md"))).toHaveLength(2)
})

test("X post 2 names what TypeScript leaves unchecked, and every post fits in 280 characters", () => {
  expect([...posts.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(posts.get(2)).toMatch(/doesn't infer the exceptions a function throws/)
  expect(posts.get(2)).not.toMatch(/checks (little|few)/)
  expect(posts.get(3)).toMatch(/waits up to six hours for approval and deploys only if approved/)
  expect([...posts].filter(([, text]) => text.length > 280).map(([number, text]) => `${number}: ${text.length}`)).toEqual([])
})

test("the launch files read as published copy, with no note to rewrite them", () => {
  for (const file of drafts) expect(file + (/\bdrafts?\b|rewrite before|starting point|for the owner to confirm/i.test(read(file)) ? " has a draft note" : "")).toBe(file)
})

// The counts the launch files quote, each measured here the way the source table says.
const entries = (dir: string) => readdirSync(join(repo, dir), { withFileTypes: true })
const walk = (dir: string): string[] => entries(dir).flatMap(entry => entry.isDirectory() ? walk(dir + "/" + entry.name) : [dir + "/" + entry.name])
const cases = entries("typescript/vibelang/cases").filter(entry => entry.isDirectory()).map(entry => entry.name)
const measuredCounts = {
  "acceptance cases": cases.length,
  "negative cases": cases.filter(name => name.endsWith(".fail")).length,
  "fuzz targets": walk("typescript/tsc/internal/vibelangfuzz").reduce((sum, file) => sum + (read(file).match(/^func Fuzz/gm)?.length ?? 0), 0),
  "VIP documents": entries("docs/design/vips").filter(entry => /^0.*\.md$/.test(entry.name)).length,
}
const grouped = (value: number) => value.toLocaleString("en-US")
const sources = read("docs/launch/alpha/README.md")
const sourceTable = sources.slice(sources.indexOf("## Where the numbers come from"), sources.indexOf("## When publishing"))
// A figure: a number of two or more digits, with its separators and percent sign. Versions,
// diagnostic codes, link paths and code are not figures.
const figures = (text: string) => [...text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "").replace(/\]\([^)]*\)/g, "]").replace(/https?:\/\/\S+/g, "")
  .replace(/\b(Node|Bun|TypeScript|VIP-|VIPs?|EK|x|arm)\s?[\d.,]+(\s?\(\d+\.x\))?( to \d+| and \d+| plus \d+)*/g, "").replace(/\d+-(minute|line)/g, "").replace(/\b\d+\.\d+(\.\d+)*\b(?!%)/g, "")
  .matchAll(/\d[\d,]*\.?\d+%?|\d%/g)].map(match => match[0].replace(/[.,]$/, ""))

test("the source table's counts are the counts of this tree", () => {
  expect(sourceTable).toContain(`${grouped(measuredCounts["acceptance cases"])} acceptance cases, ${grouped(measuredCounts["negative cases"])} of them negative`)
  expect(sourceTable).toContain(`${grouped(measuredCounts["fuzz targets"])} fuzz targets`)
  expect(sourceTable).toContain(`${measuredCounts["VIP documents"]} VIP documents`)
  const tokens = read("docs/user/src/vibelang-features/117-token-counts.md")
  expect(tokens).toContain("6.7% fewer tokens across 47 pairs in total; VibeLang is longer in 20 pairs.")
  expect(sourceTable).toContain("6.7% fewer tokens across 47 cheat-sheet pairs, longer in 20")
})

test("the figure reader finds counts and percentages and leaves versions, codes and code alone", () => {
  expect(figures("4,033 cases, 24% smaller, 6.7% fewer in 47 pairs. Node 22.22.3 (22.x), Bun 1.4.2, TypeScript 7, EK5505, VIP-82, `x = 12345`, [a](https://x.y/013-z).")).toEqual(["4,033", "24%", "6.7%", "47"])
  expect(figures("In 22 live tasks, 20 passed.")).toEqual(["22", "20"])
})

for (const file of drafts.filter(name => !name.endsWith("/README.md"))) {
  test(file + " quotes only figures the source table gives a file and a command for", () => {
    const unsourced = figures(read(file)).filter(figure => !new RegExp(`(^|[^\\d,.])${figure.replace(".", "\\.")}([^\\d,%]|$)`).test(sourceTable))
    expect(unsourced).toEqual([])
  })
}

test("no launch file quotes the agent-syntax benchmark, whose results file is not in this tree", () => {
  expect(existsSync(join(repo, "docs/user/benchmarks/agent-syntax/results.json"))).toBe(false)
  for (const file of drafts) expect(file + (/reference tasks|live tasks|first turn|mid-size model|6,183|4,688|4,019|\b(24|35)%/.test(read(file)) ? " quotes it" : "")).toBe(file)
})

test("every source in the table is a file or a command of this tree", () => {
  expect(sourceTable).not.toMatch(/@origin|jj file show|not on this one|branch/)
  for (const [, path] of sourceTable.matchAll(/\]\((\.\.\/[^)#]+)/g)) expect(existsSync(join(repo, "docs/launch/alpha", path)) ? "" : path).toBe("")
  expect(existsSync(join(repo, "packages/runtime/tests/experimental-durable-sql.test.ts"))).toBe(true)
})

test("the launch README counts the launch files that link the trust page, and the announcement's words", () => {
  const linking = drafts.filter(name => !name.endsWith("/README.md") && read(name).includes("https://vibelang.sh/trust"))
  expect(linking).toHaveLength(5)
  expect(sources).toContain("All five launch files link `https://vibelang.sh/trust`")
  const words = read("docs/launch/alpha/announcement.md").replace(/```[\s\S]*?```/g, "").split(/\s+/).filter(word => /\w/.test(word)).length
  expect(words).toBeLessThanOrEqual(600)
  expect(sources).toContain("Launch post, at most 600 words of prose beside its code sample")
})

test("the release body states the home page's Bun minimum", () => {
  const minimum = "Bun is optional, at 1.4 or later; running sources with Bun needs 1.4.2 or later."
  expect(read("docs/launch/alpha/github-release.md")).toContain(minimum)
  expect(read(home[0]).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")).toContain(minimum.replace("running", "running").replace(/\.$/, ""))
})

for (const file of ["docs/user/src/setup.md", "site/src/pages/setup.mdx"]) {
  test(file + " says the compiled programs run on Effect, not the compiler", () => {
    expect(read(file)).not.toMatch(/compiler that runs on Effect/)
    expect(read(file)).toContain("is TypeScript for agents. Its compiler is a fork of the TypeScript compiler, and compiled programs run on Effect.")
  })
}
