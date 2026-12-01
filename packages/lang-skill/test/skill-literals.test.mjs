// The Literals section (feature 4, 5.6): every literal and statement rewrite rule is listed with one example found
// in examples/ and what it lowers to. The matching is tested on a scripted lowering with known segments; the eth
// slice's own section is rendered with whatever lowering the installed kit performs (its full half is reconcile-1's).
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { kitContext, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, scratchProject } from "vibelang-lang-cli/testing"
import { literalExamples, renderSection } from "../src/index.mjs"

const definition = `import { defineLanguage } from "vibelang-lang"
export default defineLanguage({
  kit: 1, name: "units", extension: ".units", runtime: { module: "units" },
  rewrite: {
    literals: [
      { kind: "match", id: "address", match: "0x[0-9a-fA-F]{40}", as: "$lower.str" },
      { kind: "unit", type: "bigint", units: { wei: { decimals: 0 }, ether: { decimals: 18 } } },
      { kind: "match", id: "percent", match: "[0-9]+%", as: "$text" },
    ],
    statements: [{ keyword: "require", pattern: [{ name: "cond", type: "code:expression" }, { lit: "else" }, { name: "message", type: "string" }], as: "if (!($cond)) throw new Error($message.raw)" }],
  },
  forms: {},
})
`
const example = `const fee = 2 ether
const owner = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
const note = "3 ether inside a string is not code"
export function pay(amount: bigint) {
  require amount > 0n else "positive"
}
`
const project = scratchProject({ files: { "language.ts": definition, "examples/a.units": example } })
after(() => project.cleanup())

/** A scripted lowering of `example`: two rewritten tokens as kind-1 segments and a rewritten `require` line. */
function scripted(_loaded, _path, source) {
  const rewrites = [["2 ether", "2000000000000000000n"], ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "\"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48\""]]
  let code = "", at = 0
  const segments = []
  for (const [from, to] of rewrites) {
    const i = source.indexOf(from, at)
    segments.push([code.length, code.length + i - at, at, i, 0])
    code += source.slice(at, i)
    segments.push([code.length, code.length + to.length, i, i + from.length, 1])
    code += to
    at = i + from.length
  }
  code += source.slice(at).replace(`require amount > 0n else "positive"`, `if (!(amount > 0n)) throw new Error("positive")`)
  return { code, segments, preludeLength: 0, declarations: [], diagnostics: [], program: { source, declarations: [] } }
}

test("each rule gets the first example its lowering rewrote; a rule with none is listed without one", async () => {
  const loaded = await loadLanguage({ cwd: project.root })
  const found = await literalExamples(loaded, { lower: scripted })
  assert.deepEqual(found.map((f) => f.example), [
    { from: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", to: "\"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48\"" },
    { from: "2 ether", to: "2000000000000000000n" },
    undefined,
    { from: "require amount > 0n else \"positive\"", to: "if (!(amount > 0n)) throw new Error(\"positive\")" },
  ])
  const section = renderSection(loaded, "literals", { commands: [], bin: "units", examples: {}, literals: found })
  assert.equal(section, [
    "## Literals",
    "",
    "Write these in source; the kit rewrites them in code, never inside strings or comments.",
    "",
    "- address literals (`0x[0-9a-fA-F]{40}`): `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` lowers to `\"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48\"`",
    "- `<number> wei|ether` becomes a bigint: `2 ether` lowers to `2000000000000000000n`",
    "- percent literals (`[0-9]+%`) (no example under examples/ yet)",
    "- `require <cond: code:expression> else <message: string>` statement: `require amount > 0n else \"positive\"` lowers to `if (!(amount > 0n)) throw new Error(\"positive\")`",
  ].join("\n"))
})

test("a definition without `rewrite` has no Literals section", async () => {
  const plain = scratchProject({ files: { "language.ts": definition.replace(/ {2}rewrite: \{[^]*?\n {2}\},\n/, "") } })
  try {
    const loaded = await loadLanguage({ cwd: plain.root })
    assert.equal(loaded.language.definition.rewrite, undefined)
    assert.equal(renderSection(loaded, "literals", { commands: [], bin: "units", examples: {}, literals: [] }), "")
  } finally {
    plain.cleanup()
  }
})

test("the eth slice's Literals section lists every literal and statement rule (read-only lowering of its examples)", async () => {
  const loaded = await loadLanguage({ cwd: ethFixture() })
  const found = await literalExamples(loaded)
  const section = renderSection(loaded, "literals", { ...(await kitContext(loaded, { extensions: [] })), examples: {}, literals: found })
  const lines = section.split("\n").filter((l) => l.startsWith("- "))
  assert.equal(lines.length, 4)
  assert.match(lines[0], /^- address literals/)
  assert.match(lines[1], /^- hash literals/)
  assert.match(lines[2], /^- `<number> wei\|gwei\|ether\|seconds\|minutes\|hours\|days\|weeks` becomes a bigint/)
  assert.match(lines[3], /^- `require <cond: code:expression> else <message: string>` statement in action, query bodies/)
  for (const f of found) if (f.example) assert.notEqual(f.example.from, f.example.to)
})
