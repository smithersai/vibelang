import CODES from "vibelang-lang/codes.json" with { type: "json" }
import { command } from "./row.mjs"

const block = (title, text) => (text ? `\n${title}:\n${text.split("\n").map((l) => `  ${l}`).join("\n")}\n` : "")
export default command("explain", async ({ io, positionals, load }) => {
  const code = positionals[0]?.toUpperCase()
  if (!code) return (io.stderr("explain takes a code, such as LK0101.\n"), 2)
  if (CODES[code]) {
    const c = CODES[code]
    return (io.stdout(`${code}: ${c.title}\n\n${c.explain}\n${block("Bad", c.bad)}${block("Good", c.good)}`), 0)
  }
  if (/^(TS|EK)\d+$/.test(code)) {
    let table
    try {
      table = (await import("vibelang-lang-dev/codes/vibe-codes.json", { with: { type: "json" } })).default
    } catch {
      return (io.stderr(`${code}: the compiler code table is not installed (vibelang-lang-dev).\n`), 2)
    }
    const row = table[code] ?? table.codes?.[code]
    if (!row) return (io.stderr(`Unknown compiler code ${code}.\n`), 2)
    return (io.stdout(`${code}: ${row.title ?? row.message ?? ""}\n${row.explain ? `\n${row.explain}\n` : ""}`), 0)
  }
  const loaded = await load().catch(() => undefined)
  const rule = loaded?.language.rules.find((r) => r.code === code)
  if (!rule) return (io.stderr(`Unknown code ${code}.\n`), 2)
  const { id, kind, action, on, message, because, code: _, ...rest } = rule
  let text = `${code}: ${message}\n\nRule ${kind === "action" ? `${action}/${code}` : id} on ${on}.${because ? ` ${because}` : ""}\n${block("Rule", JSON.stringify(rest, null, 2))}`
  try {
    const { seededDefects } = await import("vibelang-lang-quality")
    const [defect] = seededDefects(loaded, { codes: [code] })
    if (defect) text += block("Fails", defect.mutant) + block("Passes", defect.base)
  } catch {}
  return (io.stdout(text), 0)
})
