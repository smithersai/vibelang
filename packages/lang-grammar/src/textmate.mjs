// TextMate grammar `source.<name>` (design D12, feature 1): the forms with TypeScript scope names; code bodies and
// everything else go to `source.vibe`.
import FIXED from "./textmate.json" with { type: "json" }
import { shape } from "./shape.mjs"

const rx = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
const words = (xs) => [...xs].sort((a, b) => b.length - a.length).map((x) => x.split(" ").map(rx).join("\\s+")).join("|")
const AFTER = "(?![\\w$])"

export function textmateGrammar(language) {
  const L = language, S = shape(L), forms = []
  const repository = structuredClone(FIXED.repository), P = FIXED.parts
  repository.value.patterns.push({ name: "keyword.operator.ts", match: words(L.operators) || "(?!)" })
  for (const form of L.forms) {
    const info = S.forms[form.id], keys = form.fields.flatMap((f) => f.keys), enums = [...new Set(form.fields.flatMap((f) => [f.type, ...(f.definition.pattern ?? []).map((p) => p.type)]).filter((t) => typeof t === "string" && L.enums[t]).flatMap((t) => L.enums[t]))]
    const body = info.opaque !== undefined ? [{ include: "source.vibe" }] : [
      ...(keys.length ? [{ match: `^\\s*(${words(keys)})${AFTER}`, captures: P.prop }, { match: `;\\s*(${words(keys)})${AFTER}`, captures: P.prop }] : []),
      ...(enums.length ? [{ name: "variable.other.constant.ts", match: `\\b(${words(enums)})${AFTER}` }] : []),
      { include: "#value" },
      ...(info.islands.length ? [{ include: "source.vibe" }] : [P.word]),
    ]
    repository[`form-${info.rule}`] = {
      begin: `^\\s*(?:(export)\\s+)?(${words(form.keywords)})\\s+([A-Za-z_$][\\w$]*)${AFTER}`,
      ...P.form,
      patterns: [
        { include: "#comment" },
        { match: `\\b(${words(["from", ...info.parts.map((p) => p.lead).filter(Boolean)])})\\s+([A-Za-z_$][\\w$]*)`, captures: P.from },
        { include: "#string" },
        ...(info.parts.length ? [{ include: "#value" }, P.parens] : []),
        { ...P.block, patterns: body },
      ],
    }
    forms.push({ include: `#form-${info.rule}` })
  }
  return { name: L.name, scopeName: `source.${L.name}`, fileTypes: [L.extension.replace(/^\./, "")], patterns: [{ include: "#comment" }, ...forms, { include: "source.vibe" }], repository }
}
