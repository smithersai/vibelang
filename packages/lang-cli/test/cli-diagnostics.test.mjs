// Feature 10 (diagnostics for repair loops), as the audit ran it: the JSON golden byte for byte, the eth slice's
// goldens, `--json --terse` as a usage error, the undecided count's wording, loader codes in `explain`, and the
// Bad/Good examples of codes.json, each checked against a fixture.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import CODES from "vibelang-lang/codes.json" with { type: "json" }
import { checkRegistry, checkVirtual, loadLanguage, main } from "../src/index.mjs"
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

test("bad.tweet --json prints the committed golden byte for byte", async () => {
  const r = await vibeLang(tweet.root, "check", "cases/bad.tweet", "--json")
  assert.equal(r.code, 1)
  assert.equal(r.out, golden("bad.json"))
})

test("bad.eth: JSON, default and terse output match their goldens byte for byte, and every code explains", async () => {
  const json = await vibeLang(eth.root, "check", "cases/bad.eth", "--json")
  assert.equal(json.code, 1)
  assert.equal(json.out, golden("bad.eth.json"))
  const codes = JSON.parse(json.out).diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)
  assert.deepEqual(codes, ["LK0110 3:14", "LK0110 4:15", "LK0104 9:8", "LK0105 12:8", "SOL 18:5", "ES2101 22:7", "LK0006 26:12"])
  assert.equal((await vibeLang(eth.root, "check", "cases/bad.eth")).out, golden("bad.eth.default.txt"))
  const terse = await vibeLang(eth.root, "check", "cases/bad.eth", "--terse")
  assert.equal(terse.out, golden("bad.eth.terse.txt"))
  assert.equal(terse.out.trim().split("\n").length, codes.length)
  // A repair loop looks up every code it is given, the loader's own included.
  for (const code of new Set(codes.map((c) => c.split(" ")[0]))) {
    const r = await vibeLang(eth.root, "explain", code)
    assert.equal(r.code, 0, `explain ${code}: ${r.err}`)
    assert.match(r.out, new RegExp(`^${code}: \\S`))
  }
})

test("explain reads a loader's own codes from the hooks module, with its examples", async () => {
  const sol = await vibeLang(eth.root, "explain", "SOL")
  assert.equal(sol.code, 0, sol.err)
  assert.match(sol.out, /^SOL: Solidity compiler error\n\n.*solidity.*\n/)
  assert.match(sol.out, /\nBad:\n {2}contract /)
  assert.equal((await vibeLang(eth.root, "explain", "vyp")).code, 0, "codes are matched case-insensitively")
  // The loader codes' examples are checked like those of codes.json: Bad raises the code, Good checks clean.
  const loaded = await loadLanguage({ cwd: eth.root })
  for (const [code, c] of Object.entries(loaded.hooks.codes).filter(([, c]) => c.bad)) {
    const bad = await checkVirtual(loaded, { "x.eth": `${c.bad}\n` }, { typecheck: false })
    assert.deepEqual(bad.diagnostics.map((d) => `${d.code} ${d.origin}`), [`${code} loader`], `${code} Bad`)
    assert.deepEqual((await checkVirtual(loaded, { "x.eth": `${c.good}\n` })).diagnostics, [], `${code} Good`)
  }
  // Without the language there is no hooks module, so the code is unknown.
  assert.deepEqual([(await vibeLang(tweet.root, "explain", "SOL")).code, (await vibeLang(tweet.root, "explain", "SOL")).err], [2, "Unknown code SOL.\n"])
})

test("check --json --terse is a usage error: the two modes are exclusive", async () => {
  const r = await vibeLang(tweet.root, "check", "cases/bad.tweet", "--json", "--terse")
  assert.equal(r.code, 2)
  assert.equal(r.out, "")
  assert.match(r.err, /--json and --terse/)
})

test("the undecided count on stderr agrees in number", async () => {
  writeFileSync(join(tweet.root, "one.tweet"), "schedule S {\n  post Later\n  at \"2026-12-02 09:00 America/Los_Angeles\"\n}\nthought T \"x\"\ntweet Later from T {\n  stages gate\n}\n")
  const one = await vibeLang(tweet.root, "check", "one.tweet", "--no-typecheck")
  assert.match(one.err, /^1 rule check could not be decided at compile time\./)
  writeFileSync(join(tweet.root, "two.tweet"), "schedule S {\n  post Later\n  at \"2026-12-02 09:00 America/Los_Angeles\"\n}\n")
  const two = await vibeLang(tweet.root, "check", "two.tweet", "--no-typecheck")
  assert.match(two.err, /^2 rule checks could not be decided at compile time\./)
})

// Every code whose repair is an edit of the program has an example pair checked here: `check` raises them on program
// text, LK0109 included (a loader that fails, as `abi` does on a `from` file that does not exist). LK0506 (a corpus
// program's marker) and LK0508 (package.json) have pairs checked by health and by registry --check. The rest have
// none: LK0108 is raised on a program but its repair is in the hook or plug-in whose output has the wrong number of
// line breaks, LK0201 is reserved and never raised, LK0203 and LK03xx are reported on the language definition, LK040x
// on the project (definition, generated files, skill, compiler), and LK0501-LK0505 and LK0507 on documents and extern
// conformance.
const PROGRAM_CODES = ["LK0001", "LK0002", "LK0003", "LK0004", "LK0005", "LK0006", "LK0007", "LK0008", "LK0101", "LK0102", "LK0103", "LK0104", "LK0105", "LK0106", "LK0107", "LK0109", "LK0110", "LK0111", "LK0202", "LK0210", "LK0211"]
const ETH_CODES = ["LK0109", "LK0110", "LK0111"]
// A Bad example that names a file is checked with files allowed: under noFiles it would be LK0111 instead.
const FILE_CODES = ["LK0109"]
const TOOL_CODES = ["LK0506", "LK0508"]

test("every code a program can raise has a Bad and a Good example in codes.json", () => {
  for (const code of [...PROGRAM_CODES, ...TOOL_CODES]) assert.ok(CODES[code].bad && CODES[code].good, code)
})

test("each Bad example raises its code and each Good example checks clean, compiler included", async () => {
  const loaded = { tweet: await loadLanguage({ cwd: tweet.root }), eth: await loadLanguage({ cwd: eth.root }) }
  const examples = Object.entries(CODES).filter(([code, c]) => c.bad && !TOOL_CODES.includes(code))
  assert.deepEqual(examples.map(([code]) => code).filter((c) => !PROGRAM_CODES.includes(c)), [], "an example of a code that is not a program's")
  // One project per example: an example stands alone, so names of another example cannot resolve or collide.
  for (const [code, c] of examples) {
    const lang = ETH_CODES.includes(code) ? "eth" : "tweet", file = { [`x.${lang}`]: `${c.bad}\n` }
    const bad = await checkVirtual(loaded[lang], file, { typecheck: false, noFiles: !FILE_CODES.includes(code), strictRules: true })
    assert.ok(bad.diagnostics.some((d) => d.code === code), `${code} Bad gives ${bad.diagnostics.map((d) => d.code).join(", ") || "nothing"}`)
    const good = await checkVirtual(loaded[lang], { [`x.${lang}`]: `${c.good}\n` }, { noFiles: true, strictRules: true })
    assert.deepEqual(good.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`), [], `${code} Good`)
  }
})

test("LK0508's example is a package.json fragment: Bad fails registry --check, Good passes", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  const pkg = JSON.parse(readFileSync(join(tweetFixture(), "package.json"), "utf8"))
  const registry = (example) => {
    writeFileSync(join(tweet.root, "package.json"), JSON.stringify({ ...pkg, vibelang: { ...pkg.vibelang, ...JSON.parse(example).vibelang } }))
    return checkRegistry(loaded).map((d) => d.code)
  }
  try {
    assert.ok(registry(CODES.LK0508.bad).includes("LK0508"))
    assert.deepEqual(registry(CODES.LK0508.good), [])
  } finally {
    writeFileSync(join(tweet.root, "package.json"), JSON.stringify(pkg, null, 2))
  }
})
