// The `editors` generator's files (design 12): a VS Code extension, a Neovim Lua file and a Zed extension, each
// starting `<bin> lsp --stdio` from the project's node_modules/.bin. Pure: the definition, the bin and the files
// produced earlier in the same build (the TextMate grammar) are the only inputs.

const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const q = JSON.stringify

/** Files under generated/editors/ for `loaded`. `files` are the build's earlier outputs. */
export function editorFiles(loaded, { bin, notice, files = [] }) {
  const { name, extension, definition } = loaded.language, ext = extension.replace(/^\./, "")
  const parser = name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^(?=\d)/, "l_")
  const bins = [...new Set([bin, "vibe-lang"])], doc = definition.doc ?? `${name}, a VibeLang language.`
  const textmate = `generated/syntaxes/${name}.tmLanguage.json`, hasTextmate = files.some((f) => f.path === textmate)
  const pairs = [["{", "}"], ["[", "]"], ["(", ")"]]
  const vscode = {
    "//": notice,
    name: `${name}-vscode`, displayName: name, description: `${doc} Language server and grammar for ${extension} files.`,
    version: String(loaded.manifest?.version ?? "0.0.1"), publisher: "vibelang", private: true, license: String(loaded.manifest?.license ?? "Apache-2.0"),
    engines: { vscode: "^1.91.0" }, main: "./extension.js", activationEvents: [`onLanguage:${name}`],
    contributes: {
      languages: [{ id: name, aliases: [name], extensions: [extension], configuration: "./language-configuration.json" }],
      ...(hasTextmate ? { grammars: [{ language: name, scopeName: `source.${name}`, path: `../../syntaxes/${name}.tmLanguage.json` }] } : {}),
    },
    dependencies: { "vscode-languageclient": "9.0.1" },
  }
  const client = `// ${notice}
// VS Code client for ${name}: starts \`${bins[0]} lsp --stdio\` from the workspace's node_modules/.bin.
"use strict"
const { existsSync } = require("node:fs")
const { join } = require("node:path")
const { workspace } = require("vscode")
const { LanguageClient } = require("vscode-languageclient/node")

const LANGUAGE = ${q(name)}
const BINS = ${q(bins)}
let client

/** The server command: the first of BINS in <root>/node_modules/.bin, else the language's bin on PATH. */
function serverCommand(root) {
  for (const bin of BINS) {
    const path = join(root, "node_modules", ".bin", process.platform === "win32" ? \`\${bin}.cmd\` : bin)
    if (existsSync(path)) return path
  }
  return BINS[0]
}

async function activate() {
  const root = workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd()
  const server = { command: serverCommand(root), args: ["lsp", "--stdio"], options: { cwd: root } }
  client = new LanguageClient(LANGUAGE, LANGUAGE, server, { documentSelector: [{ scheme: "file", language: LANGUAGE }] })
  await client.start()
}

function deactivate() {
  return client?.stop()
}

module.exports = { activate, deactivate, serverCommand }
`
  const configuration = {
    "//": notice,
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: pairs,
    autoClosingPairs: [...pairs, ["\"", "\""], ["`", "`"]].map(([open, close]) => ({ open, close })),
    surroundingPairs: [...pairs, ["\"", "\""], ["`", "`"]],
  }
  const lua = `-- ${notice}
-- Neovim support for ${name} (${extension} files): the filetype, the tree-sitter parser name and the language
-- server. Load it from init.lua with dofile("<language root>/generated/editors/nvim/${name}.lua").
local language = ${q(name)}
vim.filetype.add({ extension = { [${q(ext)}] = language } })

-- The tree-sitter grammar is generated/tree-sitter (parser ${parser}). When parser.so has been built there
-- (\`tree-sitter build -o parser.so\` in that directory) it is registered for the filetype.
local here = debug.getinfo(1, "S").source:sub(2):match("(.*)/") or "."
local so = here .. "/../../tree-sitter/parser.so"
if vim.uv.fs_stat(so) then pcall(vim.treesitter.language.add, ${q(parser)}, { path = so }) end
vim.treesitter.language.register(${q(parser)}, language)

local function server_cmd(root)
  for _, bin in ipairs(${`{ ${bins.map((b) => q(b)).join(", ")} }`}) do
    local path = root .. "/node_modules/.bin/" .. bin
    if vim.fn.executable(path) == 1 then return { path, "lsp", "--stdio" } end
  end
  return { ${q(bins[0])}, "lsp", "--stdio" }
end

vim.api.nvim_create_autocmd("FileType", {
  pattern = language,
  callback = function(args)
    local root = vim.fs.root(args.buf, { "package.json" }) or vim.fn.getcwd()
    vim.lsp.start({ name = language, cmd = server_cmd(root), root_dir = root })
  end,
})
`
  const zed = `# ${notice}
# Zed extension for ${name}. Zed runs an extension's language server through the extension's own code; until
# one is written, point Zed at the kit's server in settings.json:
#   "lsp": { ${q(name)}: { "binary": { "path": "node_modules/.bin/${bins[0]}", "arguments": ["lsp", "--stdio"] } } }
# and add [grammars.${parser}] with the repository URL and commit that hold generated/tree-sitter.
id = ${q(name)}
name = ${q(name)}
version = ${q(String(loaded.manifest?.version ?? "0.0.1"))}
schema_version = 1
authors = []
description = ${q(doc)}

[language_servers.${q(name)}]
name = ${q(`${name} (vibe-lang)`)}
languages = [${q(name)}]
`
  const zedLanguage = `# ${notice}
name = ${q(name)}
grammar = ${q(parser)}
path_suffixes = [${q(ext)}]
line_comments = ["// "]
block_comment = ["/* ", " */"]
tab_size = 2
brackets = [
  { start = "{", end = "}", close = true, newline = true },
  { start = "[", end = "]", close = true, newline = false },
  { start = "(", end = ")", close = true, newline = false },
  { start = "\\"", end = "\\"", close = true, newline = false, not_in = ["string"] },
]
`
  return [
    { path: "generated/editors/vscode/package.json", content: json(vscode) },
    { path: "generated/editors/vscode/extension.js", content: client },
    { path: "generated/editors/vscode/language-configuration.json", content: json(configuration) },
    { path: `generated/editors/nvim/${name}.lua`, content: lua },
    { path: "generated/editors/zed/extension.toml", content: zed },
    { path: `generated/editors/zed/languages/${name}/config.toml`, content: zedLanguage },
  ]
}
