// vibelang-lang-editor/ext: the `lsp` command (its COMMAND_TABLE row) and the `editors` generator (design 11.2, 12).
import { generatedNotice } from "vibelang-lang-cli"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { editorFiles } from "./clients/index.mjs"
import { serveLsp } from "./lsp/index.mjs"

const lsp = {
  ...TABLE.commands.find((c) => c.name === "lsp"),
  async run({ io, flags, load }) {
    if (!flags.stdio) return (io.stderr("The language server speaks over stdin and stdout only. Usage: lsp --stdio\n"), 2)
    await serveLsp(await load())
    return 0
  },
}

const editors = {
  id: "editors",
  summary: "generated/editors/**: a VS Code extension, a Neovim Lua file and a Zed extension that start `<bin> lsp --stdio`.",
  async generate({ loaded, bin, files }) {
    return editorFiles(loaded, { bin, notice: generatedNotice(loaded), files })
  },
}

export const extension = { id: "vibelang-lang-editor", commands: [lsp], generators: [editors] }
