import { readFileSync } from "node:fs"
import { join } from "node:path"
import { formatDiagnostic } from "vibelang-lang"
import { checkRegistry } from "../registry.mjs"
import { command } from "./row.mjs"

export default command("registry", async ({ io, flags, load }) => {
  const loaded = await load()
  if (!flags.check) return (io.stdout(JSON.stringify(JSON.parse(readFileSync(join(loaded.root, "package.json"), "utf8")).vibelang ?? null, null, 2) + "\n"), 0)
  const diagnostics = checkRegistry(loaded)
  io.stdout(diagnostics.length ? diagnostics.map((d) => formatDiagnostic(d)).join("\n") + "\n" : "registry field ok\n")
  return diagnostics.length ? 1 : 0
})
