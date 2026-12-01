// `fmt --vibe`: host regions go through the compiler's own formatter (`formatSource` from vibelang/format) in this
// one process, each run trimmed of its surrounding blank space, which is kept as written so no form moves.
import { parse } from "vibelang-lang"
import { sameForms } from "../format.mjs"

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
          next = formatSource(`${core}\n`, "x.vibe", repositoryStyle(file)).replace(/\r?\n$/, "")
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
