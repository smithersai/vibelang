// Proof of the `pages` work package (features 7 and 15; design 15.2 rule 4): runs the package's suite, prints both
// pages of both fixture languages with the real bin in scratch copies, checks them (diagram against the graph,
// examples against fresh lowerings, bundle purity in node:vm, the page script against a DOM stub, self-containment,
// byte stability) and writes artifacts/lang-kit/pages/** from what ran. Exits non-zero when a test fails, an
// artifact is missing, packages/lang-pages is over 40 kB, or a check that the evidence rests on did not run.
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import vm from "node:vm"
import { artifactDir, LIMIT, measureFootprint, ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "pages"
const BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const commands = [], problems = [], artifacts = [], notRun = []
const sha = (t) => createHash("sha256").update(t).digest("hex")
const record = (r, label) => (commands.push({ command: scrub(label ?? r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const check = (ok, message) => (ok ? true : (problems.push(message), false))

// 1. Setup, the package's suite, the declarations and the footprint.
check(record(runCommand("sh scripts/lang-kit/install.sh")).exit === 0, "scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-pages/test/run.sh"))
const testFiles = readdirSync(join(ROOT, "packages/lang-pages/test")).filter((f) => f.endsWith(".test.mjs"))
const tests = { files: testFiles.length, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped }
check(suite.exit === 0, `packages/lang-pages/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
check(suite.counts.pass > 0, "the suite ran no test")
check(!tests.skipped.length, `the suite skipped ${tests.skipped.length} test(s)`)
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs --json", { echo: true }))
check(JSON.parse(dts.stdout || "{}")?.results?.["packages/lang-pages"]?.exit === 0, "packages/lang-pages declarations do not type-check")
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const sourceBytes = { "packages/lang-pages": measureFootprint()["packages/lang-pages"] }
check(sourceBytes["packages/lang-pages"] <= LIMIT, `packages/lang-pages is ${sourceBytes["packages/lang-pages"]} bytes, over ${LIMIT}`)
const others = footprint.stdout.split("\n").filter((l) => l.includes("OVER") && !l.includes("lang-pages "))
if (footprint.exit !== 0) {
  if (others.length) notRun.push({ check: "node scripts/lang-kit/footprint.mjs exit 0", reason: `it exits ${footprint.exit} because of package(s) this work package does not own (other wave-3 work in the same checkout): ${others.map((l) => l.trim().replace(/\s+/g, " ")).join("; ")}. packages/lang-pages measures ${sourceBytes["packages/lang-pages"]} bytes, under ${LIMIT}.` })
  else problems.push(`footprint.mjs exited ${footprint.exit}`)
}
check(record(runCommand("node docs/tools/check-public-provenance.mjs")).exit === 0, "docs/tools/check-public-provenance.mjs failed (packages/lang-pages/README.md is a repository page)")
check(record(runCommand("node --test scripts/test-runners.test.mjs")).exit === 0, "scripts/test-runners.test.mjs failed: a pages test file is not covered by the lang-pages row")

// 2. Both pages of both fixtures.
const { parse, lower, sortDiagnostics } = await import(join(ROOT, "packages/lang/src/index.mjs"))
const { lowerAsync } = await import(join(ROOT, "packages/lang-code/src/index.mjs"))
const { checkOntology, declaredOntology } = await import(join(ROOT, "packages/lang-ontology/src/ontology.mjs"))
const { loadLanguage, lowerFile } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const { countTokens } = await import(join(ROOT, "packages/lang-cli/src/tokens.mjs"))
const { harvestExamples } = await import(join(ROOT, "packages/lang-skill/src/index.mjs"))
const pages = await import(join(ROOT, "packages/lang-pages/src/index.mjs"))
const { scratchProject, fixtures } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const support = await import(join(ROOT, "packages/lang-pages/test/fixtures/pages/support.mjs"))

// ledger.eth has an inline Solidity contract, which the page compiles with the bundled (browser-safe) loader.
const GOOD = { tweet: "examples/shower-thought.tweet", eth: "examples/ledger.eth" }, BAD = { tweet: "cases/bad.tweet", eth: "cases/bad.eth" }
const unavailable = () => {
  throw new Error("loader unavailable in the browser")
}
const trim = (t) => t.replace(/^(?:[ \t]*\n)+/, "").trimEnd().split("\n").filter((l) => l.trim()).join("\n")
const plain = (x) => JSON.parse(JSON.stringify(x))
const CHROME = [process.env.CHROME_BIN, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => p && existsSync(p))
if (!CHROME) notRun.push({ check: "the playground in a real browser (headless Chrome)", reason: "no Chrome or Chromium found (set CHROME_BIN); the page script ran only against the DOM stub" })
/** Loads the page in headless Chrome twice: a screenshot, and a DOM dump after a probe types the bad program. */
function inBrowser(name, html, codes) {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-pages-chrome-")), chrome = (args) => spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(dir, "profile")}`, "--window-size=1280,1000", "--virtual-time-budget=8000", ...args], { encoding: "utf8", timeout: 120_000 })
  try {
    const bad = readFileSync(join(fixtures()[name], BAD[name]), "utf8")
    const probe = `<script type="module">\nconst $ = (id) => document.getElementById(id), r = {}, wait = (f) => new Promise((done) => { const t = setInterval(() => f() && (clearInterval(t), done()), 20) })\nawait wait(() => $("lowered").textContent)\nr.load = { example: $("example").value, diagnostics: $("diagnostics").textContent, status: $("status").textContent, badge: $("badge").textContent }\n$("source").value = ${JSON.stringify(bad)}\n$("source").dispatchEvent(new Event("input"))\nawait wait(() => $("diagnostics").className === "errors")\nr.bad = { diagnostics: $("diagnostics").textContent, status: $("status").textContent, badge: $("badge").textContent }\nconst out = document.createElement("pre"); out.id = "probe"; out.textContent = JSON.stringify(r); document.body.appendChild(out)\n</script>`
    writeFileSync(join(dir, "page.html"), html)
    writeFileSync(join(dir, "probe.html"), html.replace("</body>", `${probe}\n</body>`))
    const shot = join(artifactDir(ID), `playground.${name}.png`), s = chrome([`--screenshot=${shot}`, `file://${join(dir, "page.html")}`])
    record({ command: "", exit: s.status ?? 1 }, `headless Chrome --screenshot of playground.${name}.html`)
    const d = chrome(["--dump-dom", `file://${join(dir, "probe.html")}`])
    record({ command: "", exit: d.status ?? 1 }, `headless Chrome --dump-dom of playground.${name}.html with a probe that types ${BAD[name]}`)
    const r = JSON.parse(support.unescape(/<pre id="probe">([\s\S]*?)<\/pre>/.exec(d.stdout ?? "")?.[1] ?? "{}"))
    const listed = [...new Set([...(r.bad?.diagnostics ?? "").matchAll(/ - (?:error|warning) ([A-Z]{2,4}\d{0,4}):/g)].map((m) => m[1]))].sort()
    const result = { browser: scrub(CHROME).split("/").pop(), screenshot: existsSync(shot) ? `artifacts/lang-kit/pages/playground.${name}.png` : null, onLoad: r.load, afterBadProgram: { program: BAD[name], listedCodes: listed, expectedCodes: codes, badge: r.bad?.badge, status: r.bad?.status } }
    result.ok = !!result.screenshot && r.load?.diagnostics === "No diagnostics." && JSON.stringify(listed) === JSON.stringify(codes) && r.bad?.badge === "lowering only"
    check(result.ok, `${name}: the playground in headless Chrome: ${JSON.stringify(result)}`)
    if (result.screenshot) artifacts.push(result.screenshot)
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
/**
 * The explainer in headless Chrome, once per colour scheme (forced with --blink-settings=preferredColorScheme): its
 * real layout measured at 1100 and 360 CSS pixels by support.explainerProbe (no text outside its box, no overlapping
 * boxes or labels, nothing wider than the page outside a scroll container, the diagram at full size), and two
 * screenshots for a reader: light at 1280 wide, dark at 500 (headless Chrome's narrowest window).
 */
function explainerInBrowser(name, html) {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-explainer-chrome-")), result = { browser: scrub(CHROME).split("/").pop(), schemes: {}, screenshots: [] }
  const chrome = (scheme, size, args) => spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(dir, "profile")}`, `--window-size=${size}`, `--blink-settings=preferredColorScheme=${scheme === "dark" ? 0 : 1}`, "--virtual-time-budget=8000", ...args], { encoding: "utf8", timeout: 120_000 })
  try {
    writeFileSync(join(dir, "page.html"), html)
    writeFileSync(join(dir, "probe.html"), support.explainerProbe(html, [1100, 360]))
    for (const scheme of ["light", "dark"]) {
      const d = chrome(scheme, "1280,1000", ["--dump-dom", `file://${join(dir, "probe.html")}`])
      record({ command: "", exit: d.status ?? 1 }, `headless Chrome --dump-dom of explainer.${name}.html in a layout probe at 1100 and 360 px (${scheme})`)
      const widths = JSON.parse(support.unescape(/<pre id="probe">([\s\S]*?)<\/pre>/.exec(d.stdout ?? "")?.[1] ?? "[]"))
      result.schemes[scheme] = widths
      check(widths.length === 2, `${name}: the explainer layout probe did not run in headless Chrome (${scheme})`)
      for (const w of widths) {
        check(!w.problems.length, `${name}: explainer layout at ${w.width} px (${scheme}): ${w.problems.join("; ")}`)
        check(w.dark === (scheme === "dark") && w.scrollWidth <= w.width && w.diagramScale >= 0.99 && w.textFill !== w.boxFill && w.ink !== w.background, `${name}: explainer at ${w.width} px (${scheme}): ${JSON.stringify(w)}`)
      }
    }
    check(result.schemes.light?.[0]?.background !== result.schemes.dark?.[0]?.background, `${name}: the explainer has one background for both colour schemes`)
    for (const [scheme, size, file] of [["light", "1280,1000", `explainer.${name}.png`], ["dark", "500,1000", `explainer.${name}.dark-narrow.png`]]) {
      const shot = join(artifactDir(ID), file), s = chrome(scheme, size, [`--screenshot=${shot}`, `file://${join(dir, "page.html")}`])
      record({ command: "", exit: s.status ?? 1 }, `headless Chrome --screenshot of explainer.${name}.html (${scheme}, ${size.replace(",", "x")})`)
      check(existsSync(shot), `${name}: no screenshot ${file}`)
      if (existsSync(shot)) result.screenshots.push(`artifacts/lang-kit/pages/${file}`), artifacts.push(`artifacts/lang-kit/pages/${file}`)
    }
    result.ok = Object.values(result.schemes).flat().every((w) => !w.problems.length) && result.screenshots.length === 2
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Audit regression: a pinned example (and a program under examples/) that does not check clean is never shown. The
 * pinned voice example of the tweet fixture is broken in a scratch copy; `explainer` and `skill` run with the real bin.
 */
function uncleanExample() {
  const project = scratchProject({ from: fixtures().tweet })
  try {
    const path = join(project.root, "examples/shower-thought.tweet")
    writeFileSync(path, readFileSync(path, "utf8").replace('handle "@fucory"', "handle 42"))
    const chk = record(runCommand(`node ${JSON.stringify(BIN)} check examples/shower-thought.tweet`, { cwd: project.root }), "vibe-lang check examples/shower-thought.tweet  (tweet copy, pinned voice example broken: handle 42)")
    const ex = record(runCommand(`node ${JSON.stringify(BIN)} explainer`, { cwd: project.root }), "vibe-lang explainer  (same copy)")
    const sk = record(runCommand(`node ${JSON.stringify(BIN)} skill`, { cwd: project.root }), "vibe-lang skill  (same copy)")
    const shown = ["before", "after", "example-source", "example-lowered"].flatMap((c) => support.elements(ex.stdout, "pre", c)).filter((e) => e.text.includes("handle 42")).map((e) => e.data.file)
    const result = {
      change: "examples/shower-thought.tweet: handle \"@fucory\" -> handle 42 (voice is pinned to examples/shower-thought.tweet#Will)",
      check: { exit: chk.exit, codes: [...new Set([...chk.stdout.matchAll(/error (LK\d{4}|TS\d+)/g)].map((m) => m[1]))] },
      explainer: { exit: ex.exit, panelsFor: support.elements(ex.stdout, "pre", "before").map((e) => e.data.file), diagnosticsFor: support.elements(ex.stdout, "pre", "diagnostics").map((e) => e.data.file), voiceExample: support.elements(ex.stdout, "pre", "example-source").find((e) => e.data.form === "voice") ? "a clean one" : "none", brokenTextShownIn: shown },
      skill: { exit: sk.exit, brokenTextShown: sk.stdout.includes("handle 42"), warnings: sk.stderr.split("\n").filter((l) => l.startsWith("warning:")) },
    }
    result.ok = chk.exit === 1 && ex.exit === 0 && !shown.length && result.explainer.diagnosticsFor.join() === "examples/shower-thought.tweet" && !result.explainer.panelsFor.includes("examples/shower-thought.tweet") && sk.exit === 0 && !result.skill.brokenTextShown && result.skill.warnings.some((w) => w.includes("examples/shower-thought.tweet#Will"))
    check(result.ok, `an unclean pinned example or program is shown: ${JSON.stringify(result)}`)
    return result
  } finally {
    project.cleanup()
  }
}

const report = { tool: "vibe-lang explainer / playground (packages/lang-cli/bin/vibe-lang.mjs with vibelang-lang-pages/ext loaded by loadExtensions)", languages: {} }

async function expected(loaded, source, kit) {
  const L = kit ? kit.compileDefinition(loaded.language.definition) : loaded.language, low = kit ?? { lower, lowerAsync }
  const options = { file: `playground${L.extension}`, noFiles: true, hooks: { literals: (kit ? kit.literals : loaded.hooks?.literals) ?? {} } }
  // As the page does: the hooks module's loaders when it was bundled (both fixtures' modules are browser-safe), else none.
  const own = kit ? kit.loaders : loaded.hooks?.loaders
  const loaders = Object.fromEntries(Object.keys(L.definition.loaders ?? {}).map((n) => [n, own?.[n] ?? unavailable]))
  const lowered = L.needsCode ? await low.lowerAsync(L, source, { ...options, services: { loaders } }) : low.lower(L, source, options)
  return { lowered, diagnostics: (kit ? kit.sortDiagnostics : sortDiagnostics)([...lowered.diagnostics, ...(kit ? kit.checkOntology : checkOntology)(L, [lowered.program]).diagnostics]) }
}

async function pageRun(html, source) {
  const page = support.runPage(html)
  await support.until(() => page.$("lowered").textContent !== "", "the first lowering")
  page.$("source").value = source
  page.$("source").dispatchEvent({ type: "input" })
  return page
}

for (const [name, dir] of Object.entries(fixtures())) {
  const project = scratchProject({ from: dir }), second = scratchProject({ from: dir }), out = {}
  try {
    const loaded = await loadLanguage({ cwd: project.root }), L = loaded.language
    // 2a. The explainer, printed by the real bin; a second copy through the API must give the same bytes.
    const ex = record(runCommand(`node ${JSON.stringify(BIN)} explainer`, { cwd: project.root }), `vibe-lang explainer  (in a scratch copy of the ${name} fixture)`)
    const html = ex.stdout
    check(ex.exit === 0 && html.startsWith("<!-- Generated by vibe-lang build"), `\`vibe-lang explainer\` failed on ${name}: ${scrub(ex.stderr).slice(0, 300)}`)
    artifacts.push(writeArtifact(ID, `explainer.${name}.html`, html))
    const files = readdirSync(join(project.root, "examples")).filter((f) => f.endsWith(L.extension)).sort()
    const programs = files.map((f) => parse(L, readFileSync(join(project.root, "examples", f), "utf8"), { file: `examples/${f}`, hooks: loaded.hooks }))
    const graph = declaredOntology(L, programs), svg = /<svg [^>]*data-nodes="(\d+)" data-edges="(\d+)"[^>]*>([\s\S]*?)<\/svg>/.exec(html), own = pages.explainerGraph(loaded)
    const nodes = [...(svg?.[3] ?? "").matchAll(/<g class="node( declared)?" data-type="([^"]+)">/g)], edges = [...(svg?.[3] ?? "").matchAll(/<g class="edge" data-from="([^"]+)" data-to="([^"]+)" data-field="([^"]+)">/g)]
    const diagram = {
      svgNodes: nodes.length, svgEdges: edges.length, graphObjects: graph.objects.length, graphLinks: graph.links.length,
      types: nodes.map((m) => `${m[2]}${m[1] ? " (declared in source)" : ""}`), links: edges.map((m) => `${m[1]}.${m[3]} -> ${m[2]}`),
      implementsArrows: [...(svg?.[3] ?? "").matchAll(/<g class="edge backing" data-from="([^"]+)" data-to="([^"]+)" data-name="([^"]+)">/g)].map((m) => `${m[1]} implements ${m[3]} -> ${m[2]}`),
      invariantsOnBoxes: own.invariants.map((r) => `${r.code} on ${r.on}`),
      cutLines: ((svg?.[3] ?? "").match(/…/g) ?? []).length,
    }
    check(diagram.implementsArrows.length === own.backings.length && !diagram.cutLines, `${name}: the diagram cuts text or misses an implements arrow`)
    diagram.equal = diagram.svgNodes === diagram.graphObjects && diagram.svgEdges === diagram.graphLinks && JSON.stringify(nodes.map((m) => m[2]).sort()) === JSON.stringify(graph.objects.map((o) => o.type).sort())
    check(diagram.equal && diagram.graphObjects > 0, `${name}: the diagram does not draw the graph`)
    const harvested = await harvestExamples(loaded), forms = []
    for (const shown of support.elements(html, "pre", "example-lowered")) {
      const path = join(project.root, shown.data.file), fresh = await lowerFile(loaded, path, readFileSync(path, "utf8"), { file: shown.data.file })
      const span = fresh.declarations.find((d) => d.name === shown.data.name).lowered, equal = shown.text === trim(fresh.code.slice(span.start, span.end))
      forms.push({ form: shown.data.form, example: `${shown.data.file}#${shown.data.name}`, equalsFreshLowering: equal, equalsHarvested: shown.text === harvested[shown.data.form]?.lowered })
      check(equal, `${name}: the example of ${shown.data.form} is not a fresh lowering`)
    }
    check(forms.length === L.forms.length, `${name}: ${L.forms.length - forms.length} form(s) without a checked example`)
    const panels = []
    for (const [i, before] of support.elements(html, "pre", "before").entries()) {
      const path = join(project.root, before.data.file), source = readFileSync(path, "utf8"), fresh = await lowerFile(loaded, path, source, { file: before.data.file })
      const afterText = support.elements(html, "pre", "after")[i].text
      panels.push({ file: before.data.file, tokensWritten: countTokens(source), tokensLowered: countTokens(fresh.code), beforeEqualsSource: before.text === source, afterEqualsFreshLowering: afterText === fresh.code })
      check(before.text === source && afterText === fresh.code, `${name}: before/after panel of ${before.data.file} is stale`)
    }
    const rulesTable = /<table class="rules">([\s\S]*?)<\/table>/.exec(html)?.[1] ?? ""
    const rules = [...L.rules.map((r) => ({ rule: r.code, listed: rulesTable.includes(`<code>${r.code}</code>`) })), ...graph.actions.filter((a) => a.declared).flatMap((a) => a.runtimeRules.map((r) => ({ rule: `${a.name}: require ${r.condition}`, listed: support.unescape(rulesTable).includes(`require ${r.condition}`) })))]
    check(rules.every((r) => r.listed), `${name}: a rule is missing from the rule list`)
    const exStable = await pages.explainerHtml(await loadLanguage({ cwd: second.root })) === html
    check(exStable, `${name}: the explainer differs between two scratch copies`)
    const exRefs = support.externalReferences(html), exPaths = support.absolutePaths(html, project.root, second.root)
    check(!exRefs.length && !exPaths.length, `${name}: the explainer has external references or absolute paths`)
    out.explainer = { file: `artifacts/lang-kit/pages/explainer.${name}.html`, command: "vibe-lang explainer", exit: ex.exit, bytes: Buffer.byteLength(html), sha256: sha(html), diagram, examplesChecked: forms.length, forms, beforeAfter: panels, rules, externalReferences: exRefs, absolutePaths: exPaths.length, byteStableAcrossCopies: exStable, scripts: (html.match(/<script/g) ?? []).length }
    // The rendered layout in a real browser, light and dark, wide and narrow, when one is installed.
    if (CHROME) out.explainer.browser = explainerInBrowser(name, html)

    // 2b. The playground, printed by the real bin.
    const pg = record(runCommand(`node ${JSON.stringify(BIN)} playground`, { cwd: project.root }), `vibe-lang playground  (in a scratch copy of the ${name} fixture)`)
    const play = pg.stdout
    check(pg.exit === 0 && play.startsWith("<!-- Generated by vibe-lang build"), `\`vibe-lang playground\` failed on ${name}: ${scrub(pg.stderr).slice(0, 300)}`)
    artifacts.push(writeArtifact(ID, `playground.${name}.html`, play))
    const { modules, json } = support.scripts(play), bundle = pages.playgroundBundle(loaded)
    // Purity: the inlined bundle in a context with the JS built-ins and the web encoders only.
    const context = support.browserContext()
    vm.runInContext(modules[0], context)
    const kit = context.vibelangKit, purity = { contextGlobals: ["TextEncoder", "TextDecoder"], processRequireModule: vm.runInContext("typeof process + ',' + typeof require + ',' + typeof module", context), staticImportsInBundle: /^\s*(?:import|export)\b/m.test(modules[0]), examples: [] }
    for (const e of json.examples) {
      const inPage = await expected(loaded, e.source, kit), inNode = await expected(loaded, e.source)
      const equal = inPage.lowered.code === inNode.lowered.code && JSON.stringify(plain(inPage.diagnostics)) === JSON.stringify(plain(inNode.diagnostics))
      purity.examples.push({ file: e.file, equalToNodeLowering: equal, lines: { source: e.source.split("\n").length, lowered: inPage.lowered.code.split("\n").length }, diagnostics: inPage.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text.split("\n")[0]}`) })
      check(equal, `${name}: ${e.file} lowers differently in the bundle`)
    }
    purity.ok = purity.processRequireModule === "undefined,undefined,undefined" && !purity.staticImportsInBundle && purity.examples.length > 0 && purity.examples.every((e) => e.equalToNodeLowering)
    check(purity.ok, `${name}: bundle purity failed`)
    // The page's own scripts against the DOM stub: a good and a bad program.
    const goodSource = readFileSync(join(project.root, GOOD[name]), "utf8"), goodWant = await expected(loaded, goodSource), good = await pageRun(play, goodSource)
    await support.until(() => good.$("lowered").textContent === goodWant.lowered.code, "the good program's lowering")
    const goodResult = { program: GOOD[name], loweredEqualsLowerCode: good.$("lowered").textContent === goodWant.lowered.code, diagnosticsPane: good.$("diagnostics").textContent, badge: good.$("badge").textContent, status: good.$("status").textContent }
    check(goodResult.loweredEqualsLowerCode && goodResult.diagnosticsPane === "No diagnostics." && goodResult.badge === "lowering only", `${name}: the page script mishandles the good program`)
    const badSource = readFileSync(join(project.root, BAD[name]), "utf8"), badWant = await expected(loaded, badSource), bad = await pageRun(play, badSource)
    await support.until(() => bad.$("diagnostics").className === "errors", "the bad program's diagnostics")
    const listed = [...new Set([...bad.$("diagnostics").textContent.matchAll(/ - (?:error|warning) ([A-Z]{2,4}\d{0,4}):/g)].map((m) => m[1]))].sort()
    const codes = [...new Set(badWant.diagnostics.map((d) => d.code))].sort()
    const badResult = { program: BAD[name], expectedKitCodes: codes, listedCodes: listed, equal: JSON.stringify(listed) === JSON.stringify(codes), badge: bad.$("badge").textContent, status: bad.$("status").textContent, diagnosticsPane: bad.$("diagnostics").textContent.split("\n") }
    check(badResult.equal && codes.length >= 3 && badResult.badge === "lowering only", `${name}: the page script mishandles the bad program`)
    const pgStable = await pages.playgroundHtml(await loadLanguage({ cwd: second.root })) === play
    check(pgStable, `${name}: the playground differs between two scratch copies`)
    const pgRefs = support.externalReferences(play), pgPaths = support.absolutePaths(play, project.root, second.root)
    check(!pgRefs.length && !pgPaths.length, `${name}: the playground has external references or absolute paths`)
    out.playground = {
      file: `artifacts/lang-kit/pages/playground.${name}.html`, command: "vibe-lang playground", exit: pg.exit, bytes: Buffer.byteLength(play), sha256: sha(play),
      bundle: { bytes: Buffer.byteLength(modules[0]), built: "bun build --target browser --format esm --minify", codePlugin: typeof kit.lowerAsync === "function", hooks: bundle.hooks, ...(bundle.hooksFile && { hooksFile: bundle.hooksFile }), literalHooks: Object.keys(kit.literals ?? {}) },
      pageScriptBytes: Buffer.byteLength(modules[1]), examplesInPage: json.examples.map((e) => e.file), purity, pageScript: { good: goodResult, bad: badResult },
      externalReferences: pgRefs, absolutePaths: pgPaths.length, byteStableAcrossCopies: pgStable,
    }
    if (name === "eth") {
      // The bundled loaders run on inline source: ledger.eth's contract compiles, bad.eth's scripted Solidity error is
      // reported at its .eth line as `check` reports it, and a `from` file is still refused.
      const show = (r) => r.diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`)
      const ledger = await expected(loaded, readFileSync(join(project.root, "examples/ledger.eth"), "utf8"), kit)
      const badEth = await expected(loaded, readFileSync(join(project.root, "cases/bad.eth"), "utf8"), kit)
      const file = await expected(loaded, "contract Coin from \"./Coin.sol\"\n", kit)
      const loaderLines = show(badEth).filter((d) => d.startsWith("SOL ") || d.startsWith("LK0109 "))
      out.playground.loaders = { bundled: Object.keys(kit.loaders ?? {}).sort(), "examples/ledger.eth": show(ledger), "cases/bad.eth (loader and LK0109 lines)": loaderLines, "contract Coin from \"./Coin.sol\"": show(file) }
      check(ledger.diagnostics.length === 0 && JSON.stringify(loaderLines) === JSON.stringify(["SOL 18:5 ParserError: Expected ';' but got identifier"]) && file.diagnostics.map((d) => d.code).join() === "LK0111", "eth: the page's loaders do not compile inline contracts as check does, or a file input is not LK0111")
    }
    // 2c. The page in a real browser (headless Chrome), when one is installed: the DOM after load and after a bad
    // program is typed, and a screenshot of each page for a reader to judge the layout.
    if (CHROME) out.playground.browser = inBrowser(name, play, codes)
  } finally {
    project.cleanup()
    second.cleanup()
  }
  report.languages[name] = out
}
report.uncleanExample = uncleanExample()
artifacts.push(writeArtifact(ID, "pages.json", report))
for (const a of ["explainer.tweet.html", "explainer.eth.html", "playground.tweet.html", "playground.eth.html", "pages.json"]) check(existsSync(join(artifactDir(ID), a)), `artifact ${a} is missing`)

// 3. The proof.
const proof = {
  id: ID, features: [7, 15], commands, tests, sourceBytes, limit: LIMIT, budget: { "packages/lang-pages": 18000 },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: [
    { feature: 7, status: "prototype", reduced: ["playground only (the MCP half of feature 7 is package mcp)", "nothing is hosted: the page is a static file a language repository or the registry can serve", "the WebAssembly type-check tier is wired to window.vibelangCompile but verified only against a stand-in with the site's call shape, so the page shows no compiler diagnostic (bad.tweet's TS2322, which `check` and the MCP check tool report, is not in the page)", "loaders run in the page only from a browser-safe hooks module (both fixtures'; a module with a static Node import is left out and its loaders report LK0109); file inputs are refused (LK0111)", "generating the page needs bun on the PATH (bun build --target browser)"] },
    { feature: 15, status: "full", reduced: [
      ...(CHROME ? [] : ["no browser here: the explainer's layout is checked by node and edge counts and the generated SVG's own metrics, not rendered"]),
      "the page is generated into the language repository and linked from the registry, not hosted: for an unpublished language with a repository the registry links the GitHub blob view, which shows the HTML source",
      "the eth fixture's inline contracts are compiled by its scripted loader (abi [], bytecode 0x00), not solc or vyper",
      "actions declared in source carry no tier or capabilities (the design gives them none), so their badges show parameters and require rules only",
    ] },
  ],
  contractChanges: [
    { path: "packages/lang-pages (budget, design 4.1)", change: `vibelang-lang-pages measures ${sourceBytes["packages/lang-pages"]} bytes against its 18,000-byte budget (explainer.mjs 9 kB, playground.mjs 6 kB, ext.mjs 3 kB); it is under the 40,000-byte limit. The page script (src/page.mjs, inlined into the page) and the shared page shell (src/html.mjs) were not in the budget; the CSS is src/pages.css (not counted).`, why: "The diagram layout, the form, before/after and rule sections, and a browser-side page script that runs lowering, ontology checks and the optional WebAssembly tier need more than the planned 18 kB.", blocking: false },
    { path: "packages/lang-pages/index.d.mts (design 10.9, additive)", change: "New exports explainerGraph, diagram, playgroundBundle and the ExplainerGraph interface; explainerHtml and playgroundHtml unchanged.", why: "The proof, the tests and a registry page can reuse the graph and the bundle status.", blocking: false },
    { path: "design 14 feature 7 (playground loaders)", change: "When the hooks module is bundled (its static imports need nothing from Node), the page runs its loaders too, on inline source only (noFiles); only a loader the page does not have reports LK0109. The design said loaders never run in the page.", why: "Otherwise the eth slice's core form, an inline contract, was an error in the page: the default example ledger.eth showed LK0109 on load, and bad.eth showed LK0109 in place of the loader's own diagnostic that `check` reports. A browser-safe module cannot read files, and `from` inputs stay LK0111.", blocking: false },
    { path: "design 14 feature 7 (playground bundle)", change: "The bundle is built with --minify in addition to --target browser --format esm, the hooks module is included only when bun's metafile shows no static Node import, and the page script is a separate module script after the bundle (which sets globalThis.vibelangKit).", why: "Size (about 80 kB per page instead of 160 kB), and a page that never loads a Node-only hooks module.", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun: [
    ...notRun,
    { check: "hosting of the playground", reason: "nothing is deployed (design 14, feature 7): the page is a static file a language repository or the registry can serve; no per-language backend exists" },
    { check: "the WASM type-check tier", reason: "the VibeLang WebAssembly compiler (/playground/vibelang.wasm.gz) needs Go and is built only in release CI; the page's typecheck path was exercised only with a stand-in window.vibelangCompile in pages-playground.test.mjs" },
    { check: "a reader's visual review of the pages", reason: CHROME ? "the proof loads each playground in headless Chrome and checks its DOM, measures each explainer's rendered layout in light and dark at 1100 and 360 px (text inside boxes, no overlaps, no page-wide overflow, diagram at full size) and saves screenshots (artifacts/lang-kit/pages/*.png), but no person signs off on the look here" : "no browser here; layout is checked by node and edge counts and by the generated SVG's structure, not by eye" },
    { check: "hosting of the explainer", reason: "nothing is deployed (design 14, feature 15): the page is a static file in the language repository; the registry links it" },
    { check: "smthrs target lang-kit-pages", reason: "smthrs is not installed; packages/lang-pages/test/run.sh, which the target runs, ran directly" },
  ],
  problems,
}
writeProof(ID, proof)
console.log(`pages proof: ${tests.pass} passed, ${tests.fail} failed across ${tests.files} test files; ${problems.length ? `${problems.length} problem(s):\n- ${problems.join("\n- ")}` : "no problems"}`)
process.exitCode = problems.length ? 1 : 0
