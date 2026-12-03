// The playground page (feature 7, design 14) on both fixture languages (D28). Two layers: (1) the inlined bundle,
// evaluated in node:vm with no process or require, lowers every example exactly as the kit does in Node; (2) the
// page's own scripts, run in node:vm against the minimal DOM stub of ./fixtures/pages/support.mjs, fill the panes.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import vm from "node:vm"
import { lower, sortDiagnostics } from "vibelang-lang"
import { lowerAsync } from "vibelang-lang-code"
import { checkOntology } from "vibelang-lang-ontology"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { playgroundBundle, playgroundHtml } from "vibelang-lang-pages"
import { absolutePaths, browserContext, externalReferences, runPage, scripts, until } from "./fixtures/pages/support.mjs"

// ledger.eth has an inline Solidity contract: the page compiles it with the bundled loader.
const GOOD = { tweet: "examples/shower-thought.tweet", eth: "examples/ledger.eth" }
const BAD = { tweet: "cases/bad.tweet", eth: "cases/bad.eth" }
const FILE = (loaded) => `playground${loaded.language.extension}`
const unavailable = () => {
  throw new Error("loader unavailable in the browser")
}

/** The loaders the page runs: the browser-safe hooks module's own (it is bundled for both fixtures), else none. */
const pageLoaders = (L, own) => Object.fromEntries(Object.keys(L.definition.loaders ?? {}).map((n) => [n, own?.[n] ?? unavailable]))

/** What the page computes, computed in Node with the kit's own modules and the same options. */
async function expected(loaded, source) {
  const L = loaded.language, options = { file: FILE(loaded), noFiles: true, hooks: { literals: loaded.hooks?.literals ?? {} } }
  const loaders = pageLoaders(L, loaded.hooks?.loaders)
  const lowered = L.needsCode ? await lowerAsync(L, source, { ...options, services: { loaders } }) : lower(L, source, options)
  return { lowered, diagnostics: sortDiagnostics([...lowered.diagnostics, ...checkOntology(L, [lowered.program]).diagnostics]) }
}
const kitLower = (kit, loaded, source) => {
  const L = kit.compileDefinition(loaded.language.definition), options = { file: FILE(loaded), noFiles: true, hooks: { literals: kit.literals ?? {} } }
  return L.needsCode ? kit.lowerAsync(L, source, { ...options, services: { loaders: pageLoaders(L, kit.loaders) } }) : kit.lower(L, source, options)
}

for (const [name, dir] of Object.entries(fixtures())) {
  describe(`playground: ${name} fixture`, () => {
    let project, loaded, html
    before(async () => {
      project = scratchProject({ from: dir })
      loaded = await loadLanguage({ cwd: project.root })
      html = await playgroundHtml(loaded)
    })
    after(() => project.cleanup())

    test("purity: the inlined bundle runs with no process or require and lowers every example as the kit does", async () => {
      const { modules, json } = scripts(html)
      assert.equal(modules.length, 2, "the bundle, then the page script")
      assert.doesNotMatch(modules[0], /^\s*(?:import|export)\b/m, "no static import or export: nothing to fetch")
      assert.doesNotMatch(modules[0], /\brequire\(/)
      const context = browserContext()
      vm.runInContext(modules[0], context)
      const kit = context.vibelangKit
      assert.equal(typeof kit.lower, "function")
      assert.equal(typeof kit.lowerAsync, loaded.language.needsCode ? "function" : "undefined", "vibelang-lang-code is bundled only for a code-bearing language")
      assert.equal(kit.compileDefinition(json.language.definition).hash, loaded.language.hash)
      assert.equal(json.language.hash, loaded.language.hash)
      assert.ok(json.examples.length >= 2)
      for (const example of json.examples) {
        const source = readFileSync(join(project.root, example.file), "utf8")
        assert.equal(example.source, source)
        const inPage = await kitLower(kit, loaded, source), inNode = (await expected(loaded, source)).lowered
        assert.equal(inPage.code, inNode.code, `${example.file} lowers to the same text in the bundle`)
        assert.deepEqual(JSON.parse(JSON.stringify(inPage.diagnostics)), JSON.parse(JSON.stringify(inNode.diagnostics)))
        assert.ok(inPage.code.split("\n").length === source.split("\n").length, "line-preserving")
      }
    })

    test("on load the page lowers its first example, which has no diagnostics", async () => {
      const page = runPage(html), { json } = scripts(html), want = await expected(loaded, json.examples[0].source)
      await until(() => page.$("lowered").textContent === want.lowered.code, "the first lowering")
      assert.equal(page.$("source").value, json.examples[0].source)
      assert.deepEqual([page.$("diagnostics").textContent, page.$("diagnostics").className, page.$("status").textContent], ["No diagnostics.", "clean", "0 errors, 0 other diagnostics"])
    })

    test("the page script: a good program fills the lowered pane with lower().code and reports no diagnostics", async () => {
      const page = runPage(html), source = readFileSync(join(project.root, GOOD[name]), "utf8")
      await until(() => page.$("lowered").textContent !== "", "the first lowering")
      assert.equal(page.$("badge").textContent, "lowering only")
      page.$("source").value = source
      page.$("source").dispatchEvent({ type: "input" })
      const want = await expected(loaded, source)
      await until(() => page.$("lowered").textContent === want.lowered.code, "the lowered pane")
      assert.equal(want.diagnostics.length, 0, `${GOOD[name]} is clean in the page`)
      assert.equal(page.$("diagnostics").textContent, "No diagnostics.")
      assert.equal(page.$("diagnostics").className, "clean")
      assert.equal(page.$("badge").textContent, "lowering only")
    })

    test("the page script: a bad program lists its kit codes in the diagnostics pane and the badge reads lowering only", async () => {
      const page = runPage(html), source = readFileSync(join(project.root, BAD[name]), "utf8")
      await until(() => page.$("lowered").textContent !== "", "the first lowering")
      page.$("source").value = source
      page.$("source").dispatchEvent({ type: "input" })
      const want = await expected(loaded, source), codes = [...new Set(want.diagnostics.map((d) => d.code))].sort()
      await until(() => page.$("diagnostics").className === "errors", "the diagnostics pane")
      const listed = [...new Set([...page.$("diagnostics").textContent.matchAll(/ - (?:error|warning) ([A-Z]{2,4}\d{0,4}):/g)].map((m) => m[1]))].sort()
      assert.ok(codes.length >= 3, `the bad program has several kit codes (${codes})`)
      assert.deepEqual(listed, codes)
      assert.ok(codes.every((c) => !c.startsWith("TS")), "kit diagnostics only: no compiler in the page")
      assert.equal(page.$("lowered").textContent, want.lowered.code)
      assert.equal(page.$("badge").textContent, "lowering only")
      assert.match(page.$("status").textContent, /^\d+ errors?, /)
    })

    test("the source and lowered panes line up: same font size, line height, padding and height, and they scroll together", async () => {
      // Lowering preserves line numbers, so lowered line N belongs beside source line N (checked by eye in headless
      // Chrome by the pages proof; here the CSS and the scroll wiring that keep it so).
      const style = /<style>([\s\S]*?)<\/style>/.exec(html)[1]
      const rule = (selector) => Object.fromEntries(style.split("}").filter((r) => r.split("{")[0].split(",").map((x) => x.trim()).includes(selector)).flatMap((r) => r.split("{")[1].split(";").map((d) => d.split(":").map((x) => x.trim())).filter(([k]) => k)))
      const props = ["font-size", "line-height", "padding", "height", "min-height", "tab-size"]
      const [left, right] = [".play textarea", ".play pre"].map((sel) => Object.fromEntries(props.map((k) => [k, rule(sel)[k]])))
      assert.deepEqual(left, right)
      assert.ok(props.every((k) => left[k]), JSON.stringify(left))
      const page = runPage(html)
      await until(() => page.$("lowered").textContent !== "", "the first lowering")
      page.$("source").scrollTop = 180
      page.$("source").dispatchEvent({ type: "scroll" })
      assert.equal(page.$("lowered").scrollTop, 180)
    })

    test("the example picker loads an example into the source pane", async () => {
      const page = runPage(html), { json } = scripts(html), last = json.examples.at(-1)
      await until(() => page.$("lowered").textContent !== "", "the first lowering")
      page.$("example").value = last.file
      page.$("example").dispatchEvent({ type: "change" })
      assert.equal(page.$("source").value, last.source)
      const want = await expected(loaded, last.source)
      await until(() => page.$("lowered").textContent === want.lowered.code, "the picked example's lowering")
    })

    test("with window.vibelangCompile present the page type-checks and maps the compiler's positions to the source", async () => {
      const source = readFileSync(join(project.root, GOOD[name]), "utf8"), want = await expected(loaded, source)
      const line = want.lowered.code.split("\n").findIndex((l, i) => i > 0 && l.trim()) + 1
      const calls = []
      // A stand-in with the site's call shape; the real WebAssembly compiler is not built here (notRun).
      const vibelangCompile = (request) => (calls.push(request), { js: "", dts: "", tsProjection: "", elapsedMs: 1, diagnostics: [
        { code: "TS2322", severity: "error", message: "Type 'string' is not assignable to type 'number'.", line, col: 3, endLine: line, endCol: 4 },
        { code: "TS2307", severity: "error", message: "Cannot find module.", line: 1, col: 1, endLine: 1, endCol: 2 },
      ] })
      const page = runPage(html, { vibelangCompile })
      await until(() => page.$("badge").textContent === "type-checked", "the type-checked badge")
      page.$("source").value = source
      page.$("source").dispatchEvent({ type: "input" })
      await until(() => calls.some((c) => c.source === want.lowered.code), "a compile of the lowered text")
      await until(() => /TS2322/.test(page.$("diagnostics").textContent), "the compiler diagnostic")
      assert.equal(calls.at(-1).filename, `${FILE(loaded)}.vibe`)
      assert.ok(page.$("diagnostics").textContent.includes(`${FILE(loaded)}:${line}:3 - error TS2322`), page.$("diagnostics").textContent)
      assert.doesNotMatch(page.$("diagnostics").textContent, /TS2307/)
    })

    test("self-contained, no absolute path, byte-stable across runs and copies", async () => {
      assert.deepEqual(externalReferences(html), [])
      assert.deepEqual(absolutePaths(html, project.root), [])
      assert.ok(html.startsWith(`<!-- Generated by vibe-lang build from language.lang (${loaded.language.hash.slice(0, 12)}). Do not edit. -->\n<!doctype html>\n`))
      assert.doesNotMatch(html, /<script[^>]*\bsrc=/)
      assert.equal(await playgroundHtml(loaded), html)
      const other = scratchProject({ from: dir })
      try {
        assert.equal(await playgroundHtml(await loadLanguage({ cwd: other.root })), html)
      } finally {
        other.cleanup()
      }
    })
  })
}

describe("playground: loaders, file inputs and literal hooks of the eth slice", () => {
  let project, loaded, kit
  before(async () => {
    project = scratchProject({ from: fixtures().eth })
    loaded = await loadLanguage({ cwd: project.root })
    const context = browserContext()
    vm.runInContext(scripts(await playgroundHtml(loaded)).modules[0], context)
    kit = context.vibelangKit
  })
  after(() => project.cleanup())

  test("an inline contract runs the bundled loader: ledger.eth is clean, and bad.eth shows the loader's own diagnostic", async () => {
    assert.deepEqual([...Object.keys(kit.loaders)].sort(), ["abi", "solidity", "vyper"])
    const ledger = await kitLower(kit, loaded, readFileSync(join(project.root, "examples/ledger.eth"), "utf8"))
    assert.equal(ledger.diagnostics.length, 0)
    assert.match(ledger.code, /bytecode/, "the loader's artifact is in the lowered contract")
    const bad = await kitLower(kit, loaded, readFileSync(join(project.root, "cases/bad.eth"), "utf8"))
    const sol = bad.diagnostics.filter((d) => d.origin === "loader")
    assert.deepEqual([...sol.map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`)], ["SOL 18:5 ParserError: Expected ';' but got identifier"], "as `check` (and the MCP check tool) report it")
    assert.ok(!bad.diagnostics.some((d) => d.code === "LK0109"))
    // An `abi` contract runs the bundled abi loader too.
    const abi = await kitLower(kit, loaded, "abi Token {\n  function balanceOf(address owner) view returns (uint256)\n}\n")
    assert.equal(abi.diagnostics.length, 0)
  })

  test("a contract read from a file is refused (LK0111) and no loader is asked to read it", async () => {
    let called = 0
    const L = kit.compileDefinition(loaded.language.definition)
    const r = await kit.lowerAsync(L, "contract Coin from \"./Coin.sol\"\n", { file: FILE(loaded), noFiles: true, services: { loaders: { solidity: () => (called++, { value: {} }) } } })
    assert.deepEqual([...r.diagnostics.map((d) => d.code)], ["LK0111"])
    assert.equal(called, 0)
  })

  test("the hooks module is browser-safe, so the checksum hook runs in the page", async () => {
    const bundle = playgroundBundle(loaded)
    assert.equal(bundle.hooks, "bundled")
    assert.equal(bundle.hooksFile, "language.hooks.mjs")
    assert.equal(typeof kit.literals.checksum, "function")
    const r = await kitLower(kit, loaded, "const a = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49\n")
    assert.deepEqual([...r.diagnostics.map((d) => d.code)], ["LK0110"])
  })

  test("a hooks module with a static Node import is left out and the page names the rewrite it cannot check", async () => {
    const hooks = join(project.root, "language.hooks.mjs")
    writeFileSync(hooks, `import { readFileSync } from "node:fs"\nexport const touch = () => readFileSync\n${readFileSync(hooks, "utf8")}`)
    const reloaded = await loadLanguage({ cwd: project.root }), bundle = playgroundBundle(reloaded)
    assert.equal(bundle.hooks, "not browser-safe")
    assert.match(bundle.hooksProblem, /node:fs/)
    const html = await playgroundHtml(reloaded)
    assert.match(html, /is not browser-safe \(it imports node:fs\), so these rewrites run without their hook: <code>address<\/code> \(<code>checksum<\/code>\)/)
    const context = browserContext()
    vm.runInContext(scripts(html).modules[0], context)
    assert.equal(context.vibelangKit.literals, undefined)
    const r = await kitLower(context.vibelangKit, reloaded, "const a = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49\n")
    assert.equal(r.diagnostics.length, 0, "the address still lowers; only its checksum is unchecked")
    assert.match(r.code, /"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb49"/)
    // Without the module its loaders are not in the page either: an inline contract reports LK0109.
    assert.equal(context.vibelangKit.loaders, undefined)
    assert.match(html, /Loaders \(<code>solidity<\/code>, <code>vyper<\/code>, <code>abi<\/code>\) do not run in the browser/)
    const contract = await kitLower(context.vibelangKit, reloaded, readFileSync(join(project.root, "examples/ledger.eth"), "utf8"))
    const lk = contract.diagnostics.filter((d) => d.code === "LK0109")
    assert.equal(lk.length, 1)
    assert.match(lk[0].text, /loader unavailable in the browser/)
    assert.equal(lk[0].line, 4)
  })
})
