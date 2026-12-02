import { run } from "../run.mjs"
import { command, inputs } from "./row.mjs"

export default command("run", async ({ io, flags, positionals, rest, load, extensions }) => {
  if (positionals.length !== 1) return (io.stderr("run takes exactly one file.\n"), 2)
  const files = inputs(io, positionals)
  if (!files) return 2
  const loaded = await load()
  const result = await run(loaded, { file: files[0], flags, args: rest, stdio: "pipe", extensions })
  if (result.stdout) io.stdout(result.stdout)
  if (result.stderr) io.stderr(result.stderr)
  return result.code
})
