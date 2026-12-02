// The tagged program generator of the scanner fuzz test (design 6.1), shared with the quality suite's scanner
// property (feature 12). Programs are built from atoms whose class is known by construction: each piece is
// { text, kind } with the kind `runs` must give it. `choose(n)` returns an integer in [0, n), so any source of
// choices drives it: fast-check, an Effect Arbitrary or a seeded generator. `header` (such as `voice Fake9 {`) is
// added to the string, comment and template alphabets, after a newline where the text may span lines.
import G from "./scan-gen.json" with { type: "json" }

export function scanGenerator(choose, options = {}) {
  const header = options.header, pick = (xs) => xs[choose(xs.length)]
  let names = 0
  const P = (text, kind) => ({ text, kind })
  const chars = (set, min, max, multi) => {
    const xs = header === undefined ? G[set] : [...G[set], multi ? `\n${header}` : header]
    return Array.from({ length: min + choose(max - min + 1) }, () => pick(xs)).join("")
  }
  const comment = (kind, multi) => [P(G.delimiters[kind][0] + chars(kind, 0, 5, multi) + G.delimiters[kind][1], "comment")]
  const atoms = {
    string: () => ((q) => [P(q + chars("string", 0, 6) + q, "string")])(pick(G.quotes)),
    regex: () => [P(`/${chars("regex", 1, 4)}/${pick(G.flags)}`, "regex")],
    line: () => comment("line", false),
    block: () => comment("block", true),
    template: (depth = 0) => {
      const text = chars("template", 0, 3, true), out = [P(`\`${text}`, "template")]
      for (let i = choose(3); i > 0; i--) out.push(P("${", "template"), ...hole(depth), P(`}${text}`, "template"))
      return [...out, P("`", "template")]
    },
  }
  const hole = (depth) => [
    () => [P(pick(G.hole), "code")],
    () => [P(" ", "code"), ...atoms.string(), P(" ", "code")],
    () => [P("{ k: ", "code"), ...atoms.string(), P(" }", "code")],
    () => atoms.template(depth + 1),
  ][choose(depth < 2 ? 4 : 3)]()
  const statement = () => pick(G.statements).flatMap((part) => (part[0] === "@" ? atoms[part.slice(1)]() : [P(part.replaceAll("{v}", () => `v${++names}`), "code")]))
  const program = (count = 1 + choose(8)) => {
    const pieces = Array.from({ length: count }, statement).flat()
    return { text: pieces.map((p) => p.text).join(""), pieces }
  }
  return { atom: (kind) => atoms[kind](), statement, program }
}
