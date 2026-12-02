// The `editors` generator: VS Code, Neovim and Zed client files for both fixtures. The VS Code client runs against
// stub `vscode` modules, the Zed TOML is parsed with Bun's TOML reader, and the Neovim file is loaded by a headless
// nvim that starts the real proxy and receives its diagnostics. `build` writes the files and `build --check` is clean.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { generatedNotice, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, fixtures, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { editorFiles } from "../src/clients/index.mjs"
import { extension } from "../src/ext.mjs"
import { BIN } from "./fixtures/lsp/client.mjs"

const generate = async (root, files = []) => {
  const loaded = await loadLanguage({ cwd: root })
  const bin = loaded.language.definition.cli?.bin ?? "vibe-lang"
  return { loaded, bin, out: await extension.generators[0].generate({ loaded, bin, files, io: undefined, commands: [], extensions: [] }) }
}
const textmate = (name) => ({ path: `generated/syntaxes/${name}.tmLanguage.json`, content: "{}" })

test("both fixtures: six files under generated/editors, each with the generated notice, deterministic and machine-independent", async () => {
  for (const [lang, root] of Object.entries(fixtures())) {
    const { loaded, out } = await generate(root, [textmate(lang === "tweet" ? "tweet-fixture" : "eth-slice")])
    const name = loaded.language.name, notice = generatedNotice(loaded)
    assert.deepEqual(out.map((f) => f.path), ["generated/editors/vscode/package.json", "generated/editors/vscode/extension.js", "generated/editors/vscode/language-configuration.json", `generated/editors/nvim/${name}.lua`, "generated/editors/zed/extension.toml", `generated/editors/zed/languages/${name}/config.toml`])
    for (const f of out) {
      const first = f.content.split("\n")[0]
      assert.ok(f.path.endsWith(".json") ? JSON.parse(f.content)["//"] === notice : first.endsWith(notice), `${f.path} carries the notice`)
      assert.ok(!f.content.includes(root) && !f.content.includes(tmpdir()), `${f.path} has no absolute path`)
    }
    assert.deepEqual((await generate(root, [textmate(name)])).out, out, "the same inputs give the same files")
    const manifest = JSON.parse(out[0].content)
    assert.deepEqual(manifest.contributes.languages, [{ id: name, aliases: [name], extensions: [loaded.language.extension], configuration: "./language-configuration.json" }])
    assert.equal(manifest.contributes.grammars[0].path, `../../syntaxes/${name}.tmLanguage.json`)
    assert.equal(manifest.contributes.grammars[0].scopeName, `source.${name}`)
    assert.equal(JSON.parse((await generate(root)).out[0].content).contributes.grammars, undefined, "no grammar entry when the build made no TextMate grammar")
  }
})

test("the VS Code client starts `<bin> lsp --stdio` from node_modules/.bin, preferring the language's own bin", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lsp-vscode-")))
  try {
    const { out } = await generate(tweetFixture())
    const write = (path, text) => (mkdirSync(dirname(join(dir, path)), { recursive: true }), writeFileSync(join(dir, path), text))
    write("ext/extension.js", out[1].content)
    write("ext/node_modules/vscode/index.js", "exports.workspace = { workspaceFolders: [{ uri: { fsPath: process.env.LSP_TEST_ROOT } }] }\n")
    write("ext/node_modules/vscode-languageclient/node.js", "exports.made = []\nexports.LanguageClient = class { constructor(...args) { exports.made.push(args) } start() { this.started = true; return Promise.resolve() } stop() {} }\n")
    write("project/node_modules/.bin/vibe-lang", "#!/bin/sh\n")
    process.env.LSP_TEST_ROOT = join(dir, "project")
    const require = createRequire(join(dir, "ext/extension.js"))
    const client = require("./extension.js"), made = require("vscode-languageclient/node").made
    await client.activate()
    assert.equal(made.length, 1)
    const [id, , server, options] = made[0]
    assert.equal(id, "tweet-fixture")
    assert.deepEqual(server, { command: join(dir, "project/node_modules/.bin/vibe-lang"), args: ["lsp", "--stdio"], options: { cwd: join(dir, "project") } })
    assert.deepEqual(options.documentSelector, [{ scheme: "file", language: "tweet-fixture" }])
    write("project/node_modules/.bin/tweet-fixture", "#!/bin/sh\n")
    assert.equal(client.serverCommand(join(dir, "project")), join(dir, "project/node_modules/.bin/tweet-fixture"))
    assert.equal(client.serverCommand(join(dir, "nowhere")), "tweet-fixture")
  } finally {
    delete process.env.LSP_TEST_ROOT
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the Zed files are valid TOML (Bun's reader) naming the language, grammar, suffix and server", async () => {
  for (const root of [tweetFixture(), ethFixture()]) {
    const { loaded, out } = await generate(root)
    const toml = (text) => {
      const r = spawnSync("bun", ["-e", "process.stdout.write(JSON.stringify(Bun.TOML.parse(require('fs').readFileSync(0, 'utf8'))))"], { input: text, encoding: "utf8" })
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout)
    }
    const name = loaded.language.name, ext = toml(out[4].content), language = toml(out[5].content)
    assert.equal(ext.id, name)
    assert.equal(ext.schema_version, 1)
    assert.deepEqual(ext.language_servers[name].languages, [name])
    assert.equal(language.name, name)
    assert.equal(language.grammar, name.replace(/-/g, "_"))
    assert.deepEqual(language.path_suffixes, [loaded.language.extension.slice(1)])
  }
})

test("a headless Neovim loads the Lua file, sets the filetype, starts the proxy and shows its diagnostics", async (t) => {
  if (spawnSync("nvim", ["--version"]).status !== 0) return t.skip("nvim is not installed")
  const project = scratchProject({ from: tweetFixture() })
  try {
    const { out } = await generate(project.root)
    for (const f of out) (mkdirSync(dirname(join(project.root, f.path)), { recursive: true }), writeFileSync(join(project.root, f.path), f.content))
    writeFileSync(join(project.root, "probe.lua"), `
vim.cmd("edit cases/bad.tweet")
local ok = vim.wait(60000, function() return #vim.diagnostic.get(0) >= 8 end, 100)
local out = { ok = ok, filetype = vim.bo.filetype, parser = vim.treesitter.language.get_lang(vim.bo.filetype), clients = {}, diagnostics = {} }
for _, c in ipairs(vim.lsp.get_clients({ bufnr = 0 })) do table.insert(out.clients, { name = c.name, cmd = c.config.cmd }) end
for _, d in ipairs(vim.diagnostic.get(0)) do if d.severity == 1 then table.insert(out.diagnostics, (d.lnum + 1) .. ":" .. (d.col + 1) .. " " .. d.code) end end
table.sort(out.diagnostics)
io.stdout:write(vim.json.encode(out) .. "\\n")
vim.cmd("qa!")
`)
    const r = spawnSync("nvim", ["--headless", "--clean", "-c", "luafile generated/editors/nvim/tweet-fixture.lua", "-c", "luafile probe.lua"], { cwd: project.root, encoding: "utf8", timeout: 120_000 })
    const result = JSON.parse(r.stdout.trim().split("\n").at(-1))
    assert.equal(result.filetype, "tweet-fixture")
    assert.equal(result.parser, "tweet_fixture")
    assert.deepEqual(result.clients.map((c) => [c.name, c.cmd.slice(1)]), [["tweet-fixture", ["lsp", "--stdio"]]])
    assert.match(result.clients[0].cmd[0], /node_modules\/\.bin\/vibe-lang$/)
    assert.ok(result.ok, "eight error diagnostics arrived")
    assert.deepEqual(result.diagnostics, ["10:9 LK0102", "17:9 TS2322", "18:7 TW2101", "19:12 LK0102", "22:14 LK0210", "27:8 TW2201", "28:6 TW2202", "9:3 LK0101"])
  } finally {
    project.cleanup()
  }
})

test("`vibe-lang build` writes generated/editors/** with every extension installed, and `build --check` is clean", () => {
  for (const root of [tweetFixture(), ethFixture()]) {
    const project = scratchProject({ from: root })
    try {
      const build = spawnSync(process.execPath, [BIN, "build"], { cwd: project.root, encoding: "utf8" })
      assert.equal(build.status, 0, build.stderr)
      const name = JSON.parse(readFileSync(join(project.root, "package.json"), "utf8")).vibelang.name
      const manifest = JSON.parse(readFileSync(join(project.root, "generated/editors/vscode/package.json"), "utf8"))
      assert.equal(manifest.contributes.grammars?.[0].path, `../../syntaxes/${name}.tmLanguage.json`, "the grammar generator ran first, so the manifest names its grammar")
      readFileSync(join(project.root, `generated/editors/nvim/${name}.lua`), "utf8")
      const check = spawnSync(process.execPath, [BIN, "build", "--check"], { cwd: project.root, encoding: "utf8" })
      assert.equal(check.status, 0, check.stdout + check.stderr)
    } finally {
      project.cleanup()
    }
  }
})
