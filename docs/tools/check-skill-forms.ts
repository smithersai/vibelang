// Compiles every inline form in the VibeLang column of SKILL.md's "Forms"
// table, each in the minimal valid context docs/tools/skill-forms.ts records,
// and fails on any diagnostic, on a form with no context, and on a context
// whose form the table no longer shows. A diagnostic code in a cell must be
// one the compiler declares. The fenced blocks are
// check-snippets.ts's job; these are the forms an agent copies from a cell.
//
//   bun docs/tools/check-skill-forms.ts [--skill path/to/SKILL.md] [--compiler path]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { defaultCompiler, linkModules, parseDiagnostics } from "./check-snippets"
import { type FormContext, formContexts } from "./skill-forms"
import { context } from "./docs-freshness.mjs"
import { compilerCodes } from "./docs-freshness-diagnostics.mjs"

const repo = resolve(import.meta.dir, "../..")
export const skillPath = join(repo, "packages/compiler/skills/vibelang/SKILL.md")

/** The code spans of the Forms table's VibeLang column, with `\|` unescaped. */
export function inlineForms(skill: string): string[] {
  const table = skill.split("\n## Forms\n")[1]?.split("\n## ")[0]
  if (table === undefined) throw new Error("SKILL.md has no \"## Forms\" section")
  const rows = table.split("\n").filter(line => line.startsWith("|")).slice(2)
  return rows.flatMap(row => {
    const cell = row.slice(1, -1).split(/(?<!\\)\|/)[1] ?? ""
    return codeSpans(cell).map(span => span.replaceAll("\\|", "|"))
  })
}

/**
 * The code spans of a Markdown line, as CommonMark reads them: a run of N
 * backticks opens a span that the next run of exactly N closes, so
 * ``try Db.sql`…` `` is one span, and one space is stripped from each end
 * when both ends have one and the span is not all spaces.
 */
export function codeSpans(line: string): string[] {
  const spans: string[] = []
  for (const match of line.matchAll(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    const text = match[2]
    spans.push(text.length > 2 && text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "" ? text.slice(1, -1) : text)
  }
  return spans
}

/** The program a context compiles: the form, its `…` filled, where %FORM% stands. */
export function program(context: FormContext): string {
  let index = 0
  const fills = context.fill ?? []
  const form = context.form.replace(/…/g, () => {
    const fill = fills.length === 1 ? fills[0] : fills[index]
    index++
    if (fill === undefined) throw new Error(`skill-forms.ts: \`${context.form}\` has more … than fill values`)
    return fill
  })
  if (fills.length > 1 && index !== fills.length) throw new Error(`skill-forms.ts: \`${context.form}\` has ${index} … but ${fills.length} fill values`)
  if (!context.program.includes("%FORM%")) throw new Error(`skill-forms.ts: the context of \`${context.form}\` has no %FORM%`)
  return context.program.replace("%FORM%", () => form)
}

/** A cell's diagnostic code, such as `EK7704`: a citation the registry must declare, not a form to compile. */
const diagnosticCode = /^EK\d{4,}$/

/** Problems with the forms' coverage, before anything compiles. */
export function coverage(forms: string[], contexts: FormContext[]): string[] {
  const known = new Set(contexts.map(context => context.form))
  const shown = new Set(forms)
  return [
    ...forms.filter(form => !known.has(form)).map(form => `SKILL.md: the Forms table shows \`${form}\`, which docs/tools/skill-forms.ts gives no context to compile in`),
    ...contexts.filter(context => !shown.has(context.form)).map(context => `docs/tools/skill-forms.ts: \`${context.form}\` is no longer in SKILL.md's Forms table; remove or update its context`)
  ]
}

/** Compiles each form in its context and returns every problem. */
export async function checkSkillForms(skill: string, compiler = defaultCompiler(), contexts = formContexts): Promise<string[]> {
  const cited = inlineForms(skill)
  const forms = cited.filter(form => !diagnosticCode.test(form))
  const declared = compilerCodes(context())
  const problems = [
    ...cited.filter(form => diagnosticCode.test(form) && !declared.has(form)).map(code => `SKILL.md: the Forms table cites \`${code}\`, which the compiler's code registry does not declare`),
    ...coverage(forms, contexts)
  ]
  const used = contexts.filter(context => forms.includes(context.form))
  const dir = mkdtempSync(join(tmpdir(), "skill-forms-"))
  try {
    linkModules(dir)
    writeFileSync(join(dir, "package.json"), '{"type":"module","name":"skill-forms"}')
    const files = used.map((context, index) => {
      const file = `form-${String(index + 1).padStart(2, "0")}.vibe`
      writeFileSync(join(dir, file), program(context))
      for (const [name, text] of Object.entries(context.files ?? {})) {
        if (name.includes("/") || name.startsWith(".") || name.startsWith("form-")) throw new Error(`skill-forms.ts: \`${context.form}\` names the file ${name}; use a plain name beside the forms`)
        writeFileSync(join(dir, name), text)
      }
      return file
    })
    // The table elides parameter types (`effect function load(id)`), so only
    // implicit any is allowed; everything else is strict.
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {
      strict: true, noImplicitAny: false, target: "ESNext", module: "NodeNext", moduleResolution: "NodeNext",
      skipLibCheck: true, noEmit: true, types: ["node"]
    }, files }))
    const child = Bun.spawn([compiler, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"], { cwd: dir, stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    const parsed = parseDiagnostics(stdout + "\n" + stderr)
    const failed = new Set<number>()
    for (const { file, diagnostic } of parsed) {
      const at = files.findIndex(name => file?.endsWith(name))
      if (at >= 0 && used[at].expect === diagnostic.code) { failed.add(at); continue }
      const form = at >= 0 ? `\`${used[at].form}\`` : file ?? "the project"
      problems.push(`SKILL.md: the form ${form} does not compile: ${diagnostic.code} ${diagnostic.message}`)
    }
    used.forEach((context, at) => {
      if (context.expect && !failed.has(at)) problems.push(`SKILL.md: the form \`${context.form}\` should fail with ${context.expect}, but it compiles`)
    })
    if (code !== 0 && parsed.length === 0) problems.push(`the compiler exited ${code} without diagnostics:\n${stdout}${stderr}`)
    return problems
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const option = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
  const problems = await checkSkillForms(readFileSync(option("--skill") ?? skillPath, "utf8"), option("--compiler") ?? defaultCompiler())
  for (const problem of problems) console.error(problem)
  console.log(`skill forms: ${inlineForms(readFileSync(option("--skill") ?? skillPath, "utf8")).length} forms, ${problems.length} problem(s)`)
  process.exitCode = problems.length ? 1 : 0
}
