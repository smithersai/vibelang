// The generated SKILL.md (feature 4). Over budget is LK0503 with per-section counts; nothing is trimmed (D16).
import { createHash } from "node:crypto"
import { compilerInfo, generatedNotice } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import PKG from "../../package.json" with { type: "json" }
import { runFlags, say, STAMP, subcommandsOf, T } from "./fences.mjs"
import { harvestExamples, literalExamples, unusedPins } from "./harvest.mjs"

const code = (t) => `\`${t}\``
const lit = (v) => (Array.isArray(v) ? `[${v.map(lit).join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : String(v))
const part = (p) => "lit" in p ? p.lit : "optional" in p ? `[${p.optional.map(part).join(" ")}]` : Array.isArray(p.type) ? p.type.join("|") : `<${p.name}: ${p.type}>`
const fieldType = (f) => f.kind === "pattern" ? f.definition.pattern.map(part).join(" ") : f.kind === "code" ? `code:${f.type}` : f.type ?? f.kind
function defaultText(d) {
  if (d === undefined || (Array.isArray(d) && !d.length)) return ""
  if (typeof d !== "object" || Array.isArray(d)) return `default ${lit(d)}`
  if (d.const) return `default ${d.const}`
  if (d.keyword) return `default ${Object.entries(d.keyword).map(([k, v]) => `${lit(v)} for ${k}`).join(", ")}`
  const [[f, v]] = Object.entries(d.when)
  return `default ${lit(d.then)} when ${f} is ${lit(v)}, else ${lit(d.else)}`
}

/** One line: the keywords, a name, the header and the body (section 6). */
export function synopsis(form) {
  const h = form.definition.header ?? {}, by = Object.fromEntries(form.fields.map((f) => [f.name, f]))
  const from = h.from && `from ${by[h.from]?.type ?? "Name"}`, inline = h.inline && `"${h.inline === h.from ? by[h.inline].type.toLowerCase() : h.inline}"`
  const parts = (h.parts ?? []).map((p) => {
    const f = by[p.field], text = `${p.lead ? `${p.lead} ` : ""}${f?.kind === "code" && f.type === "params" ? "(params)" : `<${p.field}>`}`
    return f?.required ? text : `[${text}]`
  })
  return [`${form.keywords.join("|")} Name`, from && inline ? `[${from} | ${inline}]` : from || inline, ...parts, form.definition.body === "optional" ? "[{ ... }]" : "{ ... }"].filter(Boolean).join(" ")
}

/** A command in one line: name, subcommands or positionals, flags. */
export function brief(spec, language) {
  const subs = subcommandsOf(spec, language), words = spec.usage.split(" | ")[0].split(/\s+/).slice(1), stop = words.findIndex((w) => w.includes("--") || w.startsWith("[language"))
  return [spec.name, ...(subs ? [subs.join("|")] : words.slice(0, stop < 0 ? undefined : stop)), ...[...spec.flags.map((f) => f.name), ...runFlags(spec, language)].map((f) => `--${f}`)].join(" ")
}

function formBlock(form, ex, shown, ext, first, lowering) {
  const h = form.definition.header ?? {}, header = [h.from, h.inline, ...(h.parts ?? []).map((p) => p.field)]
  const out = [`### ${form.id}`, "", say("declares", { synopsis: code(synopsis(form)), type: code(form.type) }) + (form.definition.doc ? ` ${form.definition.doc}` : "")]
  for (const f of form.fields) {
    const key = f.keys.length ? code(f.keys[0]) + (f.keys.length > 1 ? ` (or ${f.keys.slice(1).map(code).join(", ")})` : "") : `(${header.includes(f.name) ? "header" : "statement"}) ${f.name}`
    out.push(`- ${key}: ${[fieldType(f), f.list && "list", f.repeat && "repeatable", f.required ? "required" : defaultText(f.definition.default)].filter(Boolean).join(", ")}${f.definition.doc ? `. ${f.definition.doc}` : ""}`)
  }
  if (!ex) return [...out, "", say("noExample")].join("\n")
  // A declaration an earlier example showed is not printed twice.
  const fresh = shown.has(ex.name)
  if (fresh) shown.clear()
  const blocks = ex.blocks.filter((b) => !shown.has(b.name))
  for (const b of blocks) shown.add(b.name)
  out.push("", "```" + ext, ...(first || fresh ? [] : ["// continues"]), blocks.map((b) => b.source).join("\n\n"), "```")
  if (lowering) out.push("", say(form.emit === "record" ? "recordLowering" : "otherLowering"), "", "```vibe", "// lowered", ex.lowered, "```")
  return out.join("\n")
}

function literalLine({ rule, example: e }) {
  const shown = e ? say("literalShown", e) : say("literalNone")
  if (rule.keyword) return `- ${code([rule.keyword, ...rule.pattern.map(part)].join(" "))} statement${rule.forms ? ` in ${rule.forms.join(", ")} bodies` : ""}${shown}`
  return rule.kind === "unit" ? `- ${code(`<number> ${Object.keys(rule.units).join("|")}`)} becomes a ${rule.type}${shown}` : `- ${rule.id} literals (${code(rule.match)})${shown}`
}

const section = (title, ...parts) => [`## ${title}`, ...parts].join("\n\n")

export function renderSection(loaded, id, context) {
  const language = loaded.language, defn = language.definition
  if (id === "forms") {
    if (!language.forms.length) return ""
    // Record forms share one lowering shape: the record example with most defaults filled shows it.
    const ex = context.examples, shown = new Set(), first = language.forms.findIndex((f) => ex[f.id])
    const shape = language.forms.filter((f) => f.emit === "record" && ex[f.id]).reduce((a, f) => (!a || ex[f.id].filled > ex[a.id].filled ? f : a), undefined)
    return section("Forms", ...language.forms.map((f, i) => formBlock(f, ex[f.id], shown, language.extension.slice(1), i === first, f.emit !== "record" || f === shape)))
  }
  if (id === "literals") return defn.rewrite ? section("Literals", say("literalsIntro"), (context.literals ?? []).map(literalLine).join("\n")) : ""
  if (id === "enums") return Object.keys(language.enums).length ? section("Enums", Object.entries(language.enums).map(([n, ws]) => `- ${code(n)}: ${ws.join(", ")}`).join("\n")) : ""
  if (id === "ontology") {
    const types = new Set(language.forms.map((f) => f.type)), lines = []
    for (const o of language.objects.filter((o) => !types.has(o.type))) lines.push(`- Object ${code(o.type)} keyed by ${code(o.key)}: ${o.fields.map((f) => `${f.name} ${fieldType(f)}${f.required ? "" : "?"}`).join(", ")}`)
    for (const r of language.rules.filter((r) => r.kind === "invariant")) lines.push(`- ${code(r.code)} on ${r.on}${r.at ? `.${r.at}` : ""}: ${r.message}`)
    for (const a of language.actions) {
      lines.push(`- Action ${code(a.name)} on ${a.on}${a.tier ? ` (${a.tier}${a.capabilities?.length ? `; ${a.capabilities.map(code).join(", ")}` : ""})` : ""} is allowed only when:`)
      for (const r of a.rules) lines.push(`  - ${code(r.code)}${r.at ? ` at ${r.at}` : ""}: ${r.message}`)
    }
    return lines.length ? section("Rules", lines.join("\n")) : ""
  }
  if (id === "commands") {
    const own = context.commands.filter((c) => c.home === language.name), kit = context.commands.filter((c) => c.home !== language.name)
    return section("Commands", say("runAs", { bin: context.bin }) + (context.bin === "vibe-lang" ? "" : say("runAsKit")) + ".", kit.map((c) => code(brief(c, language))).join(", "),
      ...(own.length ? [say("domain", { bin: context.bin }), own.map((c) => `- ${code(brief(c, language))}: ${c.summary}`).join("\n")] : []))
  }
  if (id === "donts") {
    const list = language.forms.flatMap((f) => f.fields).find((f) => f.list && f.kind === "string" && f.keys.length)
    return section("Don'ts", [list ? say("dontList", { key: list.keys[0] }) : say("dontString"), say("dontTwice"), say("dontInvent"), ...(defn.skill?.donts ?? []).map((d) => `- ${d}`)].join("\n"))
  }
  throw new Error(`Unknown skill section ${id}`)
}

/** sha256 (12 hex) of a skill minus its stamp, which records it: a hand edit is LK0403. */
export const textDigest = (text) => createHash("sha256").update(text.replace(STAMP, "")).digest("hex").slice(0, 12)
const stampOf = (loaded, text) => `<!-- vibe-lang skill ${loaded.language.name}@${loaded.manifest?.version ?? "0.0.0"} hash:${loaded.language.hash.slice(0, 12)} vibelang:${compilerInfo().version} kit:${PKG.version} text:${textDigest(text)} -->`

export function skillStamp(text) {
  const m = STAMP.exec(text)
  return m ? { language: m[1], version: m[2], hash: m[3], vibelang: m[4], kit: m[5], ...(m[6] && { text: m[6] }) } : undefined
}

export async function generateSkill(loaded, context) {
  const language = loaded.language, defn = language.definition, ext = language.extension
  const examples = await harvestExamples(loaded), literals = defn.rewrite ? await literalExamples(loaded) : []
  const description = say("description", { ext, name: language.name }) + (defn.doc ? ` ${defn.doc}` : "")
  const parts = [{ id: "front", text: ["---", `name: ${language.name}`, `description: ${JSON.stringify(description)}`, "---", "", `<!-- ${generatedNotice(loaded).replace(/ \(\w+\)/, "")} -->`, "", `# ${language.name}`, "", say("summary", { ext })].join("\n") }]
  for (const id of T.tables.sections) {
    const text = renderSection(loaded, id, { ...context, examples, literals })
    if (text) parts.push({ id, text })
  }
  const body = parts.map((p) => p.text).join("\n\n") + "\n\n", stamp = stampOf(loaded, body + "\n")
  parts.push({ id: "stamp", text: stamp })
  const text = body + stamp + "\n", tokens = countTokens(text), budget = defn.skill?.budget ?? 3000
  const sections = parts.map((p) => ({ id: p.id, tokens: countTokens(p.text) }))
  const diagnostics = tokens > budget ? [{ file: `generated/skills/${language.name}/SKILL.md`, line: 1, column: 1, category: "error", code: "LK0503", origin: "kit", text: [say("overSkill", { tokens, budget }), ...sections.map((s) => `${s.id}: ${s.tokens}`)].join("\n") }] : []
  return { text, tokens, budget, sections, examples, warnings: [...unusedPins(defn, examples).map(([form, ref]) => say("warnPin", { form, ref })), ...language.forms.filter((f) => !examples[f.id]).map((f) => say("warnNoExample", { form: f.id }))], diagnostics }
}
