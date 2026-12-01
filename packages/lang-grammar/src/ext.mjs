// vibelang-lang-grammar/ext: the `grammar` command (its COMMAND_TABLE row) and the lark, tree-sitter and textmate
// generators of `vibe-lang build` (design 11.2, 12). Generators are pure functions of the definition (D21).
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parse } from "vibelang-lang"
import { generatedNotice } from "vibelang-lang-cli"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { larkGrammar } from "./lark.mjs"
import { textmateGrammar } from "./textmate.mjs"
import { treeSitterGrammar } from "./tree-sitter.mjs"

const json = (value) => JSON.stringify(value, null, 2) + "\n"
const noted = (notice, value) => ({ "//": notice, ...value })

/** Closed-world scope from `--scope <file>`: a program of the language (its declared names by type) or a JSON map. */
export function readScope(loaded, path) {
  const text = readFileSync(path, "utf8")
  if (!path.endsWith(loaded.language.extension)) return JSON.parse(text)
  const scope = {}
  for (const d of parse(loaded.language, text, { file: path }).declarations) (scope[d.type] ??= []).push(d.name)
  return scope
}

const grammar = { ...TABLE.commands.find((c) => c.name === "grammar"), async run({ io, flags, load }) {
  const modes = ["lark", "tree-sitter", "textmate"].filter((m) => flags[m])
  const fail = (text) => (io.stderr(`${text}\n`), 2)
  if (modes.length !== 1) return fail("Choose one of --lark, --tree-sitter or --textmate. Usage: grammar --lark [--profile forms|form:<id>] [--scope <file>] [--exact-limit <n>] [--manifest] | --tree-sitter | --textmate")
  if (modes[0] !== "lark" && ["profile", "scope", "exact-limit", "manifest"].some((f) => flags[f] !== undefined)) return fail(`--profile, --scope, --exact-limit and --manifest go with --lark only.`)
  const loaded = await load(), language = loaded.language
  if (modes[0] === "textmate") return (io.stdout(json(textmateGrammar(language))), 0)
  if (modes[0] === "tree-sitter") return (io.stdout(Object.entries(treeSitterGrammar(language)).map(([p, t]) => `==> generated/tree-sitter/${p} <==\n${t}`).join("\n")), 0)
  const profile = flags.profile ?? "forms"
  if (profile !== "forms" && !language.forms.some((f) => `form:${f.id}` === profile)) return fail(`Unknown profile "${profile}": use forms or one of ${language.forms.map((f) => `form:${f.id}`).join(", ")}.`)
  const limit = flags["exact-limit"]
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0)) return fail("--exact-limit takes a whole number.")
  let scope
  if (flags.scope !== undefined) {
    const path = resolve(io.cwd, String(flags.scope))
    if (!existsSync(path)) return fail(`No such file: ${flags.scope}.`)
    try { scope = readScope(loaded, path) } catch (error) { return fail(`--scope ${flags.scope} is not a ${language.extension} program or a JSON map of type names to names: ${error.message}`) }
  }
  const g = larkGrammar(language, { profile, ...(scope && { scope }), ...(limit !== undefined && { exactLimit: limit }) })
  io.stdout(flags.manifest ? json(g.manifest) : g.text)
  return 0
} }

const lark = { id: "lark", summary: "generated/<name>.lark and its manifest: the Lark grammar of the forms profile.", async generate({ loaded }) {
  const name = loaded.language.name, notice = generatedNotice(loaded), g = larkGrammar(loaded.language)
  return [{ path: `generated/${name}.lark`, content: `// ${notice}\n${g.text}` }, { path: `generated/${name}.lark.manifest.json`, content: json(noted(notice, g.manifest)) }]
} }
const treeSitter = { id: "tree-sitter", summary: "generated/tree-sitter/**: a standalone tree-sitter grammar with highlight and injection queries.", async generate({ loaded }) {
  const notice = generatedNotice(loaded)
  return Object.entries(treeSitterGrammar(loaded.language)).map(([path, text]) => ({
    path: `generated/tree-sitter/${path}`,
    content: path.endsWith(".json") ? json(noted(notice, JSON.parse(text))) : `${path.endsWith(".scm") ? ";" : "//"} ${notice}\n${text}`,
  }))
} }
const textmate = { id: "textmate", summary: "generated/syntaxes/<name>.tmLanguage.json: the TextMate grammar source.<name>.", async generate({ loaded }) {
  return [{ path: `generated/syntaxes/${loaded.language.name}.tmLanguage.json`, content: json(noted(generatedNotice(loaded), textmateGrammar(loaded.language))) }]
} }

export const extension = { id: "vibelang-lang-grammar", commands: [grammar], generators: [lark, treeSitter, textmate] }
