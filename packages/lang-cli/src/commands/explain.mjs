import CODES from "vibelang-lang/codes.json" with { type: "json" }
import { say } from "../project.mjs"
import { command } from "./row.mjs"

const block = (title, text) => (text ? `\n${title}:\n${text.split("\n").map((l) => `  ${l}`).join("\n")}\n` : "")
const entry = (code, c) => `${code}: ${c.title}\n\n${c.explain}\n${block("Bad", c.bad)}${block("Good", c.good)}`
export default command("explain", async ({ io, positionals, load, quiet = load }) => {
  const code = positionals[0]?.toUpperCase(), fail = (key) => (io.stderr(`${say(key, { code })}\n`), 2)
  if (!code) return fail("explainUsage")
  if (CODES[code]) return (io.stdout(entry(code, CODES[code])), 0)
  if (/^(TS|EK)\d+$/.test(code)) {
    const table = await import("vibelang-lang-dev/codes/vibe-codes.json", { with: { type: "json" } }).then((m) => m.default.codes, () => undefined)
    return !table ? fail("noCodeTable") : table[code] ? (io.stdout(entry(code, table[code])), 0) : fail("unknownCompilerCode")
  }
  // The hooks module's `codes` (a loader's SOL), then rules; loaded quietly: outside a language it is "Unknown code".
  const loaded = await quiet().catch(() => undefined), own = loaded?.hooks?.codes?.[code]
  if (own) return (io.stdout(entry(code, own)), 0)
  const rule = loaded?.language.rules.find((r) => r.code === code)
  if (!rule) return fail("unknownCode")
  const { id, kind, action, on, message, because, code: _, ...rest } = rule
  let text = `${code}: ${message}\n\nRule ${kind === "action" ? `${action}/${code}` : id} on ${on}.${because ? ` ${because}` : ""}\n${block("Rule", JSON.stringify(rest, null, 2))}`
  try {
    const { seededDefects } = await import("vibelang-lang-quality")
    const [defect] = seededDefects(loaded, { codes: [code] })
    if (defect) text += block("Fails", defect.mutant) + block("Passes", defect.base)
  } catch {}
  return (io.stdout(text), 0)
})
