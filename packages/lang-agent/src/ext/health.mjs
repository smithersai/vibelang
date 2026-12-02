// vibelang-lang-agent/ext/health: the `health` command (its COMMAND_TABLE row). No generator (design 12).
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { health, healthJson, healthText } from "../health/index.mjs"

const row = TABLE.commands.find((c) => c.name === "health")

async function run({ io, flags, load, commands, bin, extensions }) {
  const loaded = await load(), own = loaded.language.definition.cli?.bin ?? bin
  const report = await health(loaded, { commands, bin: own, extensions })
  const dir = join(loaded.root, "generated")
  if (flags.write) mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, "health.json"), healthJson(loaded, report, own))
  io.stdout(flags.json ? `${JSON.stringify(report, null, 2)}\n` : healthText(report, { backlog: flags.backlog === true }))
  return report.ok ? 0 : 1
}

export const extension = { id: "health", commands: [{ ...row, run }] }
