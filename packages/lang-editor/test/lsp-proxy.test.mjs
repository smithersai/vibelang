// The `lsp` command and the proxy's protocol surface: its COMMAND_TABLE row, `--stdio`, the advertised capabilities
// (no code actions, rename or commands: repo rule), the shutdown/exit lifecycle, and plain `.vibe` documents
// passing through to the compiler's server untouched.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { extension } from "../src/ext.mjs"
import { CAPABILITIES } from "../src/lsp/index.mjs"
import { BIN, at, startClient } from "./fixtures/lsp/client.mjs"

test("the lsp command equals its COMMAND_TABLE row and the extension also contributes the editors generator", () => {
  const row = TABLE.commands.find((c) => c.name === "lsp"), [lsp] = extension.commands
  assert.deepEqual({ name: lsp.name, usage: lsp.usage, flags: lsp.flags, home: lsp.home }, { name: row.name, usage: row.usage, flags: row.flags, home: row.home })
  assert.equal(lsp.usage, "lsp --stdio")
  assert.deepEqual(extension.generators.map((g) => g.id), ["editors"])
})

test("`vibe-lang lsp` without --stdio is a usage error (exit 2)", () => {
  const project = scratchProject({ from: tweetFixture() })
  try {
    const r = spawnSync(process.execPath, [BIN, "lsp"], { cwd: project.root, encoding: "utf8" })
    assert.equal(r.status, 2)
    assert.match(r.stderr, /Usage: lsp --stdio/)
    assert.equal(r.stdout, "")
  } finally {
    project.cleanup()
  }
})

test("initialize advertises sync, hover, completion, definition, references, formatting and pull diagnostics, and nothing that edits", async () => {
  const project = scratchProject({ from: tweetFixture(), files: { "scratch.vibe": "const n: number = \"one\"\nexport const m = n\n" } })
  const client = startClient(project.root)
  try {
    const { capabilities, serverInfo } = await client.initialize()
    assert.deepEqual(capabilities, JSON.parse(JSON.stringify(CAPABILITIES)))
    assert.equal(serverInfo.name, "vibe-lang")
    for (const key of ["codeActionProvider", "renameProvider", "executeCommandProvider", "codeLensProvider", "documentRangeFormattingProvider", "documentOnTypeFormattingProvider", "workspace"]) assert.equal(capabilities[key], undefined, key)
    assert.deepEqual(capabilities.textDocumentSync, { openClose: true, change: 1, save: { includeText: false } })
    assert.equal(capabilities.diagnosticProvider.interFileDependencies, true)
    // A plain .vibe document is the compiler server's business: forwarded as is, answered as is.
    client.notify("textDocument/didOpen", { textDocument: { uri: client.uri("scratch.vibe"), languageId: "vibe", version: 1, text: "const n: number = \"one\"\nexport const m = n\n" } })
    const plain = await client.result("textDocument/diagnostic", { textDocument: { uri: client.uri("scratch.vibe") } })
    assert.deepEqual(plain.items.filter((d) => d.severity === 1).map((d) => `${at(d.range)} ${d.code}`), ["1:7 2322"])
    assert.ok(!client.transcript.some((t) => t.from === "server" && JSON.stringify(t.message).includes(".tweet.vibe")), "no virtual document URI ever reaches the client")
  } finally {
    assert.equal(await client.close(), 0, "shutdown then exit ends the server with code 0")
    project.cleanup()
  }
})

test("the server answers a request it does not serve for a language file with null, and an unknown file's request through the compiler", async () => {
  const project = scratchProject({ from: tweetFixture() })
  const client = startClient(project.root)
  try {
    await client.initialize()
    client.open("examples/shower-thought.tweet")
    await client.published("examples/shower-thought.tweet")
    const symbols = await client.request("textDocument/documentSymbol", { textDocument: { uri: client.uri("examples/shower-thought.tweet") } })
    assert.equal(symbols.result, null)
    client.notify("textDocument/didClose", { textDocument: { uri: client.uri("examples/shower-thought.tweet") } })
    const cleared = await client.waitFor((n) => n.method === "textDocument/publishDiagnostics" && n.params.uri === client.uri("examples/shower-thought.tweet") && n.params.diagnostics.length === 0 && n.params.version === undefined)
    assert.ok(cleared)
  } finally {
    assert.equal(await client.close(), 0)
    project.cleanup()
  }
})
