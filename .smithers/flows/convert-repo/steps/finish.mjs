// Record and Report. Record commits the language repository to a bookmark with jj and never pushes; the
// orchestrator opens the pull request from that bookmark. Report writes the pull request body (before and after)
// and keeps the explainer page the language's own build generated.
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { extname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadDefinition } from "./draft.mjs"
import { listFiles } from "./read-repo.mjs"
import { inSlice, KIT, plural, quote, readJson, sh, tail, writeText } from "./run.mjs"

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

/** A unified diff of two files (either may be /dev/null), paths relative to `cwd`; "" when they are the same. */
async function fileDiff(left, right, cwd) {
  const r = await sh(`git diff --no-index --no-color -- ${quote(left)} ${quote(right)}`, { cwd })
  if (r.code > 1) throw new Error(`git diff --no-index exited ${r.code}: ${tail(r.stderr, 3)}`)
  return r.stdout
}

/**
 * A predicate for the paths a .gitignore ignores: `#` comments, `*`, `**`, `?`, a leading or inner `/` anchoring the
 * pattern to the root, a trailing `/` for directories. Negations (`!`) are not supported and are skipped.
 */
export function gitignored(text) {
  const rules = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!")).map((line) => {
    const dir = line.endsWith("/")
    const pattern = line.replace(/\/$/, "")
    const anchored = pattern.includes("/")
    const body = pattern.replace(/^\//, "").split(/(\*\*\/|\*\*|\*|\?)/).map((part) =>
      part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("")
    return new RegExp(`${anchored ? "^" : "(?:^|/)"}${body}${dir ? "/" : "(?:/|$)"}`)
  })
  return (file) => rules.some((re) => re.test(file))
}

/** Files of a repository as git would track them: listFiles without what its .gitignore ignores. */
function tracked(root) {
  const ignore = existsSync(join(root, ".gitignore")) ? gitignored(readFileSync(join(root, ".gitignore"), "utf8")) : () => false
  return listFiles(root).filter((f) => !ignore(f))
}

/**
 * The port as a unified diff: the language repository against the scaffold, then every source file of the
 * repository's copy the port changed, added or removed, against the copy ReadRepo kept in before/.
 */
export async function portDiff(p, sources) {
  const parts = []
  if (existsSync(p.scaffold)) {
    const before = new Set(tracked(p.scaffold)), after = new Set(tracked(p.language))
    for (const f of [...new Set([...before, ...after])].sort()) {
      parts.push(await fileDiff(before.has(f) ? `scaffold/${f}` : "/dev/null", after.has(f) ? `language/${f}` : "/dev/null", p.run))
    }
  }
  const kinds = [...(sources?.changed ?? []).map((f) => [f, "changed"]), ...(sources?.added ?? []).map((f) => [f, "added"]), ...(sources?.removed ?? []).map((f) => [f, "removed"])]
  for (const [f, kind] of kinds.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // A changed or removed file existed before the port, so it is diffed against its copy, never shown as new.
    if (kind !== "added" && !existsSync(join(p.before, f))) throw new Error(`${f} ${kind === "changed" ? "changed in" : "was removed by"} the port, and before/ has no copy of it`)
    parts.push(await fileDiff(kind === "added" ? "/dev/null" : `before/${f}`, kind === "removed" ? "/dev/null" : `repo/${f}`, p.run))
  }
  return parts.filter(Boolean).join("")
}

const DIFF_LINES = 400
const SOURCE_LINES = 80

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

  const sliced = inSlice(payload.slice, inventory.exports)
  const before = (sliced.length ? sliced : inventory.exports).slice(0, 40)
  const sliceFiles = (inventory.slice?.files ?? []).filter((f) => existsSync(join(p.before, f)))
  const accepted = port.attempts.at(-1)
  const sources = accepted.sources
  const touched = sources ? [...sources.changed, ...sources.added, ...sources.removed] : []
  const diff = await portDiff(p, sources)
  writeText(p.diff, diff)
  const diffLines = diff.trimEnd().split("\n")
  // A fence longer than any run of backquotes inside, so a diff of a Markdown file cannot close it.
  const fence = (lang, text) => {
    const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
    return [ticks + lang, text.trimEnd(), ticks]
  }
  const excerpt = (file) => {
    const lines = readFileSync(join(p.before, file), "utf8").trimEnd().split("\n")
    return [`\`${file}\`${lines.length > SOURCE_LINES ? ` (first ${SOURCE_LINES} of ${lines.length} lines)` : ""}:`, "", ...fence(extname(file).slice(1), lines.slice(0, SOURCE_LINES).join("\n")), ""]
  }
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
    ...(sliceFiles.length ? ["The slice's source before the port:", "", ...sliceFiles.slice(0, 3).flatMap(excerpt)] : []),
    "## After",
    "",
    `- Language \`${language.name}\`, files \`*${language.extension}\`, rule codes \`${language.codes}\`: ${plural(language.forms.length, "form")} (${language.forms.map((f) => f.keywords[0]).join(", ") || "none"}), ${plural(language.objects.length, "object type")}, ${plural(language.links.length, "link")}, ${plural(language.actions.length, "action")}, ${plural(language.rules.length, "rule")}.`,
    `- Ontology accepted on draft ${gate.accepted} of at most 3${rejected.length ? `; rejected drafts: ${rejected.map((a) => `${a.attempt} (${a.codes.join(", ")})`).join(", ")}` : ""}.`,
    `- Slice ported on attempt ${port.accepted}: \`${payload.testCommand}\` still exits 0, ${accepted.unchangedTests} of ${inventory.tests.length} test files are byte for byte unchanged, and \`language.ts\` keeps every object type, field, link, enum value, action and rule code of the accepted ontology.`,
    sources === undefined
      ? "- The run predates source digests, so which source files of the repository the port changed is not known."
      : touched.length
        ? `- The port changed ${plural(touched.length, "source file")} of the repository (${touched.map((f) => `\`${f}\``).join(", ")}); the test command passed over them.`
        : "- The port changed no source file of the repository, so the test command's second run shows only that the copy is intact. Nothing compares the language's programs with the behavior of the original code.",
    `- Verified with the language's own scripts: ${verified.scripts.map((s) => `\`${s.script}\` exit ${s.exit}`).join(", ")}.`,
    `- Recorded: ${recorded.summary}.`,
    "",
    ...examples.flatMap((file) => [`\`examples/${file}\`:`, "", "```" + language.name, readFileSync(join(examplesDir, file), "utf8").trimEnd(), "```", ""]),
    `### The port as a diff`,
    "",
    `The language repository against the scaffold create-vibelang wrote${touched.length ? ", then the repository's changed source files against the slice before the port" : ""}${diffLines.length > DIFF_LINES ? ` (first ${DIFF_LINES} of ${diffLines.length} lines; all of it is \`port.diff\` beside this file)` : ""}:`,
    "",
    ...fence("diff", diffLines.slice(0, DIFF_LINES).join("\n")),
    "",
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
