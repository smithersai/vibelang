// vibelang-lang-agent/ext/context: the `context` command (design 11.2).
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { resolve } from "node:path"
import { contextSlice } from "../context/index.mjs"

const row = TABLE.commands.find((c) => c.name === "context")

async function run({ io, flags, positionals, load, bin }) {
  const budget = flags.budget ?? 1500, usage = (text) => (io.stderr(`${bin}: ${text}\n`), 2)
  if (typeof flags.focus !== "string" || !flags.focus) return usage(`context needs --focus <Thing>. Usage: ${row.usage}`)
  if (!Number.isInteger(budget) || budget < 1) return usage("--budget takes a whole number of tokens above 0.")
  const loaded = await load(), files = positionals.map((f) => resolve(io.cwd, f))
  let slice
  try {
    slice = await contextSlice(loaded, { focus: flags.focus, budget, ...(files[0] && { files }) })
  } catch (error) {
    if (!/-focus$|^ENOENT$/.test(error?.code)) throw error
    return usage(error.message)
  }
  io.stdout(flags.json ? `${JSON.stringify({ focus: flags.focus, budget, ...slice }, null, 2)}\n` : slice.text)
  return 0
}

export const extension = { id: "context", commands: [{ ...row, run }] }
