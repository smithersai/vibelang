// Helpers of the eth-slice formatter checks, shared by recon1-format-eth.test.mjs and the reconcile-1 proof script.
import { parse } from "vibelang-lang"

/** Everything the formatter must not touch, in order: code islands (record parts included), foreign and block bodies,
 * each statement inside a block (host statements and `require` lines), and the host text between declarations. */
export function untouchableText(L, source) {
  const program = parse(L, source), out = []
  for (const d of program.declarations) {
    for (const [name, s] of Object.entries(d.fields)) {
      if (s.state === "code") out.push(`${d.name}.${name} ${s.island.code}: ${JSON.stringify(s.island.text)}`)
      if (s.state === "records") for (const r of s.records) for (const [part, tk] of Object.entries(r)) if (tk?.kind === "code") out.push(`${d.name}.${name}.${part}: ${JSON.stringify(tk.text)}`)
    }
    for (const s of d.statements) if (s.field === undefined) out.push(`${d.name} ${s.rule ?? "host"}: ${JSON.stringify(source.slice(s.start, s.end))}`)
  }
  for (const h of program.host) out.push(`host: ${JSON.stringify(source.slice(h.start, h.end).trim())}`)
  return out
}

/** Layout noise outside islands. `spacing` widens the gaps inside keyed token statements (`key   address`), which the
 * formatter reprints; `layout` changes header spacing and statement indentation, which a code-bearing form keeps as
 * written (cli-dev's design: only keyed statements of record-like fields are reprinted, in place). */
export function layoutNoise(L, source, seed, kind) {
  const program = parse(L, source), edits = []
  let n = seed
  const pick = (xs) => xs[(n = (n * 1103515245 + 12345) >>> 0) % xs.length]
  for (const d of program.declarations) {
    if (kind === "layout") edits.push([d.nameSpan.start, d.nameSpan.start, pick([" ", "  ", "\t"])], [d.nameSpan.end, d.nameSpan.end, pick(["", " ", "  "])])
    for (const s of d.statements) {
      if (s.field === undefined || !s.key?.length) continue
      if (kind === "layout") edits.push([source.lastIndexOf("\n", s.start) + 1, s.start, pick(["", "    ", "\t", "      "])])
      else if (s.values.length && s.values.every((v) => v.kind !== "code")) edits.push([s.key.at(-1).end, s.values[0].start, pick([" ", "   ", "\t", " \t "])])
    }
  }
  let out = source
  for (const [a, b, t] of edits.sort((x, y) => y[0] - x[0] || y[1] - x[1])) out = out.slice(0, a) + t + out.slice(b)
  return out
}
