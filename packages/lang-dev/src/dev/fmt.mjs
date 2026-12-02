// `fmt [files...] [--check | --write] [--vibe]` (design 11.2): formats the forms of language files.
import { readFileSync, writeFileSync } from "node:fs"
import { parse } from "vibelang-lang"
import { sourceFiles } from "vibelang-lang-cli"
import { formatProgram } from "../format.mjs"
import { lineDiff } from "./diff.mjs"
import { hostFormatter } from "./host.mjs"
import { inputs, plural, row, shown } from "./row.mjs"

export const fmt = row("fmt", async ({ io, flags, positionals, load, bin }) => {
  if (flags.check && flags.write) return (io.stderr("fmt takes --check or --write, not both.\n"), 2)
  const given = inputs(io, positionals)
  if (!given) return 2
  const loaded = await load(), files = given.length ? given : sourceFiles(loaded)
  let host
  if (flags.vibe) {
    try {
      host = await hostFormatter()
    } catch (error) {
      return (io.stderr(`fmt --vibe needs vibelang/format from the vibelang package: ${error.message}\n`), 2)
    }
  }
  const changed = [], unformatted = []
  for (const file of files) {
    const source = readFileSync(file, "utf8"), name = shown(io, file)
    const errors = parse(loaded.language, source).diagnostics.filter((d) => d.category === "error").length
    if (errors) {
      io.stderr(`${name}: not formatted; it has ${plural(errors, "error")} (see \`${bin} check\`).\n`)
      continue
    }
    let next = formatProgram(loaded.language, source)
    if (host) next = host(loaded.language, next, file, (text) => (unformatted.includes(name) || unformatted.push(name), io.stderr(`${name}: ${text}\n`)))
    if (next === source) continue
    changed.push(name)
    if (flags.write) writeFileSync(file, next)
    else if (!flags.check) {
      const d = lineDiff(source, next)
      io.stdout(`${name}: ${plural(d.removed, "line")} would be replaced by ${d.added}\n${d.text}\n`)
    }
  }
  const of = `${changed.length} of ${plural(files.length, "file")}`
  // Host text `--vibe` could not format is a failure of the command, whatever the mode (design 8.3).
  const failed = unformatted.length ? ` ${plural(unformatted.length, "file")} could not be formatted (host text; see above).` : ""
  if (flags.write) io.stdout(`${changed.map((n) => `formatted ${n}\n`).join("")}fmt: formatted ${of}.${failed}\n`)
  else if (flags.check) io.stdout(`${changed.map((n) => `not formatted: ${n}\n`).join("")}fmt --check: ${of} ${changed.length === 1 ? "is" : "are"} not formatted.${failed}\n`)
  else io.stdout(`fmt: ${of} would change.${changed.length ? ` Run \`${bin} fmt --write\` to rewrite them.` : ""}${failed}\n`)
  return (flags.check && changed.length) || unformatted.length ? 1 : 0
})
