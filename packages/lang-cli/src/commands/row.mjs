import { existsSync } from "node:fs"
import { resolve } from "node:path"
import TABLE from "../command-table.json" with { type: "json" }

export const command = (name, run) => ({ ...TABLE.commands.find((c) => c.name === name), run })
/** Input files resolved against the working directory; a missing one is a usage error (exit 2, design 8.3). */
export function inputs(io, positionals) {
  const files = positionals.map((f) => resolve(io.cwd, f)), missing = positionals.filter((f, i) => !existsSync(files[i]))
  if (missing.length) io.stderr(`No such file: ${missing.join(", ")}.\n`)
  return missing.length ? undefined : files
}
