// The fence checker (feature 4): extraction, language blocks lowered and type-checked at Markdown lines, `vibe`
// blocks, `// lowered` comparison, shell lines against the command table (LK0504), `lang` definition blocks, LK0502,
// and `skill --check` exiting 1 with the Markdown line of a broken block.
import assert from "node:assert/strict"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, test } from "node:test"
import { COMMAND_TABLE, kitContext, languageCommands, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { checkMarkdown, commandProblems, extractFences } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"

const pages = fileURLToPath(new URL("./fixtures/skill/pages/", import.meta.url))
const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
let loaded, context
const reports = {}

before(async () => {
  loaded = await loadLanguage({ cwd: project.root })
  context = await kitContext(loaded, { extensions: [] })
  const names = ["broken", "commands", "directives", "vibe-and-definitions", "zero-blocks"]
  const all = await checkMarkdown(loaded, names.map((n) => join(pages, `${n}.md`)), { ...context, requireBlocks: true })
  names.forEach((n, i) => (reports[n] = all[i]))
})
const statuses = (r) => r.blocks.map((b) => `${b.fence.line} ${b.fence.lang} ${b.status}`)
const failures = (r) => r.failures.map((d) => `${d.code} ${d.line}:${d.column}`)

test("extractFences reads backtick and tilde fences, the info string, and leading directives only", () => {
  const md = "# t\n\n```tweet extra words\n// continues\n// expect-error: TW2101\nvoice A {}\n// lowered\n```\n\n~~~~\nplain\n~~~\nstill inside\n~~~~\n\n``` sh\nvibe-lang check\n```\n"
  const fences = extractFences(md, "t.md")
  assert.deepEqual(fences.map((f) => [f.line, f.lang, f.info]), [[3, "tweet", "tweet extra words"], [10, "", ""], [16, "sh", "sh"]])
  assert.deepEqual(fences[0].directives, { continues: true, "expect-error": "TW2101" })
  assert.equal(fences[0].text, "// continues\n// expect-error: TW2101\nvoice A {}\n// lowered")
  assert.equal(fences[1].text, "plain\n~~~\nstill inside")
  assert.deepEqual(extractFences("```tweet\nvoice A {\n", "open.md").map((f) => f.text), ["voice A {\n"], "an unclosed fence runs to the end")
})

test("a broken language block fails with LK0501 at its Markdown line and column; the clean one passes", () => {
  assert.deepEqual(statuses(reports.broken), ["5 tweet ok", "11 tweet fail"])
  assert.deepEqual(failures(reports.broken), ["LK0501 14:11"])
  const inner = reports.broken.blocks[1].diagnostics.find((d) => d.code === "LK0102")
  assert.equal(inner.line, 14)
  assert.equal(inner.file, reports.broken.file)
})

test("`skill --check <page>` exits 1 and prints the broken block's Markdown line", async () => {
  const io = captureIo(project.root)
  const code = await main(["skill", "--check", join(pages, "broken.md")], io, { extensions: [extension] })
  assert.equal(code, 1)
  const out = io.out.join("")
  assert.match(out, /broken\.md: 1 blocks ok, 1 failed, 0 not checked, \d+ tokens/)
  assert.match(out, /broken\.md:14:11 - error LK0501: A `tweet` block failed to check: LK0102 `context` takes a quoted string\./)
})

test("a page with no checked block is LK0502 under requireBlocks, and not without it", async () => {
  assert.deepEqual(statuses(reports["zero-blocks"]), ["5 python skipped"])
  assert.deepEqual(failures(reports["zero-blocks"]), ["LK0502 1:1"])
  const [loose] = await checkMarkdown(loaded, [join(pages, "zero-blocks.md")], { ...context })
  assert.deepEqual(loose.failures, [])
})

test("shell lines: declared domain commands pass, undeclared commands, subcommands and flags are LK0504", () => {
  assert.deepEqual(statuses(reports.commands), ["3 sh ok", "10 sh fail", "14 console fail", "20 sh skipped"])
  assert.deepEqual(failures(reports.commands), ["LK0504 11:15", "LK0504 15:19", "LK0504 16:26", "LK0504 17:20"])
  assert.match(reports.commands.failures[0].text, /there is no command `explode`/)
  assert.match(reports.commands.failures[1].text, /`check` has no flag `--verbose`/)
  assert.match(reports.commands.failures[2].text, /the subcommands are add, list, cancel/)
  assert.match(reports.commands.failures[3].text, /the subcommands are get, list/)
})

test("the command check reads only the commands it is given: without the declared ones, `draft` is LK0504", () => {
  const kitOnly = { commands: COMMAND_TABLE, bins: ["tweet-fixture", "vibe-lang"], language: loaded.language }
  assert.equal(commandProblems("tweet-fixture draft --voice Will", kitOnly).problems.length, 1)
  assert.deepEqual(commandProblems("tweet-fixture draft --voice Will", { ...kitOnly, commands: context.commands }).problems, [])
  assert.deepEqual(commandProblems("vibe-lang --lang ./x run examples/a.tweet --only A --live -- --anything", { ...kitOnly, commands: context.commands }).problems, [], "run takes the language's run flags; nothing after -- is checked")
  assert.deepEqual(commandProblems("git status", kitOnly), { checked: false, problems: [] })
})

test("a bin not built on the kit declares its own `compile` and `run`: for that bin the declaration wins, not the kit row", () => {
  // fucorytweetlang's real bin has `compile --out` and `run --runtime`; before, the kit row won and both were LK0504.
  const d = loaded.language.definition
  const language = { ...loaded.language, definition: { ...d, cli: { ...d.cli, commands: { ...d.cli.commands, compile: { summary: "Compile a file.", flags: ["out"] }, run: { summary: "Run a file.", flags: ["runtime"] } } } } }
  const options = { commands: [...COMMAND_TABLE, ...languageCommands(language)], bins: ["tweet-fixture", "vibe-lang"], language }
  assert.deepEqual(commandProblems("tweet-fixture compile examples/a.tweet --out dist/a.vibe", options).problems, [])
  assert.deepEqual(commandProblems("tweet-fixture run examples/a.tweet --runtime fixture --only A", options).problems, [], "the language's run flags still apply")
  assert.match(commandProblems("tweet-fixture compile examples/a.tweet --bogus", options).problems[0]?.text ?? "", /`compile` has no flag `--bogus`/)
  assert.match(commandProblems("vibe-lang compile examples/a.tweet --out x", options).problems[0]?.text ?? "", /`compile` has no flag `--out`/, "the kit's own bin keeps the kit row")
})

test("directives: continues, // lowered (in order), expect-error, fragment, and an unresolved reference", () => {
  assert.deepEqual(statuses(reports.directives), ["3 tweet ok", "7 tweet ok", "14 vibe ok", "19 vibe fail", "24 tweet expected-error", "32 tweet fail", "37 tweet fragment", "42 tweet fail"])
  assert.deepEqual(failures(reports.directives), ["LK0501 21:1", "LK0501 32:1", "LK0501 43:19"])
  assert.match(reports.directives.failures[0].text, /not in the lowering of the block above/)
  assert.match(reports.directives.failures[1].text, /should fail with TW2101 and does not/)
  assert.match(reports.directives.failures[2].text, /TS2304 Cannot find name 'Missing'/)
})

test("vibe blocks are type-checked by the compiler; lang (language.lang) blocks must validate; ts blocks are skipped", () => {
  assert.deepEqual(statuses(reports["vibe-and-definitions"]), ["3 vibe ok", "7 vibe fail", "11 lang ok", "17 lang fail", "23 ts skipped"])
  assert.deepEqual(failures(reports["vibe-and-definitions"]), ["LK0501 8:14", "LK0501 17:1", "LK0501 17:1"])
  assert.match(reports["vibe-and-definitions"].failures[0].text, /TS2322/)
  assert.match(reports["vibe-and-definitions"].failures[1].text, /LK0301 \$\.codes|LK0301 \$\.name/)
})

test("the token budget of a page is LK0503 when exceeded", async () => {
  const [r] = await checkMarkdown(loaded, [join(pages, "broken.md")], { ...context, budget: 10 })
  assert.ok(r.tokens > 10)
  assert.ok(r.failures.some((d) => d.code === "LK0503" && d.line === 1))
})
