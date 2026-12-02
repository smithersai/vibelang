// Standalone tree-sitter grammar (design D12, feature 1): a rule per form, statement rules from the fields, host
// text as `passthrough` lines injected as `vibe`.
import FIXED from "./tree-sitter.json" with { type: "json" }
import { shape } from "./shape.mjs"

const IDENT = /^[A-Za-z_$][\w$]*$/
const js = (s) => JSON.stringify(s)
const rx = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
const choice = (xs) => xs.length === 1 ? xs[0] : `choice(${xs.join(", ")})`
const word = (w) => `alias(${js(w)}, $.key)`

export function treeSitterGrammar(language) {
  const L = language, S = shape(L), name = L.name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^(?=\d)/, "l_"), rules = [], ext = L.extension.replace(/^\./, "")
  const value = (kind, type) => {
    if (kind === "string") return "$.string"
    if (kind === "int" || kind === "number") return "$.number"
    if (kind === "boolean") return 'alias(choice("true", "false"), $.boolean)'
    if (kind === "enum") return `alias(choice(${L.enums[type].map(js).join(", ")}), $.enum_value)`
    if (kind === "word" || kind === "ref") return "$.name"
    if (type === "params") return "$.code_parens"
    return type === "type" ? "$.code_type" : "$.code_island"
  }
  const parts = (list) => list.map((p) => p.optional ? `optional(seq(${parts(p.optional)}))` : p.lit !== undefined ? `alias(${js(p.lit)}, ${IDENT.test(p.lit) ? "$.key" : "$.operator"})`
    : Array.isArray(p.type) ? `alias(choice(${p.type.map(js).join(", ")}), $.operator)` : value(S.kind(p.type), S.code(p.type))).join(", ")
  const forms = []
  for (const form of L.forms) {
    const info = S.forms[form.id], id = info.rule
    // An island runs on across line breaks, so a key at a line start outranks island text: `link b: ...` on the next
    // line is the next statement, as the kit's parser reads it.
    const tight = info.body.some((f) => f.definition.pattern?.some((p) => String(p.type).startsWith("code:")))
    const stmts = info.body.map((f) => {
      const v = f.kind === "pattern" ? parts(f.definition.pattern) : f.list ? `${value(f.kind, f.type)}, repeat(seq(",", ${value(f.kind, f.type)}))` : value(f.kind, f.type)
      const keys = f.keys.map((k) => k.includes(" ") ? `alias(token(seq(${k.split(" ").map(js).join(", /[ \\t]+/, ")})), $.key)` : tight ? `alias(token(prec(1, seq(${js(k)}, /[ \\t]+/))), $.key)` : word(k))
      const alts = [...(keys.length ? [`seq(${choice(keys)}, ${v})`] : []), ...(!f.keys.length || f === info.positional ? [`seq(${v})`] : [])]
      rules.push(`${id}_${info.rules.get(f)}: $ => ${choice(alts)}`)
      return `$.${id}_${info.rules.get(f)}`
    })
    const body = info.opaque !== undefined ? (info.foreign.includes(info.opaque) ? "$.foreign" : "$.code_block") : `$.${id}_body`
    if (info.opaque === undefined) rules.push(`${id}_body: $ => seq("{", repeat(${choice([...stmts, '";"'])}), "}")`)
    const header = []
    if (info.from) header.push(`seq(alias("from", $.key), field("from", ${info.from.definition.loader ? "choice($.name, $.string)" : "$.name"}))`)
    if (info.inline) header.push(`field("inline", $.string)`)
    const head = [header.length ? `optional(${choice(header)})` : ""]
    for (const p of info.parts) {
      const f = form.fields.find((x) => x.name === p.field)
      head.push(`optional(seq(${p.lead ? `${word(p.lead)}, ` : ""}${f.kind === "code" ? value("code", f.type) : value(f.kind, f.type)}))`)
    }
    const kw = `token(prec(2, seq(optional(seq("export", /[ \\t]+/)), ${choice(form.keywords.map(js))}, /[ \\t]+/)))`
    rules.push(`${id}: $ => seq(alias(${kw}, $.keyword), field("name", $.name), ${head.filter(Boolean).map((h) => `${h}, `).join("")}${info.bodyOptional ? `optional(field("body", ${body}))` : `field("body", ${body})`})`)
    forms.push(`$.${id}`)
  }
  // A header value spelled like a form keyword (eth's `abi`) lexes as that keyword: stated, not hidden (reconcile-1).
  const words = new Set(L.forms.flatMap((f) => f.keywords)), clash = [...new Set(L.forms.flatMap((f) => (f.definition.header?.parts ?? []).flatMap((p) => L.enums[f.fields.find((x) => x.name === p.field)?.type] ?? []).filter((w) => words.has(w))))]
  const say = (k, v) => FIXED[k].replace(/%(\w+)/g, (_, x) => v[x])
  const grammar = `${say("head", { name: L.name, ext: L.extension })}${clash.length ? say("clash", { words: clash.map((w) => `\`${w}\``).join(", ") }) : ""}
module.exports = grammar({
  name: ${js(name)},
  extras: $ => [/[ \\t\\r\\n\\uFEFF]/, $.comment],
  rules: {
    source_file: $ => repeat(choice(${[...forms, "$.passthrough"].join(", ")})),
    ${[...rules, ...FIXED.rules].join(",\n    ")},
  },
})
`
  const has = (node) => grammar.includes(`$.${node})`) || grammar.includes(`$.${node},`)
  // A highlight is kept when its node is in the grammar (always for `-`).
  const highlights = [say("highlightsHead", { name: L.name }), ...Object.entries(FIXED.highlights).filter(([n]) => n[0] === "-" || has(n)).map(([, h]) => h)].join("\n") + "\n"
  const config = JSON.parse(say("config", { name, camel: name.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(""), lang: L.name, ext, re: JSON.stringify(`^(${rx(L.name)}|${rx(ext)})$`).slice(1, -1) }))
  return { "grammar.js": grammar, "tree-sitter.json": JSON.stringify(config, null, 2) + "\n", "queries/highlights.scm": highlights, "queries/injections.scm": FIXED.injections }
}
