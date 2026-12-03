// The schema pack's transformEmit hook: a schema's declaration reads as the source declares it. The lowering
// writes the type first (`interface User extends Schema.Schema.Type<typeof User> {}` or `type Code = typeof
// Code.Type`) so the value can refer to it; the .d.ts names the value first and the type as `typeof X.Type`.
import type { EmitContext, EmitResult } from "vibelang-lang-mapper"

const TYPE = /^(export )?(?:interface ([\w$]+) extends Schema\.Schema\.Type<typeof \2> \{\n\}|type ([\w$]+) = typeof \3\.Type;)\n/gm

/** The end (exclusive) of the statement starting at `from`: the line where brackets close and it ends in `;`. */
function statementEnd(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if ("{([<".includes(ch)) depth++
    else if ("})]".includes(ch) || ch === ">" && text[i - 1] !== "=") depth--
    else if (ch === "\n" && depth <= 0 && text[i - 1] === ";") return i + 1
  }
  return text.length
}

export function reorderSchemaTypes(text: string): string {
  let out = text
  for (const m of [...text.matchAll(TYPE)].reverse()) {
    const name = m[2] ?? m[3], exported = m[1] ?? ""
    const line = `${exported}type ${name} = typeof ${name}.Type;\n`
    const rest = out.slice(m.index + m[0].length)
    const value = new RegExp(`^(export )?declare const ${name.replace(/\$/g, "\\$")}: `, "m").exec(rest)
    if (!value) { out = out.slice(0, m.index) + line + rest; continue }
    const end = m.index + m[0].length + statementEnd(rest, value.index)
    out = out.slice(0, m.index) + out.slice(m.index + m[0].length, end) + line + out.slice(end)
  }
  return out
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts" || !ctx.text.includes(".Type")) return undefined
  const text = reorderSchemaTypes(ctx.text)
  return text === ctx.text ? undefined : { text }
}
