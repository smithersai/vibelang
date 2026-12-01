import { build } from "../build.mjs"
import { say } from "../project.mjs"
import { command } from "./row.mjs"

export default command("build", async ({ io, flags, load, extensions, commands, bin }) => {
  const loaded = await load()
  let result
  try {
    result = await build({ loaded, io, commands, bin: loaded.language.definition.cli?.bin ?? bin, extensions }, { write: !flags.check })
  } catch (error) {
    // A generator fails by throwing (the SKILL over its budget, D16): exit 1 with its message, not a stack.
    return (io.stderr(`${say("buildFailed", { bin, error: error?.message ?? error })}\n`), 1)
  }
  if (!flags.check) return (io.stdout(result.files.map((f) => `wrote ${f}\n`).join("")), 0)
  for (const f of result.stale) io.stdout(`${say("stale", { f })}\n`)
  return result.stale.length ? 1 : 0
})
