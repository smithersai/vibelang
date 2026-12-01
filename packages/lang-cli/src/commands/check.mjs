import { formatDiagnostic } from "vibelang-lang"
import { check } from "../project.mjs"
import { command, inputs } from "./row.mjs"

export default command("check", async ({ io, flags, positionals, load, extensions }) => {
  const files = inputs(io, positionals)
  if (!files) return 2
  const loaded = await load()
  const result = await check(loaded, { files: files.length ? files : undefined, strictRules: !!flags["strict-rules"], typecheck: !flags["no-typecheck"], runtime: flags.runtime, extensions })
  const extra = []
  for (const ext of extensions) if (ext.checks) extra.push(...(await ext.checks({ loaded, result })))
  const diagnostics = [...result.diagnostics, ...extra]
  const ok = !diagnostics.some((d) => d.category === "error")
  if (flags.json) io.stdout(JSON.stringify({ ok, diagnostics, declarations: result.declarations.map(({ file, kind, form, type, name, line, exported }) => ({ file, kind, form, type, name, line, exported })), undecided: result.undecided, suppressed: result.suppressed }) + "\n")
  else if (diagnostics.length) io.stdout(diagnostics.map((d) => formatDiagnostic(d, flags.terse ? "terse" : "default")).join("\n") + "\n")
  if (result.undecided > 0 && !flags["strict-rules"]) io.stderr(`${result.undecided} rule checks could not be decided at compile time; they run as guards. List them with --strict-rules.\n`)
  return ok ? 0 : 1
})
