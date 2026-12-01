// vibelang-lang-agent/ext/context: the `context` command (design 11.2), equal to its COMMAND_TABLE row.
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { contextSlice } from "../context/index.mjs"

const row = TABLE.commands.find((c) => c.name === "context")

async function run({ io, flags, load, bin }) {
  const budget = flags.budget ?? 1500
  if (typeof flags.focus !== "string" || !flags.focus) return (io.stderr(`${bin}: context needs --focus <Thing>. Usage: ${row.usage}\n`), 2)
  if (!Number.isInteger(budget) || budget < 1) return (io.stderr(`${bin}: --budget takes a whole number of tokens above 0.\n`), 2)
  const loaded = await load()
  let slice
  try {
    slice = await contextSlice(loaded, { focus: flags.focus, budget })
  } catch (error) {
    if (error?.code !== "unknown-focus") throw error
    return (io.stderr(`${bin}: ${error.message}\n`), 2)
  }
  io.stdout(flags.json ? `${JSON.stringify({ focus: flags.focus, budget, ...slice }, null, 2)}\n` : slice.text)
  return 0
}

export const extension = { id: "context", commands: [{ ...row, run }] }
