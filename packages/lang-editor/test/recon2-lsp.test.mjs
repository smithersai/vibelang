// reconcile-2 (design 15.4): the LSP proxy on a fully built scratch copy of each fixture with every extension
// installed. Formatting a file re-prints its forms and leaves every code island byte for byte (the eth slice's
// action, query and prop bodies; the tweet fixture has none); a type error on line 1 behind the prelude lands on
// the source column; the ontology rules are reported, computed in memory (reconcile-2 gave lang-editor its
// vibelang-lang-ontology link), so no change writes temporary files under .vibelang/tmp.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { parse } from "vibelang-lang"
import { loadLanguage, lowerFile } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { formatProgram } from "vibelang-lang-dev/format"
import { BIN, applyEdits, at, startClient } from "./fixtures/lsp/client.mjs"

const CASES = {
  tweet: {
    example: "examples/shower-thought.tweet", noise: ["  max 240\n", "  max     240\n"],
    line1: "const early: number = \"not a number\"\nvoice Early {\n  about \"Declared so the file has a prelude in front of line 1.\"\n}\n",
    rules: ["18:7 TW2101", "27:8 TW2201", "28:6 TW2202"],
  },
  eth: {
    example: "examples/ledger.eth", noise: ["  key address\n  implements Coin\n", "  key     address\n  implements Coin\n"],
    line1: readFileSync(new URL("fixtures/lsp/eth/line1.eth", import.meta.url), "utf8"),
    rules: ["22:7 ES2101"],
  },
}

/** Every code island of a program as text, in source order: code fields, island values and code-bearing bodies. */
function islands(language, text) {
  const out = []
  for (const d of parse(language, text).declarations) {
    for (const s of Object.values(d.fields)) if (s.state === "code") out.push(s.island.text)
    for (const st of d.statements) for (const v of [...st.values, ...Object.values(st.parts ?? {})]) if (v.kind === "code") out.push(v.text)
  }
  return [...new Set(out)]
}

for (const [lang, from] of Object.entries(fixtures())) {
  const c = CASES[lang]
  test(`${lang}: formatting, the line-1 column and in-memory ontology on a fully built tree`, { timeout: 600_000 }, async () => {
    const s = scratchProject({ from, files: { [`lsp/recon2-line1${from.endsWith("eth") ? ".eth" : ".tweet"}`]: c.line1 } })
    let client
    try {
      const build = spawnSync(process.execPath, [BIN, "build"], { cwd: s.root, encoding: "utf8", timeout: 300_000 })
      assert.equal(build.status, 0, build.stderr)
      const loaded = await loadLanguage({ cwd: s.root }), L = loaded.language
      client = startClient(s.root)
      await client.initialize()

      // Formatting: the noisy statement is printed back; islands are untouched.
      const original = readFileSync(join(s.root, c.example), "utf8"), noisy = original.replace(...c.noise)
      assert.notEqual(noisy, original)
      client.open(c.example, noisy)
      await client.published(c.example)
      const edits = await client.result("textDocument/formatting", { textDocument: { uri: client.uri(c.example) }, options: { tabSize: 2, insertSpaces: true } })
      const formatted = applyEdits(noisy, edits)
      assert.equal(formatted, formatProgram(L, noisy))
      assert.equal(formatted, original, "the spacing noise is printed back to the example as written")
      const before = islands(L, noisy)
      assert.deepEqual(islands(L, formatted), before)
      if (lang === "eth") {
        assert.ok(before.length >= 4, `the example has code islands (${before.length})`)
        for (const island of before) assert.ok(formatted.includes(island), "each island is byte-identical after formatting")
      } else assert.equal(before.length, 0, "the tweet fixture has no code-bearing forms")

      // Line 1 behind the prelude.
      const rel = `lsp/recon2-line1${L.extension}`, text = client.open(rel)
      const lowered = await lowerFile(loaded, join(s.root, rel), text, { file: rel })
      assert.ok(lowered.preludeLength > 0)
      const e = (await client.published(rel)).find((d) => d.code === "TS2322")
      assert.ok(e, "the compiler's TS2322 is published")
      assert.equal(at(e.range), "1:7", `lowered column ${lowered.preludeLength + 7} is source column 7`)

      // Ontology rules of cases/bad.*, also after an edit; no temporary project is written for them.
      const bad = `cases/bad${L.extension}`, badText = client.open(bad)
      const rules = (await client.published(bad)).filter((d) => c.rules.some((r) => r.endsWith(` ${d.code}`))).map((d) => `${at(d.range)} ${d.code}`)
      assert.deepEqual(rules, c.rules)
      client.notify("textDocument/didChange", { textDocument: { uri: client.uri(bad), version: 2 }, contentChanges: [{ text: `${badText}\n` }] })
      const again = (await client.published(bad, 2)).filter((d) => c.rules.some((r) => r.endsWith(` ${d.code}`))).map((d) => `${at(d.range)} ${d.code}`)
      assert.deepEqual(again, c.rules)
      assert.ok(!existsSync(join(s.root, ".vibelang", "tmp")), "no .vibelang/tmp: the ontology ran in memory")
    } finally {
      if (client) assert.equal(await client.close(), 0)
      s.cleanup()
    }
  })
}
