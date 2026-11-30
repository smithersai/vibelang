// The "Thirty reference pairs" section of the token counts page states what
// the committed reference token count measured
// (docs/user/benchmarks/reference-tokens). This test counts the 30 reference pairs again
// with this directory's install of the pinned tokenizer, so a changed reference
// program, a stale results.json or a page left with old numbers fails here.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { TASKS } from "../../.smithers/evals/agent-evals/benchmark-30/index.mjs"
import { measure, SOURCES, statements, tableHeader, tableRows, tokenizer, TOKENIZER } from "../user/benchmarks/reference-tokens/pairs.mjs"
import { provenance } from "./check-public-provenance.mjs"

const read = path => readFileSync(new URL(path, import.meta.url), "utf8")
const BENCHMARK = "../user/benchmarks/reference-tokens/"
const results = JSON.parse(read(BENCHMARK + "results.json"))
const page = read("../user/src/vibelang-features/117-token-counts.md")
const readme = read(BENCHMARK + "README.md")
const count = tokenizer(import.meta.url)

// section returns the text under a heading of the page, up to the next heading
// of the same or a higher level.
function section(heading) {
  const start = page.indexOf("\n" + heading + "\n")
  assert.ok(start >= 0, "the page keeps its section " + heading)
  const level = heading.match(/^#+/)[0].length
  const rest = page.slice(start + 1)
  const end = rest.slice(heading.length).search(new RegExp("\\n#{1," + level + "} "))
  return end < 0 ? rest : rest.slice(0, heading.length + end)
}

test("results.json is a fresh count of the 30 reference pairs", () => {
  assert.deepEqual(results, measure(count))
  assert.equal(results.total.pairs, 30)
  assert.ok(results.categories.every(category => category.pairs === 5))
})

test("the count is of exact text with the pinned o200k_base encoding", () => {
  assert.deepEqual(TOKENIZER, { package: "js-tiktoken", version: "1.0.21", encoding: "o200k_base" })
  assert.equal(count(""), 0)
  assert.equal(count("hello world"), 2)
  assert.ok(count("<|endoftext|>") > 1)
  // Each recorded count is of the task's unmodified string.
  for (const task of TASKS) {
    const pair = results.pairs.find(entry => entry.id === task.id)
    assert.equal(pair.vibe, count(task.vibe), task.id)
    assert.equal(pair.effect, count(task.effectTs), task.id)
  }
})

test("a changed program changes the count, and a different total changes the table and sentences", () => {
  const longer = text => count(text + "// one more line\n")
  const changed = measure(longer)
  assert.ok(changed.total.vibe > results.total.vibe && changed.total.effect > results.total.effect)
  assert.notDeepEqual(tableRows(changed), tableRows(results))
  assert.notDeepEqual(statements(changed), statements(results))
  const reversed = { ...results, pairs: results.pairs.map((pair, index) => index ? pair : { ...pair, vibe: pair.effect + 1 }) }
  assert.ok(statements(reversed).includes("VibeLang is shorter in 29 of 30 reference pairs and longer in 1."))
})

test("the page's table and sentences are the committed results", () => {
  const text = section("## Thirty reference pairs")
  const own = text.slice(0, text.indexOf("\n### "))
  assert.deepEqual(own.split("\n").filter(line => line.startsWith("|")), [...tableHeader, ...tableRows(results)])
  assert.deepEqual(own.split("\n").filter(line => line.startsWith("- ")), statements(results).map(line => "- " + line))
  assert.ok(text.includes("https://github.com/smithersai/vibelang/tree/main/docs/user/benchmarks/reference-tokens"), "the section links the count")
  assert.ok(text.includes("`" + results.benchmark + "`"), "the section names the benchmark version")
})

test("the page states the count's limits and keeps the two measurements apart", () => {
  const limits = section("### What the count shows")
  for (const fact of ["**No model ran.**", "**The project wrote both programs of every pair.**", "**The count does not compile or run the programs.**"])
    assert.ok(limits.includes(fact), fact)
  const two = section("### Two measurements, two totals")
  assert.ok(two.includes("(#thirty-reference-pairs)") && two.includes("(#effect-typescript-beside-vibelang)"))
  assert.ok(page.includes("\n## Effect TypeScript beside VibeLang\n"), "the page keeps the cheat-sheet table the section links")
  // The comparison table's claims about the reference programs.
  assert.ok(two.includes("Every Effect TypeScript program imports from `effect`."))
  assert.ok(TASKS.every(task => /from "effect["/]/.test(task.effectTs)))
  assert.ok(two.includes("| In no reference pair |"))
  assert.ok(results.pairs.every(pair => pair.vibe < pair.effect))
  // No figure about agents, speed or cost belongs in this section.
  assert.doesNotMatch(section("## Thirty reference pairs"), /pass@|\bms\b|\$\d|trials?\b/)
})

test("the page names the suite without a path the docs may not publish, and the README gives the path", () => {
  assert.deepEqual(provenance("docs/user/src/vibelang-features/117-token-counts.md", page), [])
  assert.ok(readme.includes("`.smithers/evals/agent-evals/benchmark-30/verify.mjs`"))
  for (const source of SOURCES) assert.ok(source.startsWith(".smithers/evals/agent-evals/benchmark-30/"), source)
  assert.deepEqual(results.sources.map(source => source.path), SOURCES)
})

test("the method names the tokenizer and what a reference program's count includes", () => {
  const method = section("## Method")
  assert.ok(method.includes(`\`${TOKENIZER.encoding}\` encoding, through ${TOKENIZER.package} ${TOKENIZER.version}`))
  assert.ok(method.includes("**Reference programs:** each program's exact, complete source, with its imports, whitespace and final newline."))
  assert.ok(TASKS.every(task => task.vibe.endsWith("\n") && task.effectTs.endsWith("\n")))
  assert.ok(method.includes("`docs/user/benchmarks/reference-tokens/count.mjs`"))
})

test("the README states the same method and limits, and the manifest pins the tokenizer", () => {
  for (const fact of [
    "`" + results.benchmark + "`",
    `\`${TOKENIZER.encoding}\` encoding of ${TOKENIZER.package} ${TOKENIZER.version}`,
    "The project wrote both programs of every pair.",
    "No model ran.",
    "The count does not compile or run the programs.",
  ]) assert.ok(readme.includes(fact), fact)
  assert.ok(TASKS.every(task => /[^\x00-\x7f]/.test(task.vibe + task.effectTs) === false), "every program is ASCII")
  assert.ok(TASKS.every(task => /^export .*\brun\b/m.test(task.vibe) && /^export .*\brun\b/m.test(task.effectTs)), "every program exports run")
  assert.equal(JSON.parse(read(BENCHMARK + "package.json")).dependencies[TOKENIZER.package], TOKENIZER.version)
  assert.equal(JSON.parse(read("package.json")).devDependencies[TOKENIZER.package], TOKENIZER.version)
})
