// vibelang-lang-agent/ext/mcp: the `mcp` command (11.2); the server and Effect load only when it runs.
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import T from "../mcp/text.json" with { type: "json" }

const row = TABLE.commands.find((c) => c.name === "mcp")

async function run({ io, flags, load, commands, bin, extensions }) {
  const { stdio, http, live } = flags, usage = (key) => (io.stderr(`${bin}: ${T.usage[key]} Usage: ${bin} ${row.usage}\n`), 2)
  if (stdio && http !== undefined) return usage("both")
  if (live && !flags.run) return usage("live")
  if (http !== undefined && !(Number.isInteger(http) && http > 0 && http < 65536)) return usage("port")
  const { serveMcp } = await import("../mcp/index.mjs")
  await serveMcp(await load(), { run: !!flags.run, live: !!live, ...(http !== undefined && { http }), context: { commands, bin, extensions } })
  return 0
}

export const extension = { id: "mcp", commands: [{ ...row, run }] }
