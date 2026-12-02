// Step 4 of health (design 14, feature 8) as the feature 8 audit ran it: a stale generated file is reported at its
// first differing line, a generator that throws is reported at the definition without hiding the other stale files,
// the registry field's `health` path is checked, and a bin not built on the kit can declare its own `compile` flags.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { inspectHealth } from "vibelang-lang-agent/health"
import { copy } from "./fixtures/health/support.mjs"

const projects = []
after(() => projects.forEach((p) => p.cleanup()))
const built = async () => (projects.push(await copy("tweet")), projects.at(-1))
const report = async (project, edit = (x) => x) => {
  const { loaded, context } = await project.load()
  return (await inspectHealth(loaded, edit(context))).report
}
const where = (r) => r.failures.map((d) => `${d.file}:${d.line}:${d.column} ${d.code}`)
const lineOf = (project, file, needle) => project.read(file).split("\n").findIndex((l) => l.includes(needle)) + 1

test("a stale generated file is LK0402 at its first differing line; a missing one at line 1", async () => {
  const p = await built()
  p.write("generated/language.json", p.read("generated/language.json").replace('"kit": "0.0.1"', '"kit": "0.0.1-edited"'))
  rmSync(join(p.root, "generated/tree-sitter/queries/highlights.scm"))
  const r = await report(p)
  assert.deepEqual(where(r), [`generated/language.json:${lineOf(p, "generated/language.json", '"kit"')}:1 LK0402`, "generated/tree-sitter/queries/highlights.scm:1:1 LK0402"])
  assert.ok(lineOf(p, "generated/language.json", '"kit"') > 1)
})

test("a generator that throws is reported at the definition with its code, and the other stale files are still reported", async () => {
  const p = await built()
  p.write("generated/language.json", p.read("generated/language.json").replace('"kit": "0.0.1"', '"kit": "0.0.1-edited"'))
  // The skill generator over its budget throws `LK0503: ...` (vibelang-lang-skill/ext); here it throws the same way.
  const boom = (context) => ({ ...context, extensions: context.extensions.map((e) => e.id !== "skill" ? e : { ...e, generators: e.generators.map((g) => ({ ...g, generate: async () => { throw new Error("LK0503: the skill of tweet-fixture is 1824 tokens, over its budget of 10.") } })) }) })
  const r = await report(p, boom)
  assert.deepEqual(where(r), ["generated/language.json:3:1 LK0402", "language.ts:1:1 LK0503"])
  assert.match(r.failures[1].text, /^`build --check` could not run `skill`: LK0503: the skill of tweet-fixture is 1824 tokens/)
  // package.json is not reported: without the skill's file its registry field would differ, and that is not drift.
  assert.ok(!r.failures.some((d) => d.file === "package.json" || d.file === "generated"))
})

test("the registry field's `health` path must exist unless it is generated/health.json (what `health --write` writes)", async () => {
  const p = await built()
  assert.ok(!where(await report(p)).length, "generated/health.json, not written yet, is not reported")
  p.write("package.json", p.read("package.json").replace('"health": "generated/health.json"', '"health": "generated/nope.json"'))
  const r = await report(p)
  assert.deepEqual(where(r), [`package.json:${lineOf(p, "package.json", "generated/nope.json")}:${p.read("package.json").split("\n")[lineOf(p, "package.json", "generated/nope.json") - 1].indexOf('"generated/nope.json"') + 1} LK0508`])
  assert.match(r.failures[0].text, /names `generated\/nope\.json`, which does not exist\.$/)
})

test("a bin not built on the kit declares its own `compile --out` and `run --runtime`; `vibe-lang` keeps the kit's rows", async () => {
  const p = await built()
  p.write("language.ts", p.read("language.ts").replace("    commands: {\n", '    commands: {\n      compile: { summary: "Compile a file.", flags: ["out"] },\n      run: { summary: "Run a file.", flags: ["runtime"] },\n'))
  // Not rebuilt: two more commands put the generated SKILL over its budget, and only the LK0504s matter here.
  const readme = p.read("README.md")
  p.write("README.md", `${readme}\n\`\`\`sh\ntweet-fixture compile examples/shower-thought.tweet --out dist/a.vibe\ntweet-fixture run examples/shower-thought.tweet --runtime fixture\nvibe-lang compile examples/shower-thought.tweet --out dist/a.vibe\n\`\`\`\n`)
  const r = await report(p), first = readme.split("\n").length + 2
  assert.deepEqual(where(r).filter((w) => w.endsWith("LK0504")), [`README.md:${first + 2}:${"vibe-lang compile examples/shower-thought.tweet ".length + 1} LK0504`])
  assert.match(r.failures.find((d) => d.code === "LK0504").text, /`compile` has no flag `--out`/)
})
