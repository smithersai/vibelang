// `fmt --vibe`: host regions go through the compiler's own formatter (`formatSource` from vibelang/format) in this
// one process, each run trimmed of its surrounding blank space, which is kept as written so no form moves.
import { parse } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"
import { sameForms } from "../format.mjs"

/** Host text with each literal rewrite of the definition (5.6; `1.5 ether` is not VibeLang) replaced by an identifier
 * of the same length, read at word starts in code as vibelang-lang-code reads them; `restore` puts them back. */
export function maskLiterals(language, text) {
  const rules = (language.definition.rewrite?.literals ?? []).map((r) => new RegExp(r.kind === "unit" ? `^[0-9][0-9_]*(?:\\.[0-9]+)?[ \\t]+(?:${Object.keys(r.units).join("|")})(?![\\w$])` : `^(?:${r.match})(?![\\w$])`))
  const found = []
  let out = "", last = 0
  for (const r of rules.length ? runs(text) : []) {
    for (let i = r.start; r.kind === "code" && i < r.end;) {
      if (!/[\w$]/.test(text[i]) || /[\w$.]/.test(text[i - 1] ?? "")) { i++; continue }
      const rest = text.slice(i, r.end), m = rules.map((re) => re.exec(rest)).find(Boolean)
      if (!m) { i += /^[0-9][\w.]*|^[\w$]+/.exec(rest)[0].length; continue }
      const id = `$${found.length.toString(36)}$`.padEnd(m[0].length, "$")
      found.push([new RegExp(`(?<![\\w$])${id.replace(/\$/g, "\\$")}(?![\\w$])`), m[0]])
      out += text.slice(last, i) + id
      i = last = i + m[0].length
    }
  }
  return { text: out + text.slice(last), restore: (t) => found.reduce((acc, [re, literal]) => acc.replace(re, () => literal), t) }
}

export async function hostFormatter() {
  const { formatSource, repositoryStyle } = await import("vibelang/format")
  return (language, text, file, warn) => {
    let out = "", at = 0
    for (const h of parse(language, text).host) {
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text.slice(h.start, h.end))
      out += text.slice(at, h.start) + lead
      at = h.end
      let next = core
      if (core) {
        try {
          const masked = maskLiterals(language, core)
          next = masked.restore(formatSource(`${masked.text}\n`, "x.vibe", repositoryStyle(file)).replace(/\r?\n$/, ""))
        } catch (error) {
          warn(`host text not formatted: ${String(error.message).split("\n")[0].replace(/^x\.vibe: /, "")}`)
        }
      }
      out += next + trail
    }
    out += text.slice(at)
    if (sameForms(language, text, out, { host: false })) return out
    warn("host text not formatted: formatting it would change how the forms are read")
    return text
  }
}
