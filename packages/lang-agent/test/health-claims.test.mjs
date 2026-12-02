// How health reads claims (design 14, feature 8, steps 1 to 4): commands in inline spans and shell fences (with
// bracketed `[--flags]`), docs/**/*.md, marked generated regions, and registry-field failures moved to their line.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { renderSection } from "vibelang-lang-skill"
import { healthDocuments, inspectHealth } from "vibelang-lang-agent/health"
import { copy } from "./fixtures/health/support.mjs"

let project, loaded, context, result
const at = (file) => result.report.failures.filter((d) => d.file === file).map((d) => `${d.line}:${d.column} ${d.code}`)
const lineOf = (file, needle) => project.read(file).split("\n").findIndex((l) => l.includes(needle)) + 1
const colOf = (file, needle) => project.read(file).split("\n")[lineOf(file, needle) - 1].indexOf(needle) + 1

before(async () => {
  project = await copy("tweet", { build: false })
  ;({ loaded, context } = await project.load())
  const commands = renderSection(loaded, "commands", { commands: context.commands, bin: context.bin, examples: {} }).trim()
  project.write("README.md", [
    "# spans", "",
    "Run `tweet-fixture <command>` or `vibe-lang` alone; neither is a claim. `npx tweet-fixture prompt` is one.",
    "Use `tweet-fixture lint \"x\" [--max 280] [--nope]` and `tweet-fixture schedule remove 3`.",
    "", "```sh", "$ tweet-fixture lint \"x\" --max 3 --colour", "# tweet-fixture nothing: a comment", "```", "",
    "<!-- vibe-lang:begin commands -->", commands, "<!-- vibe-lang:end -->", "",
    "<!-- vibe-lang:begin enums -->", "## Enums", "", "- `Dimension`: specificity, hook, insight, voice, clarity, slop, overall", "<!-- vibe-lang:end -->", "",
    "<!-- vibe-lang:begin glossary -->", "<!-- vibe-lang:end -->", "",
    "```md", "<!-- vibe-lang:begin enums -->", "inside a fence: not a region", "```", "",
    "<!-- vibe-lang:begin donts -->", "never closed", "",
  ].join("\n"))
  project.write("docs/guide/usage.md", "# Usage\n\nStart with `vibe-lang check --watch`.\n")
  const pkg = JSON.parse(project.read("package.json"))
  pkg.vibelang.explainer = "generated/explainer.html"
  project.write("package.json", JSON.stringify(pkg, null, 2) + "\n")
  result = await inspectHealth(loaded, context)
})
after(() => project?.cleanup())

test("the documents read are README.md, the hand-written SKILL.md and docs/**/*.md", () => {
  assert.deepEqual(healthDocuments(loaded), ["README.md", "SKILL.md", "docs/guide/usage.md"])
})

test("inline spans: placeholders and a bare bin are not claims; bracketed flags and subcommands are checked", () => {
  const spans = result.claims.filter((c) => c.kind === "command" && c.file === "README.md" && c.line <= 4).map((c) => c.text)
  assert.deepEqual(spans, ["npx tweet-fixture prompt", "tweet-fixture lint \"x\" [--max 280] [--nope]", "tweet-fixture schedule remove 3"])
  const f = result.report.failures.filter((d) => d.file === "README.md" && d.line === 4)
  assert.deepEqual(f.map((d) => [d.column, d.code]), [[colOf("README.md", "--nope"), "LK0504"], [colOf("README.md", "remove"), "LK0504"]])
  assert.match(f[1].text, /subcommands are add, list, cancel/)
})

test("shell fences: `$ ` prompts and comments are handled and columns point at the flag", () => {
  const d = result.report.failures.find((x) => x.file === "README.md" && x.line === 7)
  assert.equal(d.code, "LK0504")
  assert.equal(d.column, colOf("README.md", "--colour"))
  assert.ok(!result.claims.some((c) => c.line === 8 && c.file === "README.md"), "a comment line is not a claim")
})

test("docs/**/*.md is read", () => {
  assert.deepEqual(at("docs/guide/usage.md"), [`3:${colOf("docs/guide/usage.md", "--watch")} LK0504`])
})

test("marked regions: a true region passes; a short one, an unknown id and an unclosed one are LK0505", () => {
  const regions = result.claims.filter((c) => c.kind === "region").map((c) => `${c.line} ${c.text}`)
  assert.deepEqual(regions, [`${lineOf("README.md", "begin commands")} commands`, `${lineOf("README.md", "begin enums")} enums`, `${lineOf("README.md", "begin glossary")} glossary`, `${project.read("README.md").split("\n").length - 2} donts`])
  const lk0505 = result.report.failures.filter((d) => d.code === "LK0505")
  assert.deepEqual(lk0505.map((d) => d.line), [lineOf("README.md", "begin enums") + 4, lineOf("README.md", "begin glossary"), project.read("README.md").split("\n").length - 2])
  assert.match(lk0505[0].text, /ends early\. The next generated line is: - `Format`: single, thread, long/)
  assert.match(lk0505[1].text, /Unknown generated section `glossary`/)
  assert.match(lk0505[2].text, /`donts` has no `<!-- vibe-lang:end -->`/)
})

test("an LK0508 of the registry field is reported at the line of the path it names", () => {
  const d = result.report.failures.find((x) => x.code === "LK0508")
  assert.equal(d.file, "package.json")
  assert.equal(d.line, lineOf("package.json", '"generated/explainer.html"'))
  assert.equal(d.column, colOf("package.json", '"generated/explainer.html"'))
  assert.match(d.text, /names `generated\/explainer\.html`, which does not exist/)
})

test("the report is sorted, carries no `lowered` positions and no absolute paths", () => {
  const text = JSON.stringify(result.report)
  assert.ok(!text.includes(project.root))
  assert.ok(result.report.failures.every((d) => !("lowered" in d) && d.origin === "kit" && d.category === "error"))
  const key = (d) => [d.file, d.line, d.column, d.code]
  const sorted = [...result.report.failures].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.code.localeCompare(b.code))
  assert.deepEqual(result.report.failures.map(key), sorted.map(key))
  assert.equal(result.report.claims, result.claims.length)
})
