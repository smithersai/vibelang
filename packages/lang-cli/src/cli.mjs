// The dispatcher: one static command table (D20), global flags, extension commands and the language's own.
import TABLE from "./command-table.json" with { type: "json" }
import { createRequire } from "node:module"
import { formatDiagnostic } from "vibelang-lang"
import { loadExtensions } from "./extensions.mjs"
import { LanguageLoadError, loadLanguage, say } from "./project.mjs"
import { commands as own } from "./commands/index.mjs"

export const COMMAND_TABLE = TABLE.commands
export const COMMAND_HOME = Object.fromEntries(COMMAND_TABLE.map((c) => [c.name, c.home]))

export function nodeIo() {
  return { cwd: process.cwd(), env: process.env, stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }
}

export function languageCommands(language) {
  return Object.entries(language.definition.cli?.commands ?? {}).map(([name, c]) => ({
    name, summary: c.summary,
    usage: c.usage ?? [name, c.subcommands ? `<${c.subcommands.join("|")}>` : "", ...(c.flags ?? []).map((f) => `[--${f}]`)].filter(Boolean).join(" "),
    flags: (c.flags ?? []).map((f) => ({ name: f, type: "string", summary: say("languageFlag") })),
    home: language.name,
  }))
}

export async function kitContext(loaded, options = {}) {
  return {
    commands: [...COMMAND_TABLE, ...languageCommands(loaded.language)],
    bin: options.bin ?? loaded.language.definition.cli?.bin ?? "vibe-lang",
    extensions: options.extensions ?? (await loadExtensions(loaded.root)),
  }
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

const same = (a, b) => JSON.stringify([a.name, a.usage, a.flags]) === JSON.stringify([b.name, b.usage, b.flags])

export async function main(argv, io = {}, options = {}) {
  const sys = { ...nodeIo(), ...io }, bin = options.name ?? "vibe-lang", args = []
  let lang, help = false, version = false, command, loadedLanguage
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (command !== undefined) args.push(a)
    else if (a === "--lang") lang = argv[++i]
    else if (a.startsWith("--lang=")) lang = a.slice(7)
    else if (a === "--help" || a === "-h") help = true
    else if (a === "--version") version = true
    else command = a
  }
  if (version) return (sys.stdout(`${bin} 0.0.1 (vibelang ${createRequire(import.meta.url)("vibelang/package.json").version})\n`), 0)
  const fail = (text) => (sys.stderr(`${text}\n`), 2)
  const load = async () => (loadedLanguage ??= await loadLanguage({ cwd: sys.cwd, lang, definition: options.definition }))
  const language = (await load().catch(() => undefined))?.language
  const extensions = options.extensions ?? (await loadExtensions(sys.cwd))
  const declared = languageCommands(language ?? { definition: {} }), commands = [...COMMAND_TABLE, ...declared]
  for (const c of options.commands ?? []) if (!declared.some((k) => k.name === c.name)) return fail(say("undeclared", { bin, name: c.name }))
  for (const c of extensions.flatMap((e) => e.commands ?? [])) if (COMMAND_TABLE.some((r) => r.name === c.name && !same(r, c))) return fail(say("rowDiffers", { bin, name: c.name }))
  const usage = `${say("usage", { bin, rows: commands.map((r) => `  ${r.usage.padEnd(48)} ${r.summary}`).join("\n") })}\n`
  if (help || command === undefined) return ((help ? sys.stdout : sys.stderr)(usage), help ? 0 : 2)
  const impl = [...own, ...extensions.flatMap((e) => e.commands ?? []), ...(options.commands ?? [])].find((c) => c.name === command)
  if (!impl) return COMMAND_HOME[command] ? fail(say("needsPackage", { name: command, home: COMMAND_HOME[command] })) : fail(say("unknownCommand", { bin, name: command, usage }))
  // `replay` runs a program too, so it takes the same language flags as `run` (13.4).
  const run = command === "run" || command === "replay" ? language?.definition.run ?? {} : {}
  const extra = [...Object.entries(run.options ?? {}).map(([name, type]) => ({ name, type })), ...Object.values(run.provideOptions ?? {}).map((o) => ({ name: o.flag, type: o.type }))]
  const parsed = parseArgs({ ...impl, flags: [...impl.flags, ...extra.filter((f, i) => extra.findIndex((g) => g.name === f.name) === i)] }, args)
  if (parsed.error) return fail(`${bin}: ${parsed.error}`)
  const loadOrReport = () => load().catch((error) => {
    if (error instanceof LanguageLoadError) (sys.stderr(error.diagnostics.map((d) => formatDiagnostic(d)).join("\n") + "\n"), (error.reported = true))
    throw error
  })
  try {
    return await impl.run({ io: sys, flags: parsed.flags, positionals: parsed.positionals, rest: parsed.rest, load: loadOrReport, quiet: load, extensions, commands, bin })
  } catch (error) {
    if (error?.reported) return 2
    throw error
  }
}
