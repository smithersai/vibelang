import { build } from "../build.mjs"
import { command } from "./row.mjs"

export default command("build", async ({ io, flags, load, extensions, commands, bin }) => {
  const loaded = await load()
  const result = await build({ loaded, io, commands, bin: loaded.language.definition.cli?.bin ?? bin, extensions }, { write: !flags.check })
  if (!flags.check) return (io.stdout(result.files.map((f) => `wrote ${f}\n`).join("")), 0)
  for (const f of result.stale) io.stdout(`${f}:1:1 - error LK0402: ${f} is stale. Run \`vibe-lang build\`.\n`)
  return result.stale.length ? 1 : 0
})
