import { formatDiagnostic } from "vibelang-lang"
import { check, say } from "../project.mjs"
import { command, inputs } from "./row.mjs"

export default command("check", async ({ io, flags, positionals, load, extensions }) => {
  if (flags.json && flags.terse) return (io.stderr(`${say("jsonTerse")}\n`), 2)
  const files = inputs(io, positionals)
  if (!files) return 2
  const loaded = await load()
  const result = await check(loaded, { files: files.length ? files : undefined, strictRules: !!flags["strict-rules"], typecheck: !flags["no-typecheck"], runtime: flags.runtime, extensions, checks: extensions })
  const { ok, diagnostics } = result
  if (flags.json) io.stdout(JSON.stringify({ ok, diagnostics, declarations: result.declarations.map(({ file, kind, form, type, name, line, exported }) => ({ file, kind, form, type, name, line, exported })), undecided: result.undecided, suppressed: result.suppressed }) + "\n")
  else if (diagnostics.length) io.stdout(diagnostics.map((d) => formatDiagnostic(d, flags.terse ? "terse" : "default")).join("\n") + "\n")
  if (result.undecided > 0 && !flags["strict-rules"]) io.stderr(`${say(result.undecided > 1 ? "undecided" : "undecided.one", { n: result.undecided })}\n`)
  return ok ? 0 : 1
})
