// Pure projections of a language definition and its package metadata. The CLI owns I/O and dispatch.
import { runs } from "./scan.mjs"

export function languageCommands(language) {
  return Object.entries(language.definition.cli?.commands ?? {}).map(([name, c]) => ({
    name, summary: c.summary,
    usage: c.usage ?? [name, c.subcommands ? `<${c.subcommands.join("|")}>` : "", ...(c.flags ?? []).map((f) => `[--${f}]`)].filter(Boolean).join(" "),
    flags: (c.flags ?? []).map((f) => ({ name: f, type: "string", summary: "A flag of the language's own command (a value, or none for a switch)." })),
    home: language.name,
  }))
}

export function parseArgs(spec, argv) {
  const flags = {}, positionals = [], byName = new Map(spec.flags.map((f) => [f.name, f]))
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") return { flags, positionals, rest: argv.slice(i + 1) }
    if (!arg.startsWith("--")) {
      positionals.push(arg)
      continue
    }
    const eq = arg.indexOf("="), name = arg.slice(2, eq < 0 ? undefined : eq), f = byName.get(name), type = f?.type
    if (!f) return { error: `Unknown flag --${name} for \`${spec.name}\`. Usage: ${spec.usage}` }
    const value = eq >= 0 ? arg.slice(eq + 1) : type === "boolean" ? "true" : argv[++i]
    if (value === undefined) return { error: `--${name} needs a value.` }
    if (type === "number" && !Number.isFinite(Number(value))) return { error: `--${name} takes a number.` }
    flags[name] = type === "boolean" ? value !== "false" : type === "number" ? Number(value) : type === "strings" ? [...(flags[name] ?? []), value] : value
  }
  return { flags, positionals, rest: [] }
}

export function splitArgs(argv) {
  const args = []
  let lang, help = false, version = false, command
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (command !== undefined) args.push(a)
    else if (a === "--lang") lang = argv[++i]
    else if (a.startsWith("--lang=")) lang = a.slice(7)
    else if (a === "--help" || a === "-h") help = true
    else if (a === "--version") version = true
    else command = a
  }
  return { lang, help, version, command, args }
}

export function parseCommand(impl, args, language) {
  const command = impl.name
  // `replay` runs a program too, so it takes the same language flags as `run` (13.4).
  const run = command === "run" || command === "replay" ? language?.definition.run ?? {} : {}
  const extra = [...Object.entries(run.options ?? {}).map(([name, type]) => ({ name, type })), ...Object.values(run.provideOptions ?? {}).map((o) => ({ name: o.flag, type: o.type }))]
  return parseArgs({ ...impl, flags: [...impl.flags, ...extra.filter((f, i) => extra.findIndex((g) => g.name === f.name) === i)] }, args)
}

const has = (files, path) => files.some((f) => f.path === path || f.path.startsWith(`${path}/`))
export function registryField(language, { definition, compiler, files, bin, mcp, old = {} }) {
  const { name, extension, hash } = language
  const https = (v) => typeof v === "string" && v.startsWith("https:") ? v : undefined
  const grammar = Object.fromEntries([["lark", `generated/${name}.lark`], ["treeSitter", "generated/tree-sitter"], ["textmate", `generated/syntaxes/${name}.tmLanguage.json`]].filter(([, p]) => has(files, p)))
  return {
    kit: 1, name, extension, definition, language: "generated/language.json",
    hash, compiler: language.definition.compiler ?? compiler,
    ...(has(files, `generated/skills/${name}/SKILL.md`) && { skill: `generated/skills/${name}/SKILL.md` }),
    ...(Object.keys(grammar).length && { grammar }),
    ...(has(files, "generated/explainer.html") && { explainer: "generated/explainer.html" }),
    ...(https(old.playground) ? { playground: old.playground } : has(files, "generated/playground.html") && { playground: "generated/playground.html" }),
    ...(https(old.mcp?.url) || mcp ? { mcp: { ...(mcp && { command: `${bin} mcp --stdio` }), ...(https(old.mcp?.url) && { url: old.mcp.url }) } } : {}),
    ...(old.health !== undefined && { health: old.health }),
    ...(old.repository !== undefined && { repository: old.repository }),
  }
}

// Program.imports is the language binding index. The compiler can also follow
// side-effect imports, re-exports, dynamic string imports and reference paths.
export function unavailableImport(source, supplied) {
  let prefix = ""
  for (const { start, end, kind } of runs(source)) {
    const text = source.slice(start, end)
    if (kind === "code") {
      prefix += text
      continue
    }
    if (kind === "comment") {
      const path = /^\/\/\/\s*<reference\s+path\s*=\s*["']([^"']+)/.exec(text)?.[1]
      if (path && !supplied(path)) return path
      prefix += " "
      continue
    }
    const modulePath = /\b(?:import\s*\(?|require\s*\()\s*$/.test(prefix) ||
      (/\bfrom\s*$/.test(prefix) && /\b(?:import\b|export\s*(?:type\s*)?[{*])/.test(prefix))
    if (modulePath && (kind === "string" || kind === "template")) {
      const path = text.slice(1, -1)
      if (path.includes("\\") || path.startsWith("file:") || /^[A-Za-z]:/.test(path)) return path
      if ((path.startsWith(".") || path.startsWith("/") || path.split("/").includes("..")) && !supplied(path)) return path
    }
    // An imported or exported binding may itself be quoted.
    prefix = !modulePath && /[{,]\s*$/.test(prefix) ? prefix + "_" : ""
  }
}

// Case and Unicode aliases can overwrite one another on a case-insensitive disk.
// Reserve generated paths and reject a file used as a directory in either order.
export function invalidVirtualName(names, extension) {
  const files = new Set(), dirs = new Set()
  for (const name of names) {
    const language = name.endsWith(extension)
    if ((!language && !name.endsWith(".vibe")) || /[\\:\0\r\n]/.test(name)) return name
    const parts = name.normalize().toLowerCase().replace(/^\.\//, "").split("/")
    if (parts.some((p) => !p || p === "." || p === "..")) return name
    let path = ""
    for (const part of parts) {
      if (files.has(path)) return name
      dirs.add(path)
      path += "/" + part
    }
    for (const output of language ? [path, path + ".vibe", path + ".vibe.map"] : [path]) {
      if (files.has(output) || dirs.has(output)) return name
      files.add(output)
    }
  }
}
