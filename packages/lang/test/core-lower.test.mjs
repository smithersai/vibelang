// Lowering (design 7.1, 7.2): byte-equality with the hand-written lowerer's goldens, the namespaced prelude on
// line 1, line preservation, the segment map, and the LK0309 seam for code-bearing declarations.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { lower, parse, positionAt, toLowered, toSource } from "../src/index.mjs"
import { countNewlines } from "../src/scan.mjs"
import { eth, fixtureDir, read, tweet } from "./support.mjs"

const goldens = new URL("./cases/tweet/", import.meta.url)
const NAMES = ["lower-test", "shower-thought", "launch-thread", "with-main"]

/** The one normalisation of design 5.3: drop the kit's prelude and `<namespace>.` prefixes; drop the reference's footer imports. */
export function normalise(lowered, reference, source) {
  const kit = lowered.code.slice(lowered.preludeLength).replaceAll(`${lowered.imports.namespace}.`, "")
  let ref = reference.replace(/(import (type )?\{ [^}]* \} from "fucorytweetlang"\n)+$/, "")
  if (!source.endsWith("\n")) ref = ref.replace(/\n$/, "")
  return { kit, ref }
}

for (const name of NAMES) {
  test(`${name}: lowered text and declaration index equal the hand-written lowerer's after the normalisation`, () => {
    const source = readFileSync(new URL(`${name}.tweet`, goldens), "utf8")
    const reference = readFileSync(new URL(`${name}.reference.vibe`, goldens), "utf8")
    const l = lower(tweet, source)
    assert.deepEqual(l.diagnostics, [])
    const { kit, ref } = normalise(l, reference, source)
    assert.equal(kit, ref)
    const declarations = JSON.parse(readFileSync(new URL(`${name}.reference.json`, goldens), "utf8")).declarations
    assert.deepEqual(l.declarations.map(({ kind, name, line, exported }) => ({ kind, name, line, exported })), declarations)
  })
}

test("the prelude is one namespace import at the start of line 1, and no line moves", () => {
  const source = "voice Will {\n  about \"x\"\n}\nthought Joke \"a DSL wrote this tweet\"\ntweet DslJoke from Joke { voice Will; variants 3 }\n"
  const l = lower(tweet, source)
  assert.equal(l.code.slice(0, l.preludeLength), "import * as __tweetfixture from \"tweet-fixture\"; ")
  assert.equal(countNewlines(l.code), countNewlines(source))
  assert.equal(l.code.split("\n")[4], "export const DslJoke: __tweetfixture.TweetSpec = { name: \"DslJoke\", thought: Joke, voice: Will, format: \"single\", max: 280, variants: 3, rubric: __tweetfixture.DEFAULT_RUBRIC, model: __tweetfixture.DEFAULT_MODEL, search: [] }")
  assert.deepEqual(l.imports, { module: "tweet-fixture", namespace: "__tweetfixture", values: [], types: [] })
})

test("a file with no form lowers to itself with no prelude", () => {
  const source = "export const x = 1\n// voice Will {}\n"
  const l = lower(tweet, source)
  assert.equal(l.code, source)
  assert.equal(l.preludeLength, 0)
})

test("declaring a type name the footer used to import is fine; declaring the namespace is LK0107", () => {
  assert.deepEqual(lower(tweet, "type Voice = string\nvoice Will { about \"x\" }\n").diagnostics, [])
  const l = lower(tweet, "const __tweetfixture = 1\nvoice Will { about \"x\" }\n", { file: "x.tweet" })
  assert.deepEqual(l.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["LK0107 1:7"])
})

test("segments are sorted and disjoint; keys map to their values and names to the name token", () => {
  const source = "voice Will {\n  about \"Builds compilers.\"\n  never \"a\", \"b\"\n}\n"
  const l = lower(tweet, source)
  for (let i = 1; i < l.segments.length; i++) assert.ok(l.segments[i][0] >= l.segments[i - 1][1])
  const code = l.code
  const nameAt = toSource(l, code.indexOf("Will"))
  assert.deepEqual([nameAt.line, nameAt.column, nameAt.exact], [1, 7, true])
  const aboutKey = toSource(l, code.indexOf("about:"))
  assert.deepEqual([aboutKey.line, aboutKey.column], [2, 9])
  const second = toSource(l, code.indexOf("\"b\""))
  assert.deepEqual([second.line, second.column], [3, 14])
  const synth = toSource(l, code.indexOf("export"))
  assert.deepEqual([synth.line, synth.column, synth.exact], [1, 7, false])
  const back = toLowered(l, source.indexOf("\"a\""))
  assert.equal(code.slice(back.offset, back.offset + 3), "\"a\"")
})

test("a source span emitted twice maps to its verbatim copy: a name goes to the constant, not the quoted `name`", () => {
  const source = "voice Will {\n  about \"x\"\n  never \"small\"\n}\n"
  const l = lower(tweet, source), name = source.indexOf("Will"), word = source.indexOf("\"small\"")
  assert.equal(l.segments.filter(([, , ss, se]) => name >= ss && name < se).length, 2, "the name is emitted as the constant and as `name: \"Will\"`")
  const to = toLowered(l, name + 2)
  assert.equal(to.offset, l.code.indexOf("const Will") + 8)
  assert.equal(toLowered(l, toSource(l, to.offset).offset).offset, to.offset)
  // `never: ` is anchored to the first value and has its length; the value itself is the verbatim copy.
  assert.equal(l.code.slice(toLowered(l, word).offset, toLowered(l, word).offset + 7), "\"small\"")
})

test("the width offset: a position on line 1 maps to the source column minus the prelude width", () => {
  const source = "const n: number = \"s\"\nvoice Will { about \"x\" }\n"
  const l = lower(tweet, source)
  const lowered = positionAt(l.code, l.code.indexOf("n: number"))
  const mapped = toSource(l, lowered)
  assert.deepEqual([mapped.line, mapped.column, mapped.exact], [1, 7, true])
  assert.equal(lowered.column - mapped.column, l.preludeLength)
  assert.deepEqual([toSource(l, 3).line, toSource(l, 3).column, toSource(l, 3).exact], [1, 1, false])
})

test("a declaration with errors is still emitted, bad fields treated as absent", () => {
  const l = lower(tweet, "tweet T \"x\" {\n  variants 2.5\n}\n")
  assert.deepEqual(l.diagnostics.map((d) => d.code), ["LK0102"])
  assert.match(l.code, /variants: 6/)
})

test("a required field whose value was wrong is emitted as null! so the compiler does not add a missing-property error", () => {
  const l = lower(tweet, "voice Will {\n  about 3\n}\n")
  assert.deepEqual(l.diagnostics.map((d) => d.code), ["LK0102"])
  assert.match(l.code, /export const Will: __tweetfixture\.Voice = \{ name: "Will", about: null!, never: \[\], examples: \[\] \}\n\n\n$/)
  assert.doesNotMatch(lower(tweet, "voice Will {\n  about \"x\"\n}\n").code, /null!/)
})

test("eth slice: the named prelude is always emitted and omits names the file declares", () => {
  const l = lower(eth, "const Eth = 1\nexport const fee = 2n\n")
  assert.equal(l.code.slice(0, l.preludeLength), "import * as __eth from \"eth-slice\"; import { Local, Mainnet, RequireFailed, type Address, type Hex, type Fx } from \"eth-slice\"; ")
  assert.deepEqual(l.imports.values, ["Local", "Mainnet", "RequireFailed"])
  assert.deepEqual(l.diagnostics.map((d) => [d.code, d.category]), [["LK0309", "warning"]])
})

test("eth slice: without vibelang-lang-code every code-bearing declaration is LK0309 and lowers to blank lines", () => {
  for (const file of ["examples/ledger.eth", "examples/units.eth"]) {
    const source = read(new URL(file, fixtureDir("eth")))
    const l = lower(eth, source, { file })
    const program = parse(eth, source)
    const errors = l.diagnostics.filter((d) => d.category === "error")
    assert.deepEqual(errors.map((d) => d.code), program.declarations.map(() => "LK0309"), file)
    assert.equal(countNewlines(l.code), countNewlines(source))
    for (const d of l.declarations) assert.equal(l.code.slice(d.lowered.start, d.lowered.end).trim(), "", `${d.name} is blank`)
  }
})

test("the LowerPlugin seam: a plug-in emits what the core does not, and broken line counts are LK0108", () => {
  const plugin = (text) => ({ id: "test", rewrite: ({ text: t }) => ({ text: t, segments: [], diagnostics: [] }), emit: ({ declaration }) => ({ text: text(declaration), segments: [] }) })
  const source = "query Q {\n  return 1n\n}\n"
  const good = lower(eth, source, { plugins: [plugin((d) => `export const ${d.name} = 1\n\n`)] })
  assert.equal(good.code.slice(good.preludeLength), "export const Q = 1\n\n\n")
  assert.equal(good.diagnostics.length, 0)
  const broken = lower(eth, source, { plugins: [plugin(() => "x")] })
  assert.deepEqual(broken.diagnostics.map((d) => d.code), ["LK0108"])
})

test("a repeat pattern field that falls back to its default is emitted as a list, so recovery keeps later errors", () => {
  const empty = lower(tweet, "rubric R {\n}\n")
  assert.deepEqual(empty.diagnostics, [])
  assert.match(empty.code, /export const R: __tweetfixture\.Rubric = \{ name: "R", gates: \[\] \}\n\n$/)
  const bad = lower(tweet, "rubric R {\n  hook >= banana\n}\n")
  assert.deepEqual(bad.diagnostics.map((d) => d.code), ["LK0103"])
  assert.match(bad.code, /gates: \[\] \}/)
  const two = lower(tweet, "rubric R {\n  slop <= 2\n  hook >= 3\n}\n")
  assert.match(two.code, /gates: \[\{ dimension: "slop", op: "<=", value: 2 \}, \{ dimension: "hook", op: ">=", value: 3 \}\] \}/)
})
