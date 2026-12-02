// DraftOntology and Gate: an agent drafts an ontology-only language.ts from the inventory, with the full
// codebase-to-language skill at the top of its prompt; the gate checks the draft deterministically
// (validateDefinition, then `vibe-lang check`) and, on failure, asks the agent again with the diagnostics JSON, at
// most MAX_ATTEMPTS drafts in all.
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ontologyOf } from "./ontology.mjs"
import { KIT, MAX_ATTEMPTS, plural, readJson, runAgent, sh, tail, writeJson, writeText } from "./run.mjs"

/** The text of the codebase-to-language authoring skill, read from the kit (packages/lang-skill). */
export const skillText = () => readFileSync(KIT.skill, "utf8")

/** node itself, also when the flow runs under bun. */
export const NODE = process.versions.bun ? "node" : process.execPath

function inventoryText(inventory) {
  const rows = inventory.exports.slice(0, 300).map((e) => `- ${e.kind} \`${e.name}\` (${e.file}:${e.line})`)
  const more = inventory.exports.length > rows.length ? [`- ... and ${inventory.exports.length - rows.length} more`] : []
  return [
    `Repository: ${inventory.repository} (${inventory.files} files)`,
    "",
    "Exported declarations:",
    ...(rows.length ? rows : ["- none found"]),
    ...more,
    "",
    "Entry points:",
    ...(inventory.entryPoints.length ? inventory.entryPoints.map((e) => `- ${e.kind}: ${e.target} (${e.manifest})`) : ["- none declared"]),
    "",
    "Test files (PortSlice must leave them unchanged):",
    ...(inventory.tests.length ? inventory.tests.map((t) => `- ${t.file}`) : ["- none"]),
    ...(inventory.unread.length ? ["", "Not read:", ...inventory.unread.map((u) => `- ${u.file}: ${u.reason}`)] : []),
  ].join("\n")
}

/**
 * The DraftOntology prompt. It starts with the full skill text, byte for byte; a repair prompt adds the gate's
 * diagnostics JSON and the rejected draft.
 */
export function draftPrompt({ skill, payload, inventory, rejected }) {
  return [
    skill.trimEnd(),
    "",
    "---",
    "",
    `# Task: draft the ontology of ${payload.repository}`,
    "",
    "You are the DraftOntology step of a durable conversion flow. Follow steps 1 and 2 of the skill above: inventory the ontology, then write an ontology-only `language.ts`.",
    "",
    `- Goal of the language: ${payload.goal}`,
    `- Slice to port in a later step: ${payload.slice}`,
    "- Write the definition to the file named by the CONVERT_OUTPUT environment variable. It default-exports `defineLanguage({...})` imported from \"vibelang-lang\".",
    "- `forms` is `{}`. Objects, links, enums, actions and rules only. Pick a lowercase `name`, an `extension` of your own (a dot and a word), a `codes` prefix of two capital letters, and `runtime: { module: <name> }`.",
    "- Every rule has a code with that prefix and the message the code already uses. Capability patterns use the VIP-58 action vocabulary.",
    "- Change no file of the repository; the working directory is a copy of it.",
    "",
    "## Inventory (from ReadRepo)",
    "",
    inventoryText(inventory),
    ...(rejected ? [
      "",
      `## The gate rejected draft ${rejected.attempt}`,
      "",
      "Write a corrected definition to the same file. The diagnostics, as JSON:",
      "",
      "```json",
      JSON.stringify(rejected.diagnostics, null, 2),
      "```",
      "",
      "The rejected draft:",
      "",
      "```ts",
      rejected.text.trimEnd(),
      "```",
    ] : []),
    "",
  ].join("\n")
}

/** A directory where a draft can be imported and checked: its own package.json and the kit's node_modules. */
export function draftDirectory(dir, name = "convert-draft") {
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, "node_modules"))) symlinkSync(KIT.modules, join(dir, "node_modules"), "dir")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module" }, null, 2) + "\n")
}

const gateDiagnostic = (code, text) => ({ file: "language.ts", line: 1, column: 1, category: "error", code, origin: "gate", text })

/** Imports a language.ts in a child node process and returns its default export as JSON, or the load error. */
export async function loadDefinition(file) {
  const script = "const m = await import(process.env.CONVERT_DEFINITION); process.stdout.write(JSON.stringify(m.default ?? m.definition ?? null))"
  const r = await sh(`${JSON.stringify(NODE)} --no-warnings --input-type=module -e ${JSON.stringify(script)}`, { cwd: join(file, ".."), env: { CONVERT_DEFINITION: pathToFileURL(file).href } })
  if (r.code !== 0) return { error: tail(r.stderr || r.stdout, 4) }
  return { value: JSON.parse(r.stdout) }
}

/**
 * The gate's checks of one draft, in order, stopping at the first that reports errors: the module loads,
 * validateDefinition (LK03xx), the draft is ontology-only (CR0001), and `vibe-lang check --json` in the draft's
 * directory (ontology structure and capability patterns).
 */
export async function validateDraft(file, options = {}) {
  const loaded = await loadDefinition(file)
  if (loaded.error !== undefined) return { stage: "load", diagnostics: [gateDiagnostic("LK0301", `language.ts did not load as a module whose default export is the definition: ${loaded.error}`)] }
  const { validateDefinition } = await import(pathToFileURL(KIT.core).href)
  const validated = validateDefinition(loaded.value, { file: "language.ts" })
  if (!validated.language) return { stage: "validateDefinition", diagnostics: validated.diagnostics }
  if (options.ontologyOnly !== false && Object.keys(loaded.value.forms ?? {}).length > 0)
    return { stage: "ontology-only", diagnostics: [gateDiagnostic("CR0001", `DraftOntology writes an ontology-only language.ts; it declares forms ${Object.keys(loaded.value.forms).join(", ")}. Forms are added when the slice is ported.`)] }
  const checked = await sh(`${JSON.stringify(NODE)} ${JSON.stringify(KIT.bin)} check --json`, { cwd: join(file, "..") })
  if (checked.code === 0) return { stage: "check", diagnostics: JSON.parse(checked.stdout).diagnostics, language: validated.language }
  try {
    return { stage: "check", diagnostics: JSON.parse(checked.stdout).diagnostics }
  } catch {
    // Exit 2: the language did not load; the kit printed its diagnostics in the default format.
    const printed = [...(checked.stdout + checked.stderr).matchAll(/^(.+?):(\d+):(\d+) - (error|warning) (\w+): (.*)$/gm)]
      .map((m) => ({ file: m[1], line: Number(m[2]), column: Number(m[3]), category: m[4], code: m[5], origin: "kit", text: m[6] }))
    return { stage: "check", diagnostics: printed.length ? printed : [gateDiagnostic("LK0401", `vibe-lang check exited ${checked.code}: ${tail(checked.stdout + checked.stderr, 6)}`)] }
  }
}

const errorsOf = (diagnostics) => diagnostics.filter((d) => d.category === "error")

export async function draftOntology(payload, options, p) {
  const inventory = readJson(p.inventory)
  const skill = skillText()
  const prompt = p.prompt("draft-ontology", 1)
  writeText(prompt, draftPrompt({ skill, payload, inventory }))
  draftDirectory(p.draft)
  if (options.agent) {
    await runAgent(options.agent, { prompt, cwd: p.repo, env: { CONVERT_OUTPUT: p.draftFile, CONVERT_RUN: p.run, CONVERT_STEP: "draft-ontology", CONVERT_ATTEMPT: "1" }, log: p.log("draft-ontology.1") })
  } else if (!existsSync(p.draftFile)) {
    throw new Error(`DraftOntology needs an agent: set CONVERT_AGENT to a command that reads its prompt on stdin, or answer ${prompt} by writing ${p.draftFile} and run again`)
  }
  if (!existsSync(p.draftFile)) throw new Error("the agent wrote no language.ts (CONVERT_OUTPUT)")
  return { summary: `draft 1 written (${readFileSync(p.draftFile, "utf8").length} bytes); its prompt starts with the codebase-to-language skill (${skill.length} bytes)`, prompt: "prompts/draft-ontology.1.md" }
}

export async function gate(payload, options, p) {
  const inventory = readJson(p.inventory)
  const attempts = []
  for (let attempt = 1; ; attempt++) {
    const text = readFileSync(p.draftFile, "utf8")
    const result = await validateDraft(p.draftFile)
    const errors = errorsOf(result.diagnostics)
    attempts.push({ attempt, ok: errors.length === 0, stage: result.stage, codes: [...new Set(errors.map((d) => d.code))], diagnostics: result.diagnostics })
    if (!errors.length) {
      copyFileSync(p.draftFile, p.accepted)
      const language = result.language
      writeJson(p.gate, { accepted: attempt, language: { name: language.name, extension: language.extension, objects: language.objects.length, actions: language.actions.length, rules: language.rules.length }, ontology: ontologyOf(language), attempts })
      return { summary: `draft ${attempt} accepted: ${language.name} (${language.extension}), ${plural(language.objects.length, "object")}, ${plural(language.actions.length, "action")}, ${plural(language.rules.length, "rule")}`, attempts: attempt, name: language.name, extension: language.extension }
    }
    if (attempt >= MAX_ATTEMPTS) {
      writeJson(p.gate, { accepted: null, attempts })
      throw new Error(`the gate rejected ${attempt} drafts; last: ${errors.map((d) => `${d.code} ${d.text.split("\n")[0]}`).join("; ")}`)
    }
    if (!options.agent) {
      writeJson(p.gate, { accepted: null, attempts })
      throw new Error(`the gate rejected the draft (${attempts.at(-1).codes.join(", ")}); a repair needs an agent (CONVERT_AGENT)`)
    }
    const prompt = p.prompt("draft-ontology", attempt + 1)
    writeText(prompt, draftPrompt({ skill: skillText(), payload, inventory, rejected: { attempt, diagnostics: result.diagnostics, text } }))
    await runAgent(options.agent, { prompt, cwd: p.repo, env: { CONVERT_OUTPUT: p.draftFile, CONVERT_RUN: p.run, CONVERT_STEP: "draft-ontology", CONVERT_ATTEMPT: String(attempt + 1) }, log: p.log(`draft-ontology.${attempt + 1}`) })
  }
}
