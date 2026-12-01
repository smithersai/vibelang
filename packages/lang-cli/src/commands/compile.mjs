import { readFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { formatDiagnostic, sortDiagnostics } from "vibelang-lang"
import { lowerFile, materialize, runtimeSpecifier, slash, sourceFiles } from "../project.mjs"
import { command, inputs } from "./row.mjs"

export default command("compile", async ({ io, flags, positionals, load, extensions }) => {
  const given = inputs(io, positionals)
  if (!given) return 2
  const loaded = await load()
  const files = given.length ? given : sourceFiles(loaded)
  const errors = (ds) => ds.filter((d) => d.category === "error")
  if (flags.stdout) {
    if (files.length !== 1) return (io.stderr("compile --stdout takes exactly one file.\n"), 2)
    const lowered = await lowerFile(loaded, files[0], readFileSync(files[0], "utf8"), { file: slash(relative(loaded.root, files[0])), runtime: runtimeSpecifier(loaded, resolve(files[0], ".."), flags.runtime) })
    io.stdout(lowered.code)
    if (lowered.diagnostics.length) io.stderr(sortDiagnostics(lowered.diagnostics).map((d) => formatDiagnostic(d)).join("\n") + "\n")
    return errors(lowered.diagnostics).length ? 1 : 0
  }
  const result = await materialize(loaded, files, { outDir: flags["out-dir"], runtime: flags.runtime, extensions })
  result.written.forEach((out, i) => {
    const ds = result.declarations[i]
    io.stdout(`${slash(relative(io.cwd, files[i]))} -> ${slash(relative(io.cwd, out))} (${ds.length} declaration${ds.length === 1 ? "" : "s"}${ds.length ? `: ${ds.map((d) => `${d.kind} ${d.name}`).join(", ")}` : ""})\n`)
  })
  if (result.diagnostics.length) io.stderr(result.diagnostics.map((d) => formatDiagnostic(d)).join("\n") + "\n")
  return errors(result.diagnostics).length ? 1 : 0
})
