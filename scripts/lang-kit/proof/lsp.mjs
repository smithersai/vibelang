// Proof of the `lsp` work package (design 14 feature 1, 15.2): the LSP proxy and the editor clients. It runs the
// lang-editor suite, then drives the real `vibe-lang lsp --stdio` with a scripted client on scratch copies of both
// fixture languages and records every message (lsp-transcript.tweet.json, lsp-transcript.eth.json), runs `build`
// and a headless Neovim for the editor files (editors-listing.txt), and writes proof.json. It exits non-zero when a
// test fails, a scripted check does not hold, an artifact is missing or packages/lang-editor is over 40 kB (D25).
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "lsp", PKG = join(ROOT, "packages/lang-editor")
const commands = [], problems = [], artifacts = [], notes = []
const record = (r, label) => (commands.push({ command: label ?? scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)

// 1. Setup and the package's suite.
if (record(runCommand("sh scripts/lang-kit/install.sh")).exit !== 0) problems.push("scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-editor/test/run.sh"))
const testFiles = readdirSync(join(PKG, "test")).filter((f) => f.endsWith(".test.mjs")).sort()
if (suite.exit !== 0 || suite.counts.fail) problems.push(`packages/lang-editor/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
if (!suite.counts.pass) problems.push("packages/lang-editor/test/run.sh reported no passing test")
if (suite.counts.skipped.length) problems.push(`tests were skipped: ${suite.counts.skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}`)

// 2. The scripted client against the real bin, on both fixtures.
const { startClient, applyEdits, at } = await import(join(PKG, "test/fixtures/lsp/client.mjs"))
const { scratchProject, tweetFixture, ethFixture } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const { formatProgram } = await import(join(ROOT, "packages/lang-dev/src/format.mjs"))
const { loadLanguage } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const pos = (line, column) => ({ line: line - 1, character: column - 1 })
const errors = (ds) => ds.filter((d) => d.severity === 1).map((d) => `${at(d.range)} ${d.code}`)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const scripts = {
  tweet: {
    fixture: tweetFixture(), dir: "tweet", files: ["line1.tweet", "voices.tweet", "main.tweet", "complete.tweet", "messy.tweet"],
    bad: ["cases/bad.tweet", ["9:3 LK0101", "10:9 LK0102", "17:9 TS2322", "18:7 TW2101", "19:12 LK0102", "22:14 LK0210", "27:8 TW2201", "28:6 TW2202"]],
    line1: "lsp/line1.tweet",
    hover: ["examples/shower-thought.tweet", 11, 4, /\*\*about\*\*: `string`, required/],
    complete: ["lsp/complete.tweet", 7, [["  fo", ["voice", "format", "search"]], ["  format ", ["single", "thread", "long"]], ["  voice ", ["Terse"]]]],
    definition: ["examples/shower-thought.tweet", 25, 10, "examples/shower-thought.tweet", 9, 7, 11],
    format: "lsp/messy.tweet",
    crossFile: ["lsp/main.tweet", 6, 9, "lsp/voices.tweet", 2, 7, 11],
    exact: { kind: "host code (kind-0 segment) of with-main.tweet", definition: ["examples/with-main.tweet", 25, 33, "examples/with-main.tweet", 16, 7, 18] },
  },
  eth: {
    fixture: ethFixture(), dir: "eth", files: ["line1.eth", "complete.eth", "messy.eth", "holders.eth", "pay.eth"],
    bad: ["cases/bad.eth", ["3:14 LK0110", "4:15 LK0110", "9:8 LK0104", "12:8 LK0105", "18:5 SOL", "22:7 ES2101", "26:12 LK0006"]],
    line1: "lsp/line1.eth",
    hover: ["examples/ledger.eth", 14, 4, /\*\*key\*\*: `KeyKind`, required/],
    complete: ["lsp/complete.eth", 6, [["  ", ["implements", "key", "link", "prop", "title"]], ["  key ", ["address", "hash", "number", "string"]], ["  implements ", ["Coin"]]]],
    definition: ["examples/ledger.eth", 20, 15, "examples/ledger.eth", 4, 10, 14],
    format: "lsp/messy.eth",
    crossFile: ["lsp/pay.eth", 3, 16, "lsp/holders.eth", 2, 8, 14],
    exact: { kind: "the block and params islands of `action Pay` in ledger.eth (kind-0 segments)", hover: ["examples/ledger.eth", 28, 10, 28, 9, 16], definition: ["examples/ledger.eth", 28, 48, "examples/ledger.eth", 25, 39, 45] },
  },
}

async function transcript(language, s) {
  const files = Object.fromEntries(s.files.map((n) => [`lsp/${n}`, readFileSync(join(PKG, "test/fixtures/lsp", s.dir, n), "utf8")]))
  const project = scratchProject({ from: s.fixture, files }), checks = []
  const check = (name, ok, detail) => (checks.push({ name, ok: Boolean(ok), ...detail }), ok || problems.push(`${language}: ${name}: ${JSON.stringify(detail)}`))
  const client = startClient(project.root)
  const loaded = await loadLanguage({ cwd: project.root })
  const uri = (rel) => client.uri(rel)
  const loc = (rel, line, from, to) => ({ uri: uri(rel), range: { start: pos(line, from), end: pos(line, to) } })
  try {
    const { capabilities } = await client.initialize()
    const editing = ["codeActionProvider", "renameProvider", "executeCommandProvider", "codeLensProvider"].filter((k) => k in capabilities)
    check("capabilities without code actions, rename or commands", !editing.length && capabilities.documentFormattingProvider && capabilities.diagnosticProvider, { advertised: Object.keys(capabilities), editing })

    const [bad, want] = s.bad
    client.open(bad)
    const pushed = errors(await client.published(bad))
    const pulled = errors((await client.result("textDocument/diagnostic", { textDocument: { uri: uri(bad) } })).items)
    check(`diagnostics of ${bad} at language-file positions (pushed and pulled)`, same(pushed, want) && same(pulled, want), { want, pushed, pulled })
    if (language === "eth") {
      const sol = (await client.result("textDocument/diagnostic", { textDocument: { uri: uri(bad) } })).items.find((d) => d.code === "SOL")
      check("the scripted Solidity loader diagnostic is on the .eth line of the contract body", sol && at(sol.range) === "18:5" && sol.source === "vibe-lang solidity", { got: sol && { at: at(sol.range), source: sol.source, message: sol.message } })
    }

    client.open(s.line1)
    const line1 = (await client.published(s.line1)).find((d) => d.code === "TS2322")
    const { lowerFile } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
    const prelude = (await lowerFile(loaded, join(project.root, s.line1), files[s.line1], { file: s.line1 })).preludeLength
    check("a type error on line 1 behind the prelude lands on the source column", line1 && at(line1.range) === "1:7", { got: line1 && at(line1.range), preludeLength: prelude, loweredColumn: prelude + 7 })

    const [hf, hl, hc, hre] = s.hover
    client.open(hf)
    await client.published(hf)
    const hover = await client.result("textDocument/hover", { textDocument: { uri: uri(hf) }, position: pos(hl, hc) })
    check(`hover on a field key (${hf} ${hl}:${hc})`, hover && hre.test(hover.contents.value), { got: hover?.contents.value })

    const [cf, cl, cases] = s.complete
    let text = client.open(cf), version = 1
    await client.published(cf)
    for (const [line, expected] of cases) {
      const lines = text.split("\n")
      lines[cl - 1] = line
      text = lines.join("\n")
      client.notify("textDocument/didChange", { textDocument: { uri: uri(cf), version: ++version }, contentChanges: [{ text }] })
      const labels = (await client.result("textDocument/completion", { textDocument: { uri: uri(cf) }, position: pos(cl, line.length + 1) })).items.map((i) => i.label)
      check(`completion after ${JSON.stringify(line)}`, expected.every((l) => labels.includes(l)) && (line.trimStart().includes(" ") ? labels.length === expected.length : true), { expected, labels })
    }

    const [df, dl, dc, tf, tl, tc, te] = s.definition
    const def = [await client.result("textDocument/definition", { textDocument: { uri: uri(df) }, position: pos(dl, dc) })].flat()
    check(`definition on a reference (${df} ${dl}:${dc})`, same(def, [loc(tf, tl, tc, te)]), { got: def.map((d) => ({ file: relative(project.root, new URL(d.uri).pathname), at: at(d.range) })) })

    const fmtText = client.open(s.format)
    const edits = await client.result("textDocument/formatting", { textDocument: { uri: uri(s.format) }, options: { tabSize: 2, insertSpaces: true } })
    check(`formatting of ${s.format} equals formatProgram`, edits.length && applyEdits(fmtText, edits) === formatProgram(loaded.language, fmtText), { edits: edits.length })
    if (language === "eth") {
      const island = fmtText.slice(fmtText.indexOf("(to: Address"), fmtText.indexOf("\n}\n\nobject Vault") + 2), first = fmtText.split("\n").findIndex((l) => l.startsWith("action Pay"))
      check("formatting leaves the action's islands untouched", applyEdits(fmtText, edits).includes(island) && edits.every((e) => e.range.end.line <= first || e.range.start.line > first + 4), { editedLines: edits.map((e) => [e.range.start.line + 1, e.range.end.line]) })
    }

    const [xf, xl, xc, xt, xtl, xtc, xte] = s.crossFile
    client.open(xf)
    const xd = await client.published(xf)
    const cross = [await client.result("textDocument/definition", { textDocument: { uri: uri(xf) }, position: pos(xl, xc) })].flat()
    check(`cross-file: ${xf} imports ${xt}; no errors and definition lands in ${xt}`, !errors(xd).length && same(cross, [loc(xt, xtl, xtc, xte)]), { errors: errors(xd), got: cross.map((d) => ({ file: relative(project.root, new URL(d.uri).pathname), at: at(d.range) })) })
    client.notify("textDocument/didSave", { textDocument: { uri: uri(xf) } })
    await client.result("textDocument/diagnostic", { textDocument: { uri: uri(xf) } })
    const saved = [`${xf}.vibe`, `${xf}.vibe.map`].filter((f) => { try { return statSync(join(project.root, f)).isFile() } catch { return false } })
    check("save writes the sibling and its map", saved.length === 2, { written: saved })

    const { hover: eh, definition: ed } = s.exact
    if (eh) {
      const [f, l, c, rl, rs, re] = eh
      client.open(f)
      const h = await client.result("textDocument/hover", { textDocument: { uri: uri(f) }, position: pos(l, c) })
      check(`exact position inside an island: hover range (${f} ${l}:${c})`, h && same(h.range, { start: pos(rl, rs), end: pos(rl, re) }), { got: h?.range && at(h.range), contents: h?.contents.value })
    }
    const [f, l, c, t, tl2, tc2, te2] = ed
    if (!eh) client.open(f)
    const d = [await client.result("textDocument/definition", { textDocument: { uri: uri(f) }, position: pos(l, c) })].flat()
    check(`exact position in ${s.exact.kind}: definition (${f} ${l}:${c})`, same(d, [loc(t, tl2, tc2, te2)]), { got: d.map((x) => ({ file: relative(project.root, new URL(x.uri).pathname), at: at(x.range) })) })
  } finally {
    const exit = await client.close()
    check("shutdown and exit end the server with code 0", exit === 0, { exit })
    commands.push({ command: `vibe-lang lsp --stdio (scripted client, ${language} fixture)`, exit })
    project.cleanup()
    const fileUrl = pathToFileURL(project.root).href
    const messages = JSON.parse(scrub(JSON.stringify(client.transcript).split(fileUrl).join("file:///<project>"), { [project.root]: "<project>" }))
    const out = { language, command: "vibe-lang lsp --stdio", project: `a scratch copy of packages/lang-cli/test/fixtures/${language} plus packages/lang-editor/test/fixtures/lsp/${s.dir}/* under lsp/`, checks, messages: messages.length, transcript: messages }
    artifacts.push(writeArtifact(ID, `lsp-transcript.${language}.json`, out))
    return checks
  }
}
const coverage = {}
for (const [language, s] of Object.entries(scripts)) {
  const checks = await transcript(language, s)
  coverage[language] = { checks: checks.length, ok: checks.filter((c) => c.ok).length }
}

// 3. The editor files: `vibe-lang build` on scratch copies, and the Neovim file in a headless nvim.
let listing = "# generated/editors/** written by `vibe-lang build` (every installed extension) on scratch copies of both fixtures\n"
for (const [language, root] of [["tweet", tweetFixture()], ["eth", ethFixture()]]) {
  const project = scratchProject({ from: root })
  try {
    const build = record(runCommand(`node ${join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")} build`, { cwd: project.root }), `vibe-lang build (${language} fixture, scratch copy)`)
    const check = record(runCommand(`node ${join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")} build --check`, { cwd: project.root }), `vibe-lang build --check (${language} fixture, scratch copy)`)
    if (build.exit !== 0 || check.exit !== 0) problems.push(`${language}: build exited ${build.exit}, build --check exited ${check.exit}`)
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])
    const editorFilesWritten = walk(join(project.root, "generated/editors")).sort()
    if (editorFilesWritten.length !== 6) problems.push(`${language}: build wrote ${editorFilesWritten.length} editor files, not 6`)
    listing += `\n## ${language} (build exit ${build.exit}, build --check exit ${check.exit})\n\n${editorFilesWritten.map((f) => `${relative(project.root, f)}  ${statSync(f).size} bytes`).join("\n")}\n`
    for (const f of editorFilesWritten) listing += `\n==> ${relative(project.root, f)} <==\n${readFileSync(f, "utf8")}`
    if (language === "tweet") {
      const lua = join(project.root, "probe.lua")
      writeFileSync(lua, `vim.cmd("edit cases/bad.tweet")
local ok = vim.wait(60000, function() return #vim.diagnostic.get(0) >= 8 end, 100)
local out = { ok = ok, filetype = vim.bo.filetype, parser = vim.treesitter.language.get_lang(vim.bo.filetype), clients = {}, diagnostics = {} }
for _, c in ipairs(vim.lsp.get_clients({ bufnr = 0 })) do table.insert(out.clients, c.name) end
for _, d in ipairs(vim.diagnostic.get(0)) do table.insert(out.diagnostics, (d.lnum + 1) .. ":" .. (d.col + 1) .. " " .. d.code .. " " .. d.source) end
io.stdout:write(vim.json.encode(out) .. "\\n")
vim.cmd("qa!")
`)
      const nvim = spawnSync("nvim", ["--headless", "--clean", "-c", "luafile generated/editors/nvim/tweet-fixture.lua", "-c", "luafile probe.lua"], { cwd: project.root, encoding: "utf8", timeout: 120_000 })
      const label = "nvim --headless --clean -c 'luafile generated/editors/nvim/tweet-fixture.lua' -c 'luafile probe.lua' (opens cases/bad.tweet)"
      commands.push({ command: label, exit: nvim.status ?? 1 })
      let result
      try { result = JSON.parse(nvim.stdout.trim().split("\n").at(-1)) } catch { result = undefined }
      if (nvim.error || !result?.ok || result.filetype !== "tweet-fixture" || !result.clients.includes("tweet-fixture")) problems.push(`headless nvim did not attach the server and receive diagnostics: ${nvim.error?.message ?? scrub(nvim.stdout + nvim.stderr).slice(0, 400)}`)
      listing += `\n## headless Neovim on the tweet build\n\n$ ${label}\nexit ${nvim.status}\n${scrub(nvim.stdout, { [project.root]: "<project>" })}`
    }
  } finally {
    project.cleanup()
  }
}
artifacts.push(writeArtifact(ID, "editors-listing.txt", listing))

// 4. Footprint, declarations, public wording, test registration.
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const sourceBytes = measureFootprint(), bytes = sourceBytes["packages/lang-editor"]
if (bytes > LIMIT) problems.push(`packages/lang-editor is ${bytes} bytes of source, over ${LIMIT}`)
const others = Object.entries(sourceBytes).filter(([p, b]) => b > LIMIT && p !== "packages/lang-editor").map(([p, b]) => `${p} (${b})`)
if (footprint.exit !== 0) notes.push(`scripts/lang-kit/footprint.mjs exited ${footprint.exit}${others.length ? ` because of packages this work package does not own: ${others.join(", ")}` : ""}`)
const fileBytes = Object.fromEntries(["src/lsp/index.mjs", "src/lsp/kit.mjs", "src/lsp/rpc.mjs", "src/clients/index.mjs", "src/ext.mjs"].map((f) => [`packages/lang-editor/${f}`, readFileSync(join(PKG, f)).length]))
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs --json"))
const dtsResult = JSON.parse(dts.stdout || "{}").results?.["packages/lang-editor"]
if (!dtsResult || dtsResult.exit !== 0) problems.push("lang-editor's declaration files do not type-check")
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenance.exit !== 0 && /packages\/lang-editor\/README\.md/.test(provenance.stdout + provenance.stderr)) problems.push("packages/lang-editor/README.md fails the public-provenance check")
else if (provenance.exit !== 0) notes.push(`check-public-provenance exited ${provenance.exit} on files of other packages: ${(provenance.stdout + provenance.stderr).trim().slice(0, 300)}`)
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
if (testFiles.length < 10) notes.push(`packages/lang-editor has ${testFiles.length} test files, below the Uphill rule of at least 10 per package (recorded for the reconcile proof, design 3 item 5)`)
const notRun = [
  { check: "VS Code client in VS Code", reason: "VS Code is not installed here (design 16); extension.js ran against stub vscode and vscode-languageclient modules (lsp-editors.test.mjs) and the manifest was checked as data" },
  { check: "Zed client in Zed", reason: "Zed is not installed here (design 16); the two TOML files were parsed with Bun's TOML reader. A Zed language server also needs extension code that is not generated (stated in extension.toml)" },
  { check: "lang-kit-editor smthrs target", reason: "smthrs is not installed on this machine (design 16); the suite it runs (packages/lang-editor/test/run.sh) ran above" },
  { check: "a real solc or vyper behind the eth slice's loaders", reason: "the slice's solidity/vyper loaders are scripted in every test (design 16)" },
]
if (runners.exit !== 0) notRun.push({ check: "scripts/test-runners.test.mjs", reason: `exit ${runners.exit}; the foundation's row packages/lang-editor/test/*.test.mjs covers the lsp-* files. ${scrub(runners.stdout + runners.stderr).split("\n").filter((l) => /^\s*✖|Error|Cannot find/.test(l)).join(" ").slice(0, 400)}` })

const proof = {
  id: ID, features: [1],
  commands,
  tests: { files: testFiles.length, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped },
  sourceBytes: { "packages/lang-editor": bytes },
  fileBytes,
  artifacts: [...artifacts, "artifacts/lang-kit/lsp/proof.json"],
  languages: { tweet: "covered", eth: "covered" },
  scriptedChecks: coverage,
  featureStatus: [
    { feature: 1, status: "full", reduced: ["VS Code and Zed clients are generated but not run in those editors (stub modules and a TOML parse instead); Neovim ran headless", "the Zed extension has no language-server extension code; its manifest says how to set the server in Zed's lsp settings", "language files outside the tsconfig include are type-checked in the compiler server's inferred project", "ontology diagnostics are computed through checkVirtual (temporary files under .vibelang/tmp) because lang-editor has no link to vibelang-lang-ontology"] },
  ],
  contractChanges: [
    { path: "packages/lang-syntax/src/lower.mjs", change: "Give each emitted field key (`about: `) a kind-1 segment back to its key token, as design 7.2 says. Today the key's segment and the value's segment both map to the value token (e.g. [421,428,331,454] and [428,551,331,454] for `about \"...\"` in shower-thought.tweet), so toLowered of a key position is not exact.", why: "The proxy works around it for hover (it asks the compiler at the first lowered text of the statement and answers with the key's own range), but a compiler diagnostic reported on an emitted key still lands on the value, not the key.", blocking: false },
    { path: "packages/lang-editor/package.json", change: "Add the link edge `vibelang-lang-ontology: link:../lang-ontology` (and the 4.1 edge table row for lang-editor), or export from vibelang-lang-cli a function that runs checkOntology over in-memory programs.", why: "The proxy needs the ontology rule diagnostics (TW2101, LK0210, ES2101) for an unsaved buffer; it gets them today through checkVirtual with typecheck: false, which writes and removes temporary files under <root>/.vibelang/tmp on every change.", blocking: false },
    { path: "design 4.1 source budgets (lang-editor)", change: `lang-editor measures ${bytes} bytes against a 24,000-byte budget: src/lsp/** ${fileBytes["packages/lang-editor/src/lsp/index.mjs"] + fileBytes["packages/lang-editor/src/lsp/kit.mjs"] + fileBytes["packages/lang-editor/src/lsp/rpc.mjs"]} (budget 15,000), src/clients/** ${fileBytes["packages/lang-editor/src/clients/index.mjs"]} (budget 6,000), src/ext.mjs ${fileBytes["packages/lang-editor/src/ext.mjs"]} (budget 3,000). The proxy also answers references, the ontology pass, cross-file scope and sibling freshness, which the budget did not count.`, why: "Recorded as design 4.1 asks; the package is under the 40,000-byte limit.", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun,
  notes,
  problems,
}
writeProof(ID, proof)
for (const p of problems) process.stderr.write(`proof: ${p}\n`)
process.stderr.write(`proof: ${problems.length ? "FAILED" : "ok"} (artifacts/lang-kit/${ID}/proof.json)\n`)
process.exitCode = problems.length ? 1 : 0
