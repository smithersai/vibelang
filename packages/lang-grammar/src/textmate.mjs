// TextMate grammar `source.<name>` (design D12, feature 1): the forms with TypeScript scope names, then
// `source.vibe` for everything else. Code-bearing bodies are handed to `source.vibe` as well.
import { shape } from "./shape.mjs"

const rx = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
const words = (xs) => [...xs].sort((a, b) => b.length - a.length).map((x) => x.split(" ").map(rx).join("\\s+")).join("|")
const AFTER = "(?![\\w$])"

export function textmateGrammar(language) {
  const L = language, S = shape(L), forms = []
  const repository = {
    comment: { patterns: [{ name: "comment.line.double-slash.ts", match: "//.*$" }, { name: "comment.block.ts", begin: "/\\*", end: "\\*/" }] },
    string: { patterns: [
      { name: "string.quoted.double.ts", begin: "\"", end: "\"|$", patterns: [{ name: "constant.character.escape.ts", match: "\\\\." }] },
      { name: "string.quoted.single.ts", begin: "'", end: "'|$", patterns: [{ name: "constant.character.escape.ts", match: "\\\\." }] },
      { name: "string.template.ts", begin: "`", end: "`", patterns: [{ name: "constant.character.escape.ts", match: "\\\\." }] },
    ] },
    value: { patterns: [
      { include: "#comment" }, { include: "#string" },
      { name: "constant.numeric.decimal.ts", match: `-?\\b[0-9][0-9_]*(\\.[0-9]+)?${AFTER}` },
      { name: "constant.language.boolean.ts", match: `\\b(true|false)${AFTER}` },
      { name: "keyword.operator.ts", match: words(L.operators) || "(?!)" },
    ] },
  }
  for (const form of L.forms) {
    const info = S.forms[form.id], keys = form.fields.flatMap((f) => f.keys), enums = [...new Set(form.fields.flatMap((f) => [f.type, ...(f.definition.pattern ?? []).map((p) => p.type)]).filter((t) => typeof t === "string" && L.enums[t]).flatMap((t) => L.enums[t]))]
    const body = info.opaque !== undefined ? [{ include: "source.vibe" }] : [
      ...(keys.length ? [{ match: `^\\s*(${words(keys)})${AFTER}`, captures: { 1: { name: "variable.other.property.ts" } } }, { match: `;\\s*(${words(keys)})${AFTER}`, captures: { 1: { name: "variable.other.property.ts" } } }] : []),
      ...(enums.length ? [{ name: "variable.other.constant.ts", match: `\\b(${words(enums)})${AFTER}` }] : []),
      { include: "#value" },
      ...(info.islands.length ? [{ include: "source.vibe" }] : [{ name: "variable.other.readwrite.ts", match: "[A-Za-z_$][\\w$]*" }]),
    ]
    repository[`form-${info.rule}`] = {
      begin: `^\\s*(?:(export)\\s+)?(${words(form.keywords)})\\s+([A-Za-z_$][\\w$]*)${AFTER}`,
      beginCaptures: { 1: { name: "storage.modifier.ts" }, 2: { name: "storage.type.ts" }, 3: { name: "entity.name.type.ts" } },
      end: "(?<=\\})|$",
      patterns: [
        { include: "#comment" },
        { match: `\\b(${words(["from", ...info.parts.map((p) => p.lead).filter(Boolean)])})\\s+([A-Za-z_$][\\w$]*)`, captures: { 1: { name: "keyword.control.from.ts" }, 2: { name: "entity.name.type.ts" } } },
        { include: "#string" },
        ...(info.parts.length ? [{ include: "#value" }, { begin: "\\(", end: "\\)", patterns: [{ include: "source.vibe" }] }] : []),
        { begin: "\\{", end: "\\}", beginCaptures: { 0: { name: "punctuation.definition.block.ts" } }, endCaptures: { 0: { name: "punctuation.definition.block.ts" } }, patterns: body },
      ],
    }
    forms.push({ include: `#form-${info.rule}` })
  }
  return { name: L.name, scopeName: `source.${L.name}`, fileTypes: [L.extension.replace(/^\./, "")], patterns: [{ include: "#comment" }, ...forms, { include: "source.vibe" }], repository }
}
