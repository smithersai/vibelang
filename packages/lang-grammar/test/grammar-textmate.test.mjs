// textmateGrammar (design D12): `source.<name>` tokenised with vscode-textmate and vscode-oniguruma, the way VS Code
// does it, with the repository's own `source.vibe` grammar (editors/vscode) resolving the host-text include.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { compileDefinition } from "vibelang-lang"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { textmateGrammar } from "vibelang-lang-grammar"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const require = createRequire(import.meta.url)
const textmate = require("vscode-textmate"), onig = require("vscode-oniguruma")
const root = tweetFixture(), L = compileDefinition(readDefinition(join(root, "language.lang"))), mine = textmateGrammar(L)
const vibePath = new URL("../../../editors/vscode/syntaxes/VibeLang.tmLanguage.json", import.meta.url)
const vibe = existsSync(vibePath) ? JSON.parse(readFileSync(vibePath, "utf8")) : undefined

async function tokenizer() {
  await onig.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer)
  const registry = new textmate.Registry({
    onigLib: Promise.resolve({ createOnigScanner: (p) => new onig.OnigScanner(p), createOnigString: (s) => new onig.OnigString(s) }),
    loadGrammar: async (scope) => scope === mine.scopeName ? textmate.parseRawGrammar(JSON.stringify(mine), "mine.json") : scope === "source.vibe" && vibe ? textmate.parseRawGrammar(JSON.stringify(vibe), "vibe.json") : null,
  })
  const grammar = await registry.loadGrammar(mine.scopeName)
  return (text) => {
    let stack = textmate.INITIAL
    return text.split("\n").map((line) => {
      const r = grammar.tokenizeLine(line, stack)
      stack = r.ruleStack
      return r.tokens.map((t) => ({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes }))
    })
  }
}
const scoped = (lines, text) => lines.flat().filter((t) => t.text === text).map((t) => t.scopes.at(-1))

test("the grammar is source.<name>, includes source.vibe and uses TypeScript scope names", () => {
  assert.equal(mine.scopeName, "source.tweet-fixture")
  assert.deepEqual(mine.fileTypes, ["tweet"])
  assert.deepEqual(mine.patterns.at(-1), { include: "source.vibe" })
  const names = JSON.stringify(mine).match(/"name":"[^"]+"/g).map((n) => n.slice(8, -1)).filter((n) => n !== "tweet-fixture")
  for (const n of names) assert.match(n, /\.ts$/, n)
})

test("vscode-textmate tokenises the examples: keywords, names, keys, enum words, strings, numbers, comments", async () => {
  const tokenize = await tokenizer()
  const shower = tokenize(readFileSync(join(root, "examples", "shower-thought.tweet"), "utf8"))
  assert.deepEqual(scoped(shower, "voice")[0], "storage.type.ts")
  assert.ok(scoped(shower, "Will").includes("entity.name.type.ts"))
  assert.ok(scoped(shower, "about").includes("variable.other.property.ts"))
  assert.ok(scoped(shower, "sounds like").includes("variable.other.property.ts"))
  assert.ok(scoped(shower, "240").includes("constant.numeric.decimal.ts"))
  assert.ok(shower[0].every((t) => t.scopes.includes("comment.line.double-slash.ts")))
  assert.ok(shower.flat().some((t) => t.scopes.at(-1) === "string.quoted.double.ts" && t.text.startsWith("parking lots")))
  const launch = tokenize(readFileSync(join(root, "examples", "launch-thread.tweet"), "utf8"))
  assert.ok(scoped(launch, "slop").includes("variable.other.constant.ts"), "an enum word in a rubric gate")
  assert.ok(scoped(launch, ">=").includes("keyword.operator.ts"))
  assert.ok(scoped(launch, "from").includes("keyword.control.from.ts"))
})

test("host text is handed to source.vibe", { skip: vibe ? false : "editors/vscode/syntaxes/VibeLang.tmLanguage.json is not in this checkout" }, async () => {
  const tokenize = await tokenizer()
  const lines = tokenize(readFileSync(join(root, "examples", "with-main.tweet"), "utf8"))
  assert.ok(scoped(lines, "import").includes("keyword.control.import.ts"))
  assert.ok(scoped(lines, "function").includes("storage.type.function.ts"))
  assert.equal(scoped(lines, "tweet")[0], "storage.type.ts", "a form after host text is still a form")
})
