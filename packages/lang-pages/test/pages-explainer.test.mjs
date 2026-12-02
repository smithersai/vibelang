// The explainer page (feature 15, design 14) on both fixture languages (D28): the diagram draws exactly the graph,
// every example is a fresh lowering, the page is self-contained and byte-stable.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { parse } from "vibelang-lang"
import { declaredOntology } from "vibelang-lang-ontology"
import { loadLanguage, lowerFile } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { countTokens } from "vibelang-lang-cli/tokens"
import { harvestExamples } from "vibelang-lang-skill"
import { explainerGraph, explainerHtml } from "vibelang-lang-pages"
import { absolutePaths, elements, externalReferences, unescape } from "./fixtures/pages/support.mjs"

const trim = (text) => text.replace(/^(?:[ \t]*\n)+/, "").trimEnd().split("\n").filter((l) => l.trim()).join("\n")

for (const [name, dir] of Object.entries(fixtures())) {
  describe(`explainer: ${name} fixture`, () => {
    let project, loaded, html, programs, graph
    before(async () => {
      project = scratchProject({ from: dir })
      loaded = await loadLanguage({ cwd: project.root })
      html = await explainerHtml(loaded)
      const files = readdirSync(join(project.root, "examples")).filter((f) => f.endsWith(loaded.language.extension)).sort()
      programs = files.map((f) => parse(loaded.language, readFileSync(join(project.root, "examples", f), "utf8"), { file: `examples/${f}`, hooks: loaded.hooks }))
      graph = declaredOntology(loaded.language, programs)
    })
    after(() => project.cleanup())

    test("the SVG draws one node per object type and one edge per link of the graph", () => {
      const svg = /<svg [^>]*data-nodes="(\d+)" data-edges="(\d+)"[^>]*>([\s\S]*?)<\/svg>/.exec(html)
      assert.ok(svg, "one svg diagram")
      const nodes = [...svg[3].matchAll(/<g class="node( declared)?" data-type="([^"]+)">/g)]
      const edges = [...svg[3].matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)" data-field="([^"]+)">/g)]
      assert.equal(nodes.length, graph.objects.length)
      assert.equal(edges.length, graph.links.length)
      assert.equal(Number(svg[1]), graph.objects.length)
      assert.equal(Number(svg[2]), graph.links.length)
      assert.deepEqual(nodes.map((m) => unescape(m[2])).sort(), graph.objects.map((o) => o.type).sort())
      assert.deepEqual(nodes.filter((m) => m[1]).map((m) => m[2]).sort(), graph.objects.filter((o) => o.declared).map((o) => o.type).sort())
      assert.deepEqual(edges.map((m) => `${m[1]}.${m[3]}->${m[2]}`).sort(), graph.links.map((l) => `${l.from}.${l.field}->${l.to}`).sort())
      assert.ok(graph.objects.length > 0 && graph.links.length > 0, "the fixture has a non-empty graph")
      // The page's own graph function agrees with the independent one above.
      const own = explainerGraph(loaded)
      assert.deepEqual(own.objects.map((o) => o.type), graph.objects.map((o) => o.type))
      assert.equal(own.links.length, graph.links.length)
    })

    test("every form has a section and every example equals a fresh lowering", async () => {
      const harvested = await harvestExamples(loaded)
      const sources = elements(html, "pre", "example-source"), lowered = elements(html, "pre", "example-lowered")
      for (const form of loaded.language.forms) assert.ok(html.includes(`<section class="form" id="form-${form.id}">`), `section for ${form.id}`)
      assert.deepEqual(lowered.map((e) => e.data.form), loaded.language.forms.filter((f) => harvested[f.id]).map((f) => f.id))
      assert.equal(lowered.length, loaded.language.forms.length, "the fixture has a checked example for every form")
      for (const [i, shown] of lowered.entries()) {
        const ex = harvested[shown.data.form], path = join(project.root, shown.data.file), source = readFileSync(path, "utf8")
        const fresh = await lowerFile(loaded, path, source, { file: shown.data.file })
        const span = fresh.declarations.find((d) => d.name === shown.data.name).lowered
        assert.equal(shown.text, trim(fresh.code.slice(span.start, span.end)), `${shown.data.form}: the lowered line is a fresh lowering`)
        assert.equal(shown.text, ex.lowered)
        assert.equal(sources[i].text, ex.source)
        assert.ok(source.includes(fresh.program.source.slice(fresh.program.declarations.find((d) => d.name === shown.data.name).start, fresh.program.declarations.find((d) => d.name === shown.data.name).end)))
        assert.equal(fresh.diagnostics.filter((d) => d.category === "error").length, 0, `${shown.data.file} lowers clean`)
      }
    })

    test("before/after panels hold each example and its fresh lowering, with true token counts", async () => {
      const before = elements(html, "pre", "before"), afterPanels = elements(html, "pre", "after")
      const files = programs.map((p) => p.file)
      assert.deepEqual(before.map((e) => e.data.file), files)
      for (const [i, file] of files.entries()) {
        const source = readFileSync(join(project.root, file), "utf8"), fresh = await lowerFile(loaded, join(project.root, file), source, { file })
        assert.equal(before[i].text, source)
        assert.equal(afterPanels[i].text, fresh.code)
        assert.equal(Number(afterPanels[i].data.tokens), countTokens(fresh.code))
        assert.ok(html.includes(`${countTokens(source)} tokens written, ${countTokens(fresh.code)} tokens lowered`))
      }
    })

    test("the rule list names every rule; actions carry their tier, capabilities and rules in the diagram", () => {
      const rules = /<table class="rules">([\s\S]*?)<\/table>/.exec(html)?.[1] ?? ""
      for (const r of loaded.language.rules) {
        assert.ok(rules.includes(`<code>${r.code}</code>`), `rule ${r.code} listed`)
        assert.ok(rules.includes(r.message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")), `message of ${r.code}`)
      }
      for (const a of graph.actions) {
        const node = new RegExp(`<g class="node[^"]*" data-type="${a.on}">([\\s\\S]*?)</g>`).exec(html)[1]
        assert.match(node, new RegExp(`action ${a.name}`))
        if (a.tier) assert.ok(node.includes(a.tier))
        for (const c of a.capabilities ?? []) assert.ok(unescape(node).includes(c))
        for (const r of a.rules ?? []) assert.ok(node.includes(r.code))
        for (const r of a.runtimeRules ?? []) {
          assert.ok(unescape(node).includes(`require ${r.condition}`), `run-time rule ${r.condition} on ${a.on}`)
          assert.ok(unescape(rules).includes(`require ${r.condition}`) && unescape(rules).includes(r.message))
        }
      }
    })

    test("self-contained: inline CSS and SVG, no external reference, no absolute path, the generated notice first", () => {
      assert.deepEqual(externalReferences(html), [])
      assert.deepEqual(absolutePaths(html, project.root), [])
      assert.ok(html.startsWith(`<!-- Generated by vibe-lang build from language.ts (${loaded.language.hash.slice(0, 12)}). Do not edit. -->\n<!doctype html>\n`))
      assert.doesNotMatch(html, /<script/)
    })

    test("byte-stable: a second run and a second copy give the same bytes", async () => {
      assert.equal(await explainerHtml(loaded), html)
      const other = scratchProject({ from: dir })
      try {
        assert.equal(await explainerHtml(await loadLanguage({ cwd: other.root })), html)
      } finally {
        other.cleanup()
      }
    })
  })
}

test("explainer: the eth slice draws the types declared in source with their run-time require rules", async () => {
  const project = scratchProject({ from: fixtures().eth })
  try {
    const html = await explainerHtml(await loadLanguage({ cwd: project.root }))
    for (const type of ["Holder", "CoinToken"]) assert.match(html, new RegExp(`<g class="node declared" data-type="${type}">`))
    const coin = /<g class="node declared" data-type="CoinToken">([\s\S]*?)<\/g>/.exec(html)[1]
    assert.ok(coin.includes("action Pay(to, amount)"))
    assert.ok(unescape(coin).includes("require amount > 0n: amount must be positive"))
    assert.match(html, /<g class="edge" data-from="CoinToken" data-to="Holder" data-field="treasury">/)
    assert.ok(unescape(html).includes("run time, examples/ledger.eth:26"))
  } finally {
    project.cleanup()
  }
})
