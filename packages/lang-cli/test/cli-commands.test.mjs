// The static command table (D15, D20, acceptance test 5), the dispatcher, explain, schema and loadLanguage.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { COMMAND_HOME, COMMAND_TABLE, EXTENSION_MODULES, kitContext, languageCommands, LanguageLoadError, loadLanguage, main, parseArgs } from "../src/index.mjs"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "./support/testing.mjs"

const tweet = scratchProject({ from: tweetFixture() })
after(() => tweet.cleanup())
const vibeLang = async (root, argv, options) => {
  const io = captureIo(root)
  const code = await main(argv, io, options)
  return { code, out: io.out.join(""), err: io.err.join("") }
}

// Section 11.2, plus `skill --json` (additive, feature 5 audit: the authoring skills' block statuses from the bin), and
// `quality --programs`, `eval-file --model --record` (additive, feature 12 audit).
const SECTION_11_2 = {
  compile: ["out-dir", "stdout", "runtime"], check: ["json", "terse", "strict-rules", "no-typecheck", "runtime"], run: [], build: ["check"], schema: [], explain: [], registry: ["check"],
  fmt: ["check", "write", "vibe"], test: ["update", "live"], grammar: ["lark", "profile", "scope", "exact-limit", "manifest", "tree-sitter", "textmate"], lsp: ["stdio"],
  skill: ["check", "write", "lint", "json"], skills: ["json", "allow-mismatch"], context: ["focus", "budget", "json"], health: ["json", "backlog", "write"], mcp: ["stdio", "http", "run", "live"],
  explainer: ["write"], playground: ["write"], quality: ["seed", "executions", "programs", "json"], bench: ["rounds", "json"], defects: ["write"], "eval-file": ["write", "model", "record"], replay: ["record", "live", "fixture"],
}

test("COMMAND_TABLE has a row for every command and flag of section 11.2, and nothing that edits source", () => {
  assert.deepEqual(Object.fromEntries(COMMAND_TABLE.map((c) => [c.name, c.flags.map((f) => f.name)])), SECTION_11_2)
  for (const c of COMMAND_TABLE) {
    assert.ok(!["fix", "codemod", "migrate", "apply"].includes(c.name), c.name)
    assert.ok(!c.flags.some((f) => ["fix", "codemod", "migrate", "apply"].includes(f.name)), c.name)
    assert.ok(c.usage.startsWith(c.name) && c.summary && c.home?.startsWith("vibelang-lang"), c.name)
  }
  assert.deepEqual(COMMAND_HOME, Object.fromEntries(COMMAND_TABLE.map((c) => [c.name, c.home])))
  assert.deepEqual(COMMAND_TABLE.filter((c) => c.home === "vibelang-lang-cli").map((c) => c.name), ["compile", "check", "run", "build", "schema", "explain", "registry"])
  assert.equal(EXTENSION_MODULES.length, 12)
})

test("a row whose package is not installed says which package to install, and exits 2", async () => {
  const r = await vibeLang(tweet.root, ["fmt"], { extensions: [] })
  assert.equal(r.code, 2)
  assert.equal(r.err, "\"fmt\" needs vibelang-lang-dev. Install it and retry.\n")
  assert.equal((await vibeLang(tweet.root, ["frobnicate"], { extensions: [] })).code, 2)
})

test("an extension command must equal its table row; main refuses to start otherwise", async () => {
  const row = COMMAND_TABLE.find((c) => c.name === "fmt")
  const good = { id: "dev", commands: [{ ...row, run: async ({ io }) => (io.stdout("formatted\n"), 0) }] }
  assert.deepEqual(await vibeLang(tweet.root, ["fmt"], { extensions: [good] }), { code: 0, out: "formatted\n", err: "" })
  const bad = { id: "dev", commands: [{ ...row, usage: "fmt", run: async () => 0 }] }
  assert.equal((await vibeLang(tweet.root, ["fmt"], { extensions: [bad] })).code, 2)
})

test("usage lists the table plus the language's declared commands; the language's own commands must be declared", async () => {
  const help = await vibeLang(tweet.root, ["--help"], { extensions: [] })
  assert.equal(help.code, 0)
  for (const c of [...COMMAND_TABLE.map((c) => c.name), "publish-due", "draft"]) assert.match(help.out, new RegExp(`^  ${c}\\b`, "m"))
  const loaded = await loadLanguage({ cwd: tweet.root })
  assert.deepEqual(languageCommands(loaded.language).map((c) => c.name), ["draft", "lint", "schedule", "publish-due", "daemon", "post", "tweets", "voice", "deck", "prompt"])
  const ctx = await kitContext(loaded, { extensions: [] })
  assert.equal(ctx.bin, "tweet-fixture")
  assert.equal(ctx.commands.length, COMMAND_TABLE.length + 10)
  const undeclared = await vibeLang(tweet.root, ["shout"], { extensions: [], commands: [{ name: "shout", summary: "", usage: "shout", flags: [], run: async () => 0 }] })
  assert.equal(undeclared.code, 2)
  const declared = await vibeLang(tweet.root, ["draft"], { extensions: [], commands: [{ name: "draft", summary: "", usage: "draft", flags: [], run: async ({ io }) => (io.stdout("drafted\n"), 0) }] })
  assert.deepEqual(declared, { code: 0, out: "drafted\n", err: "" })
})

test("parseArgs: booleans, values, numbers, = spelling, -- rest, unknown flags", () => {
  const spec = { name: "x", usage: "x", flags: [{ name: "json", type: "boolean" }, { name: "out-dir", type: "string" }, { name: "rounds", type: "number" }] }
  assert.deepEqual(parseArgs(spec, ["a", "--json", "--out-dir", "o", "--rounds=3", "--", "--json"]), { flags: { json: true, "out-dir": "o", rounds: 3 }, positionals: ["a"], rest: ["--json"] })
  assert.ok(parseArgs(spec, ["--nope"]).error)
  assert.ok(parseArgs(spec, ["--rounds", "x"]).error)
})

test("schema prints the JSON Schema without a language; explain reads codes.json and rule codes", async () => {
  const empty = scratchProject()
  try {
    const schema = await vibeLang(empty.root, ["schema"], { extensions: [] })
    assert.equal(schema.code, 0)
    assert.equal(JSON.parse(schema.out).title, "LanguageDefinition")
    const lk = await vibeLang(empty.root, ["explain", "LK0101"], { extensions: [] })
    assert.equal(lk.code, 0)
    assert.match(lk.out, /^LK0101: Unknown statement key\n/)
    assert.match(lk.out, /\nBad:\n {2}voice Will \{/)
    assert.equal((await vibeLang(empty.root, ["explain", "LK9999"], { extensions: [] })).code, 2)
  } finally {
    empty.cleanup()
  }
  const rule = await vibeLang(tweet.root, ["explain", "TW2201"], { extensions: [] })
  assert.equal(rule.code, 0)
  assert.match(rule.out, /^TW2201: Publish is allowed only when the rubric caps `slop`\./)
  assert.match(rule.out, /Rule publish\/TW2201 on Scheduled\./)
})

test("loadLanguage: a value, a path, a package name, package.json's vibelang field, then ./language.lang", async () => {
  const value = await loadLanguage({ cwd: tweet.root, definition: { kit: 1, name: "tiny", extension: ".tiny", runtime: { module: "tiny" }, forms: {} } })
  assert.equal(value.language.name, "tiny")
  assert.equal((await loadLanguage({ cwd: tweet.root })).language.name, "tweet-fixture")
  assert.equal((await loadLanguage({ cwd: "/", lang: join(tweet.root, "language.lang") })).language.name, "tweet-fixture")
  assert.equal((await loadLanguage({ cwd: "/", lang: ethFixture() })).language.name, "eth-slice")
  assert.equal((await loadLanguage({ cwd: tweet.root, definition: join(tweet.root, "generated/language.json") })).language.name, "tweet-fixture")
  const host = scratchProject({ files: { "package.json": "{\"name\":\"host\",\"type\":\"module\"}" } })
  try {
    rmLink(join(host.root, "node_modules", "tweet-fixture"))
    symlinkSync(tweet.root, join(host.root, "node_modules", "tweet-fixture"))
    assert.equal((await loadLanguage({ cwd: host.root, lang: "tweet-fixture" })).root, tweet.root)
    await assert.rejects(loadLanguage({ cwd: host.root }), (e) => e instanceof LanguageLoadError && e.diagnostics[0].code === "LK0401")
    mkdirSync(join(host.root, "lang"))
    writeFileSync(join(host.root, "language.json"), JSON.stringify({ kit: 1, name: "plain", extension: ".p", runtime: { module: "p" } }))
    assert.equal((await loadLanguage({ cwd: host.root })).language.name, "plain")
    writeFileSync(join(host.root, "language.json"), JSON.stringify({ kit: 1, name: "Bad Name", extension: ".p", runtime: { module: "p" } }))
    await assert.rejects(loadLanguage({ cwd: host.root }), (e) => e instanceof LanguageLoadError && e.diagnostics[0].code === "LK0301")
  } finally {
    host.cleanup()
  }
})
// Feature 9 audit: a project copy whose language.ts cannot resolve vibelang-lang crashed every command with an
// ERR_MODULE_NOT_FOUND stack trace instead of a diagnostic. A legacy language.ts (an ES module calling the IR
// constructor) still loads, so the case stays covered.
test("a definition whose imports do not resolve is LK0401 with the reason, not a stack trace", async () => {
  const definition = readFileSync(join(tweetFixture(), "generated/language.json"), "utf8")
  const copy = scratchProject({ files: { "language.ts": `import { defineLanguage } from "vibelang-lang"\nexport default defineLanguage(${JSON.stringify(JSON.parse(definition).definition)})\n` } })
  try {
    assert.equal((await loadLanguage({ cwd: copy.root })).language.name, "tweet-fixture")
    rmSync(join(copy.root, "node_modules", "vibelang-lang"))
    writeFileSync(join(copy.root, "language.ts"), readFileSync(join(copy.root, "language.ts"), "utf8") + "// edited\n")
    await assert.rejects(loadLanguage({ cwd: copy.root }), (e) => e instanceof LanguageLoadError && e.diagnostics[0].code === "LK0401" && /language\.ts could not be loaded \(Cannot find package 'vibelang-lang'/.test(e.diagnostics[0].text))
    const r = await vibeLang(copy.root, ["check", "--no-typecheck"])
    assert.equal(r.code, 2)
    assert.match(r.err, /^error LK0401: .*language\.ts could not be loaded \(Cannot find package 'vibelang-lang'.*\)\. Install the language's dependencies beside it\.\n$/)
  } finally {
    copy.cleanup()
  }
})

// Plugin-architecture plan, item C: a language is configured through `.lang` text.
test("a .lang syntax error is LK06xx at its text; a kit error in a .lang definition is placed at the .lang text", async () => {
  const lang = scratchProject({ files: { "language.lang": 'language demo {\n  runtime "demo"\n  form greet {\n    field who: string = 12\n  }\n}\nfile "*.demo" { virtual main.ts = demo(self) }\n' } })
  try {
    await assert.rejects(loadLanguage({ cwd: lang.root }), (e) => e instanceof LanguageLoadError && e.diagnostics.map((d) => [d.code, d.file, d.line, d.column]).join() === "LK0305,language.lang,4,23")
    writeFileSync(join(lang.root, "language.lang"), 'language demo {\n  runtime "demo"\n  uses effect\n}\n')
    await assert.rejects(loadLanguage({ cwd: lang.root }), (e) => e instanceof LanguageLoadError && e.diagnostics.map((d) => [d.code, d.file, d.line, d.column]).join() === "LK0608,language.lang,3,3")
    const r = await vibeLang(lang.root, ["check", "--no-typecheck"])
    assert.equal(r.code, 2)
    assert.match(r.err, /^language\.lang:3:3 - error LK0608: `uses` is not a keyword/)
    writeFileSync(join(lang.root, "language.lang"), 'language demo {\n  runtime "demo"\n  form greet { field who: string required }\n}\nfile "*.demo" { virtual main.ts = demo(self) }\n')
    const loaded = await loadLanguage({ cwd: lang.root })
    assert.deepEqual([loaded.language.name, loaded.language.extension, loaded.definitionPath], ["demo", ".demo", join(lang.root, "language.lang")])
  } finally {
    lang.cleanup()
  }
})

function rmLink(path) {
  if (existsSync(path)) throw new Error(`${path} exists`)
}
