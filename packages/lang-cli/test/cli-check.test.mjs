// `vibe-lang check` (design 7.3, 8, acceptance tests 1, 3, 12, 13): kit, rule and remapped compiler diagnostics.
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { lower } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"
import { checkVirtual, loadLanguage, main } from "../src/index.mjs"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "./support/testing.mjs"

const tweet = scratchProject({ from: tweetFixture() })
const eth = scratchProject({ from: ethFixture() })
after(() => (tweet.cleanup(), eth.cleanup()))
const golden = (name) => readFileSync(new URL(`./cases/${name}`, import.meta.url), "utf8")
const vibeLang = async (root, ...argv) => {
  const io = captureIo(root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const at = (d) => `${d.code} ${d.line}:${d.column}`

test("acceptance 1: bad.tweet gives exactly eight diagnostics in one pass, as JSON, default and terse text", async () => {
  const json = await vibeLang(tweet.root, "check", "cases/bad.tweet", "--json")
  assert.equal(json.code, 1)
  const result = JSON.parse(json.out)
  assert.deepEqual(result.diagnostics.map(at), ["LK0101 9:3", "LK0102 10:9", "TS2322 17:9", "TW2101 18:7", "LK0102 19:12", "LK0210 22:14", "TW2201 27:8", "TW2202 28:6"])
  assert.equal(result.ok, false)
  assert.equal(result.suppressed, 1, "the compiler's TS2741 at 22:14 is suppressed by LK0210")
  assert.deepEqual(result, JSON.parse(golden("bad.json")))
  assert.equal((await vibeLang(tweet.root, "check", "cases/bad.tweet")).out, golden("bad.default.txt"))
  const terse = (await vibeLang(tweet.root, "check", "cases/bad.tweet", "--terse")).out
  assert.equal(terse, golden("bad.terse.txt"))
  assert.equal(terse.trim().split("\n").length, 8)
})

test("acceptance 3: typo.tweet gives TS2552 9:9 and TW2203 14:8", async () => {
  const r = JSON.parse((await vibeLang(tweet.root, "check", "cases/typo.tweet", "--json")).out)
  assert.deepEqual(r.diagnostics.map(at), ["TS2552 9:9", "TW2203 14:8"])
  assert.equal(r.diagnostics[0].origin, "vibe")
  assert.deepEqual(Object.keys(r.diagnostics[0].lowered), ["file", "line", "column"])
})

test("the fixture's examples check clean; --no-typecheck skips the compiler", async () => {
  assert.equal((await vibeLang(tweet.root, "check", "examples/shower-thought.tweet", "examples/launch-thread.tweet", "examples/with-main.tweet")).code, 0)
  const r = JSON.parse((await vibeLang(tweet.root, "check", "cases/bad.tweet", "--json", "--no-typecheck")).out)
  assert.ok(!r.diagnostics.some((d) => d.origin === "vibe"))
})

test("acceptance 12: declaring Voice compiles; a line-1 type error maps to the source column", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  const own = await checkVirtual(loaded, { "own.tweet": "type Voice = { readonly label: string }\nconst mine: Voice = { label: \"mine\" }\nvoice Will {\n  about \"x\"\n}\nexport const both = [mine, Will]\n" })
  assert.deepEqual(own.diagnostics, [])
  const line1 = await checkVirtual(loaded, { "one.tweet": "const n: number = \"s\"\nvoice Will {\n  about \"x\"\n}\n" })
  assert.deepEqual(line1.diagnostics.map((d) => `${d.file} ${at(d)}`), ["one.tweet TS2322 1:7"])
  assert.ok(line1.diagnostics[0].lowered.column > line1.lowered[Object.keys(line1.lowered)[0]].preludeLength)
})

test("acceptance 12: an eth-slice file under its named prelude omits a prelude name it declares itself", async () => {
  const loaded = await loadLanguage({ cwd: eth.root })
  const source = "const Eth = { name: \"mine\" }\nexport const label: string = Eth.name\n"
  const r = await checkVirtual(loaded, { "own.eth": source })
  assert.deepEqual(r.diagnostics.map((d) => d.code), [], "the plug-in is installed, so no diagnostic at all")
  assert.equal(r.ok, true)
  const lowered = Object.values(r.lowered)[0]
  assert.match(lowered.code.slice(0, lowered.preludeLength), /import \{ Local, Mainnet, RequireFailed, type Address/)
  // The core lowerer alone gives only the rewrites-not-applied warning, and omits Eth from the prelude too.
  const core = lower(loaded.language, source, { file: "own.eth" })
  assert.deepEqual(core.diagnostics.map((d) => d.code), ["LK0309"])
  assert.doesNotMatch(core.code.slice(0, core.preludeLength), /\bEth\b/)
})

test("acceptance 13: compiler output is read only through compileProjectSync / parseOutput", () => {
  const src = new URL("../src/", import.meta.url)
  const project = readFileSync(new URL("project.mjs", src), "utf8")
  assert.match(project, /import \{ compileProjectSync \} from "vibelang\/project"/)
  assert.match(readFileSync(new URL("run.mjs", src), "utf8"), /import \{ parseOutput \} from "vibelang\/project"/)
  const kit = join(src.pathname, "..", "..")
  const files = []
  const walk = (dir) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (["node_modules", "test", "fixtures"].includes(n) || n.startsWith(".")) continue; if (statSync(p).isDirectory()) walk(p); else if (/\.mjs$/.test(n)) files.push(p) } }
  for (const p of ["lang", "lang-syntax", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]) walk(join(kit, p))
  assert.ok(files.length > 10)
  for (const file of files) {
    const text = readFileSync(file, "utf8")
    for (const r of runs(text).filter((x) => x.kind === "regex")) assert.doesNotMatch(text.slice(r.start, r.end), DIAGNOSTIC_READER, `${file} holds a compiler-diagnostic regular expression`)
  }
})

// A compiler-diagnostic reader captures a line and a column next to each other (`file(1,2)`, `file:1:2`) or matches
// `error TS...`. (reconcile-1: a lone `(\d+)`, as in a semver parser, is not one.)
const DIAGNOSTIC_READER = /\\\(\\d\+,\\d\+\\\)|error \\?[A-Z]|\(\\d\+\)(,|:|\\\)?,|\\?:)\(\\d\+\)/
test("acceptance 13's check recognises a diagnostic reader and lets a version parser through", () => {
  for (const reader of [String.raw`/^(.*)\((\d+),(\d+)\): error (TS\d+): (.*)$/`, String.raw`/(.+):(\d+):(\d+) - error/`, String.raw`/\(\d+,\d+\)/`, String.raw`/(\d+),(\d+)/`]) assert.match(reader, DIAGNOSTIC_READER, reader)
  for (const other of [String.raw`/^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/`, String.raw`/^(\d+)$/`]) assert.doesNotMatch(other, DIAGNOSTIC_READER, other)
})

test("multi-error recovery: wrong-kind required values and an unclosed body give one diagnostic per defect, no compiler cascade", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  const kinds = await checkVirtual(loaded, { "casc.tweet": "voice Will {\n  about 3\n}\nschedule S {\n  post Nope\n  at 5\n}\n" })
  assert.deepEqual(kinds.diagnostics.map(at), ["LK0102 2:9", "TS2304 5:8", "LK0102 6:6"])
  const open = await checkVirtual(loaded, { "open.tweet": "voice Open {\n  about \"never closed\"\n\nthought T \"x\"\ntweet A from T {\n  voice Open\n}\nvoice Bare {\n" })
  assert.deepEqual(open.diagnostics.map(at), ["LK0006 1:12", "LK0006 8:12"])
  const division = await checkVirtual(loaded, { "incr.tweet": "let a = 1\nexport function f() { return a++ / 2 }\nvoice Will { about \"x\" }\n" })
  assert.deepEqual(division.diagnostics.map(at), [])
  assert.deepEqual(division.declarations.map((d) => d.name), ["Will"])
})

test("a missing input file is a usage error: one line on stderr and exit 2", async () => {
  for (const command of ["check", "compile", "run"]) {
    const r = await vibeLang(tweet.root, command, "nonexist.tweet")
    assert.deepEqual([r.code, r.err], [2, "No such file: nonexist.tweet.\n"], command)
  }
})
