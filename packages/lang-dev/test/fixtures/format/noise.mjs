// Layout noise for the formatter properties, shared by format-properties.test.mjs and the cli-dev proof script.
import { lower, parse } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"

const rng = (seed) => () => ((seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296)
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const blank = (r) => pick(r, [" ", "  ", "\t", " \t ", "   "])

/** Layout noise only: indentation, spacing between tokens and around commas, `;` separators, alias keys, a `}` on
 * the last statement's line. The canonical printing of the result must be the original sampled text. */
export function perturb(language, source, seed) {
  const r = rng(seed), program = parse(language, source), edits = []
  for (const d of program.declarations) {
    const form = language.forms.find((f) => f.id === d.form)
    let joined = false
    d.statements.forEach((s, i) => {
      const field = form.fields.find((f) => f.name === s.field), line = source.lastIndexOf("\n", s.start) + 1
      if (!joined) edits.push([line, s.start, pick(r, ["", " ", "\t", "    ", "  \t"])])
      if (s.key.length && field.keys.length > 1 && r() < 0.6) edits.push([s.key[0].start, s.key[s.key.length - 1].end, pick(r, field.keys)])
      const from = s.key.length ? s.key[s.key.length - 1].end : s.start, text = source.slice(from, s.end)
      let noisy = ""
      for (const run of runs(text)) {
        const t = text.slice(run.start, run.end)
        noisy += run.kind !== "code" ? t : t.replace(/ /g, () => blank(r)).replace(/,/g, () => pick(r, [",", " ,", " , ", ",\t"]))
      }
      edits.push([from, s.end, s.key.length && !/^\s/.test(noisy) ? ` ${noisy}` : noisy])
      const next = d.statements[i + 1]
      joined = !!next && r() < 0.3
      if (joined) edits.push([s.end, next.start, pick(r, ["; ", ";", " ;\t"])])
      else if (r() < 0.2) edits.push([s.end, s.end, ";"])
    })
    const last = d.statements.at(-1)
    if (last && d.body && r() < 0.3) edits.push([last.end, d.body.end - 1, blank(r)])
  }
  let out = source
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0] || b[1] - a[1])) out = out.slice(0, start) + text + out.slice(end)
  return out
}

/** Comments and blank lines added between statements and after them: the output differs, but must be stable. */
export function comment(source, seed) {
  const r = rng(seed), lines = source.split("\n")
  return lines.map((l) => /^\s+\S/.test(l) && r() < 0.4 ? pick(r, [`${l} // note`, `${l} /* a */`, `  // own line\n${l}`, `\n\n${l}`, `  /* two\n     lines */\n${l}`]) : l).join("\n")
}

// The lowering with whitespace removed, and the declaration index: an independent view of what the program means.
export const meaning = (language, source) => {
  const l = lower(language, source, { runtime: "runtime" })
  return { code: l.code.replace(/\s+/g, ""), declarations: l.declarations.map(({ kind, form, type, name, exported }) => [kind, form, type, name, exported]), errors: l.diagnostics.filter((d) => d.category === "error").length }
}

