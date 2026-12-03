// treeSitterGrammar (design D12, feature 1): the files `build` writes are generated, compiled and run with the
// tree-sitter CLI; the fixture's examples parse with no ERROR or MISSING node, host lines are `passthrough` and the
// queries compile. Skipped, with the reason, only when the tree-sitter CLI or a C compiler is absent.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { compileDefinition } from "vibelang-lang"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { treeSitterGrammar } from "vibelang-lang-grammar"
import { extension } from "vibelang-lang-grammar/ext"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const root = tweetFixture(), L = compileDefinition(readDefinition(join(root, "language.lang")))
const cli = spawnSync("tree-sitter", ["--version"], { encoding: "utf8" }), cc = spawnSync("cc", ["--version"], { encoding: "utf8" })
const missing = cli.error ? `tree-sitter CLI not found (${cli.error.code})` : cc.error ? `no C compiler (${cc.error.code})` : undefined

test("the grammar files: grammar.js, tree-sitter.json and the two queries", () => {
  const files = treeSitterGrammar(L)
  assert.deepEqual(Object.keys(files), ["grammar.js", "tree-sitter.json", "queries/highlights.scm", "queries/injections.scm"])
  assert.match(files["grammar.js"], /name: "tweet_fixture"/)
  assert.match(files["grammar.js"], /passthrough: \$ => token\(prec\(-1, \/\[\^\\n\]\+\/\)\)/)
  assert.match(files["grammar.js"], /Known limit: a form\n\/\/ keyword at the start of a line inside a host function body/)
  assert.match(files["grammar.js"], /voice: \$ => seq\(alias\(token\(prec\(2, seq\(optional\(seq\("export"/)
  assert.match(files["queries/injections.scm"], /\(#set! injection.language "vibe"\)\n  \(#set! injection.combined\)/)
  const config = JSON.parse(files["tree-sitter.json"])
  assert.equal(config.grammars[0].scope, "source.tweet-fixture")
  assert.deepEqual(config.grammars[0]["file-types"], ["tweet"])
})

test("tree-sitter generates, builds and parses the examples with no ERROR or MISSING node", { skip: missing }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "lang-grammar-ts-"))
  try {
    const loaded = { language: L, root, definitionPath: join(root, "language.lang") }
    const files = await extension.generators.find((g) => g.id === "tree-sitter").generate({ loaded })
    for (const f of files) {
      const path = join(dir, f.path.replace(/^generated\/tree-sitter\//, ""))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, f.content)
    }
    const run = (args) => spawnSync("tree-sitter", args, { cwd: dir, encoding: "utf8", timeout: 240_000 })
    const gen = run(["generate"])
    assert.equal(gen.status, 0, gen.stderr)
    const build = run(["build", "-o", join(dir, "parser.so"), "."])
    assert.equal(build.status, 0, build.stderr)
    const lib = ["--lib-path", join(dir, "parser.so"), "--lang-name", "tweet_fixture"]
    const examples = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".tweet")).sort().map((f) => join(root, "examples", f))
    assert.equal(examples.length, 3)
    for (const file of examples) {
      const parsed = run(["parse", ...lib, file])
      assert.equal(parsed.status, 0, `${file}: ${parsed.stdout}${parsed.stderr}`)
      assert.doesNotMatch(parsed.stdout, /ERROR|MISSING/, file)
      assert.match(parsed.stdout, /\(voice /)
    }
    const withMain = run(["parse", ...lib, join(root, "examples", "with-main.tweet")]).stdout
    assert.match(withMain, /\(passthrough \[6, 0\] - \[6, 49\]\)/, "a host import line is passthrough")
    assert.match(withMain, /inline: \(string /)
    const bad = run(["parse", ...lib, join(root, "cases", "bad.tweet")])
    assert.match(bad.stdout, /ERROR|MISSING/, "a broken program does show ERROR nodes, so the check above is not vacuous")
    for (const query of ["highlights", "injections"]) {
      const q = run(["query", ...lib, join("queries", `${query}.scm`), join(root, "examples", "with-main.tweet")])
      assert.equal(q.status, 0, `${query}: ${q.stderr}`)
      assert.match(q.stdout, query === "injections" ? /injection\.content/ : /capture: \d+ - keyword/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
