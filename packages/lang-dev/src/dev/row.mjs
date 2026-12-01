// Commands of this package are their rows of the static command table (D20) plus `run`, so they always equal them.
import { existsSync } from "node:fs"
import { relative, resolve, sep } from "node:path"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }

export const row = (name, run) => ({ ...TABLE.commands.find((c) => c.name === name), run })
export const slash = (p) => p.split(sep).join("/")
export const shown = (io, file) => slash(relative(io.cwd, file)) || "."
/** Input files resolved against the working directory; a missing one is a usage error (exit 2, design 8.3). */
export function inputs(io, positionals) {
  const files = positionals.map((f) => resolve(io.cwd, f)), missing = positionals.filter((f, i) => !existsSync(files[i]))
  if (missing.length) io.stderr(`No such file: ${missing.join(", ")}.\n`)
  return missing.length ? undefined : files
}
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
