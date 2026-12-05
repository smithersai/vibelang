// Docs freshness: retired forms in a page's inline code (docs-freshness.mjs
// runs this as `retired-forms`).
//
// Fenced VibeLang examples are compiled by check-snippets.ts and the SKILL.md
// Forms table by check-skill-forms.ts; this check covers the forms a page
// shows inline, in prose or a table cell. The registry retired-forms.mjs
// names each retired form's spelling and diagnostic, and check-retired-forms.ts
// proves with the compiler that each spelling reports its diagnostic.
import { compilerCodes, withoutGoComments } from "./docs-freshness-diagnostics.mjs"
import { notForms, retiredForms } from "./retired-forms.mjs"

export const migrationPath = "docs/user/src/setup/migrating-retired-forms.md"
const registryPath = "docs/tools/retired-forms.mjs"
const historical = new Set([
  migrationPath,
  "docs/user/src/setup/release-notes.md",
  "docs/user/src/vibelang-features/diagnostic-code-map.md"
])

/**
 * The retirement diagnostics: each code whose compiler message says retired,
 * legacy or no longer, and each code the retired-forms migration page names.
 */
export function retirementCodes(ctx) {
  const codes = new Set()
  const sources = ["typescript/tsc/internal", "typescript/tsc/cmd"].flatMap(directory => ctx.list(directory, ".go")).filter(path => !path.endsWith("_test.go"))
  for (const path of sources) {
    for (const match of withoutGoComments(ctx.read(path)).matchAll(/\b(EK\d{4,})\s*=\s*message\(\d+,\s*\w+,\s*"((?:[^"\\]|\\.)*)"/g)) {
      if (/\b(?:retired|legacy|no longer)\b/i.test(match[2])) codes.add(match[1])
    }
  }
  for (const code of ctx.read(migrationPath).match(/\bEK\d{4,}\b/g) ?? []) codes.add(code)
  return codes
}

/** Each paragraph or table row of a page, with fenced blocks removed. */
export function textUnits(text) {
  const prose = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
  return prose.split(/\n[ \t]*\n/).flatMap(block => {
    const lines = block.split("\n")
    return lines.every(line => line.startsWith("|")) ? lines : [block]
  })
}

/** The code spans of a paragraph or row, with `\|` unescaped. */
const spans = unit => [...unit.matchAll(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g)].map(match => match[2].replaceAll("\\|", "|"))

// A paragraph or row may show a retired form to say that it is retired: it
// calls the form retired or legacy, or names its diagnostic.
const describesRetirement = (unit, code) => new RegExp(`\\b(?:${code}|retired|legacy)\\b`, "i").test(unit)

export function checkRetiredForms(ctx, forms = retiredForms, reasons = notForms) {
  const problems = []
  const active = compilerCodes(ctx)
  const retirement = retirementCodes(ctx)
  const entries = new Set(forms.map(form => form.code))
  for (const code of [...retirement].filter(code => active.has(code)).sort()) {
    if (!entries.has(code) && !(reasons[code] ?? "").trim()) problems.push(`${code} is a retirement diagnostic, but ${registryPath} gives it neither a retired form nor a reason in notForms`)
  }
  for (const form of forms) if (!active.has(form.code)) problems.push(`${registryPath}: ${form.code} (\`${form.form}\`) is not a code the compiler declares`)
  for (const code of Object.keys(reasons)) if (!retirement.has(code) || !active.has(code)) problems.push(`${registryPath}: notForms lists ${code}, which is not an active retirement diagnostic; remove it`)
  const pages = [...ctx.list("docs/user/src", ".md").filter(path => !historical.has(path)), "README.md", "docs/user/llms-essentials.md", "packages/compiler/skills/vibelang/SKILL.md"]
  const patterns = forms.map(form => ({ ...form, pattern: new RegExp(form.spelling) }))
  for (const path of pages.filter(ctx.exists)) {
    for (const unit of textUnits(ctx.read(path))) {
      for (const span of spans(unit)) {
        for (const form of patterns) {
          if (form.pattern.test(span) && !describesRetirement(unit, form.code)) {
            problems.push(`${path}: \`${span}\` writes the retired form \`${form.form}\` (${form.code}) as if it were current; show the current form, or say in the same paragraph that it is retired (or name ${form.code})`)
          }
        }
      }
    }
  }
  return problems
}
