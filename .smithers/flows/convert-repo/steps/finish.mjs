// Record and Report. Record commits the language repository to a bookmark with jj and never pushes; the
// orchestrator opens the pull request from that bookmark. Report writes the pull request body (before and after)
// and keeps the explainer page the language's own build generated.
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadDefinition } from "./draft.mjs"
import { KIT, plural, quote, readJson, sh, tail, writeText } from "./run.mjs"

async function must(command, cwd) {
  const r = await sh(command, { cwd })
  if (r.code !== 0) throw new Error(`${command} exited ${r.code}: ${tail(r.stdout + r.stderr, 4)}`)
  return r.stdout.trim()
}

export const bookmarkOf = (name) => `convert/${name}`

export async function record(payload, options, p) {
  const jj = await sh("jj --version")
  if (jj.code !== 0) throw new Error("Record needs jj: it commits the language repository to a bookmark (and never pushes), and jj is not installed on this host")
  const { name } = readJson(p.gate).language
  const bookmark = bookmarkOf(name)
  if (!existsSync(join(p.language, ".jj"))) await must("jj git init", p.language)
  await must(`jj commit -m ${quote(`${name}: a language for ${payload.repository}\n\nConverted by a durable conversion flow: ontology from ReadRepo and DraftOntology, slice "${payload.slice}" ported and verified.`)}`, p.language)
  await must(`jj bookmark set ${quote(bookmark)} -r @-`, p.language)
  const commit = await must(`jj log -r ${quote(bookmark)} --no-graph -T commit_id`, p.language)
  return { summary: `committed to bookmark ${bookmark} (${commit.slice(0, 12)}); not pushed`, bookmark, commit }
}

const sliceTokens = (slice) => slice.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3).map((t) => t.replace(/s$/, ""))

export async function report(payload, options, p) {
  const inventory = readJson(p.inventory)
  const gate = readJson(p.gate)
  const port = readJson(p.port)
  const verified = readJson(p.verify)
  const recorded = readJson(p.outcome("record"))
  const { validateDefinition } = await import(pathToFileURL(KIT.core).href)
  const loaded = await loadDefinition(join(p.language, "language.ts"))
  const language = loaded.value && validateDefinition(loaded.value).language
  if (!language) throw new Error(`the language repository's language.ts does not validate: ${loaded.error ?? "validateDefinition reported errors"}`)
  const explainer = join(p.language, "generated/explainer.html")
  if (!existsSync(explainer)) throw new Error("generated/explainer.html is missing: the language's build did not write it")
  copyFileSync(explainer, p.explainer)

  const tokens = sliceTokens(payload.slice)
  const inSlice = inventory.exports.filter((e) => tokens.some((t) => e.file.toLowerCase().includes(t) || e.name.toLowerCase().includes(t)))
  const before = (inSlice.length ? inSlice : inventory.exports).slice(0, 40)
  const examplesDir = join(p.language, "examples")
  const examples = existsSync(examplesDir) ? readdirSync(examplesDir).filter((f) => f.endsWith(language.extension)).sort() : []
  const rejected = gate.attempts.filter((a) => !a.ok)
  const lines = [
    `# ${language.name}: a language for ${payload.repository}`,
    "",
    `${payload.goal}`,
    "",
    `A durable conversion flow read the repository, drafted its ontology, gated the draft, scaffolded the language, ported the slice "${payload.slice}" and verified it. This is the pull request body; the explainer page the language's build generated is \`explainer.html\` beside it.`,
    "",
    "## Before",
    "",
    `- ${inventory.files} files; ${Object.entries(inventory.counts).filter(([, n]) => n).map(([k, n]) => plural(n, k)).join(", ")} exported (.vibe read with ${inventory.parsers.vibe}; .ts with an ${inventory.parsers.ts}).`,
    `- Entry points: ${inventory.entryPoints.length ? inventory.entryPoints.map((e) => `\`${e.target}\` (${e.kind})`).join(", ") : "none declared"}.`,
    `- \`${payload.testCommand}\` exited ${inventory.baseline.exit} before any change, over ${plural(inventory.tests.length, "test file")}.`,
    "",
    `The slice "${payload.slice}" in the code:`,
    "",
    "| Kind | Name | Where |",
    "| --- | --- | --- |",
    ...before.map((e) => `| ${e.kind} | \`${e.name}\` | ${e.file}:${e.line} |`),
    "",
    "## After",
    "",
    `- Language \`${language.name}\`, files \`*${language.extension}\`, rule codes \`${language.codes}\`: ${plural(language.forms.length, "form")} (${language.forms.map((f) => f.keywords[0]).join(", ") || "none"}), ${plural(language.objects.length, "object type")}, ${plural(language.links.length, "link")}, ${plural(language.actions.length, "action")}, ${plural(language.rules.length, "rule")}.`,
    `- Ontology accepted on draft ${gate.accepted} of at most 3${rejected.length ? `; rejected drafts: ${rejected.map((a) => `${a.attempt} (${a.codes.join(", ")})`).join(", ")}` : ""}.`,
    `- Slice ported on attempt ${port.accepted}: \`${payload.testCommand}\` still exits 0 and ${port.attempts.at(-1).unchangedTests} of ${inventory.tests.length} test files are byte for byte unchanged.`,
    `- Verified with the language's own scripts: ${verified.scripts.map((s) => `\`${s.script}\` exit ${s.exit}`).join(", ")}.`,
    `- Recorded: ${recorded.summary}.`,
    "",
    ...examples.flatMap((file) => [`\`examples/${file}\`:`, "", "```" + language.name, readFileSync(join(examplesDir, file), "utf8").trimEnd(), "```", ""]),
    "Last lines of the test script:",
    "",
    "```",
    verified.scripts.at(-1).output,
    "```",
    "",
    "This flow commits to a bookmark and never pushes; the pull request is opened from that bookmark.",
    "",
  ]
  writeText(p.report, lines.join("\n"))
  return { summary: `report.md and explainer.html written (${plural(language.forms.length, "form")}, ${plural(examples.length, "example")})`, forms: language.forms.length, examples: examples.length }
}
