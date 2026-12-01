// Standalone tree-sitter grammar (design D12, feature 1): one rule per form, statement rules from the fields, and
// host text as opaque `passthrough` lines injected as `vibe`. It does not extend the VibeLang base grammar.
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
    // An island (`prop a: T = <code>`) runs on across line breaks here, so in a body with one a key outranks island
    // text at a line start: `link b: ...` on the next line is the next statement, as the kit's parser reads it.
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
  const grammar = `// Tree-sitter grammar of ${L.name} (${L.extension} files), derived from its definition by vibelang-lang-grammar.
// Host VibeLang is opaque \`passthrough\` text, injected as \`vibe\` (queries/injections.scm). Known limit: a form
// keyword at the start of a line inside a host function body is parsed as a form; the kit's parser tracks bracket
// depth and this grammar does not.${clash.length ? `\n// Known limit: a header value spelled like a form keyword (${clash.map((w) => `\`${w}\``).join(", ")}) is read as that keyword, so
// such a header shows an ERROR node here although the kit's parser and the Lark grammar accept it.` : ""}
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
  const highlights = [`; Highlights of ${L.name}, derived from its definition by vibelang-lang-grammar.`, "(keyword) @keyword", has("key") && "(key) @property", "(_ name: (name) @type)", "(name) @variable",
    has("string") && "(string) @string", has("number") && "(number) @number", has("boolean") && "(boolean) @boolean", has("enum_value") && "(enum_value) @constant", has("operator") && "(operator) @operator", "(comment) @comment"].filter(Boolean).join("\n") + "\n"
  const injections = `; Host text, islands and code blocks are VibeLang; foreign bodies are left alone.
((passthrough) @injection.content
  (#set! injection.language "vibe")
  (#set! injection.combined))
`
  const config = { grammars: [{ name, camelcase: name.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(""), scope: `source.${L.name}`, path: ".", "file-types": [ext], highlights: ["queries/highlights.scm"], injections: ["queries/injections.scm"], "injection-regex": `^(${rx(L.name)}|${rx(ext)})$` }], metadata: { version: "0.0.1", license: "Apache-2.0", description: `Tree-sitter grammar of ${L.name}, derived from its definition.` } }
  return { "grammar.js": grammar, "tree-sitter.json": JSON.stringify(config, null, 2) + "\n", "queries/highlights.scm": highlights, "queries/injections.scm": injections }
}
