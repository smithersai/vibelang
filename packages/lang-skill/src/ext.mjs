// vibelang-lang-skill/ext: the `skill` and `skills` commands (their COMMAND_TABLE rows) and the `skill` generator.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { formatDiagnostic } from "vibelang-lang"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { lintPage } from "./skill/authoring.mjs"
import { checkMarkdown, say, slash } from "./skill/fences.mjs"
import { getSkill, skillList } from "./skill/get.mjs"
import { generateSkill, skillStamp } from "./skill/render.mjs"

const row = (name) => TABLE.commands.find((c) => c.name === name)
const target = (loaded) => `generated/skills/${loaded.language.name}/SKILL.md`
const show = (ds) => ds.map((d) => formatDiagnostic(d)).join("\n") + "\n"
async function fresh(loaded, commands, bin, io) {
  const s = await generateSkill(loaded, { commands, bin: loaded.language.definition.cli?.bin ?? bin })
  for (const w of s.warnings) io.stderr(`warning: ${w}\n`)
  return s
}

const skill = { ...row("skill"), async run({ io, flags, positionals, load, commands, bin }) {
  const loaded = await load(), s = await fresh(loaded, commands, bin, io), out = target(loaded), path = join(loaded.root, out)
  if (s.diagnostics.length) return (io.stderr(show(s.diagnostics)), 1)
  if (flags.write) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, s.text)
    io.stdout(say("wrote", { path: out, tokens: s.tokens, budget: s.budget }) + "\n")
  }
  if (!flags.check && !flags.lint) return (flags.write || io.stdout(s.text), 0)
  // No files: the committed skill, which must be fresh (LK0402); before a build, the fresh one under its path.
  let files = positionals.map((f) => resolve(io.cwd, f)), scratch, failed = false
  if (!files.length && existsSync(path)) {
    files = [path]
    if (flags.check && readFileSync(path, "utf8") !== s.text) (failed = true), io.stdout(say("stale", { f: out }) + "\n")
  }
  if (!files.length) {
    files = [(scratch = join(loaded.root, ".vibelang", "skill", out))]
    mkdirSync(dirname(scratch), { recursive: true })
    writeFileSync(scratch, s.text)
  }
  const named = (d) => (scratch && d.file === slash(relative(loaded.root, scratch)) ? { ...d, file: out } : d)
  const bins = { commands, bin: loaded.language.definition.cli?.bin ?? bin }
  // The language's own skill (scratch, or stamped with its name) keeps its budget (LK0503).
  const own = (f) => f === scratch || skillStamp(readFileSync(f, "utf8"))?.language === loaded.language.name
  for (const f of flags.check ? files : []) {
    const [r] = await checkMarkdown(loaded, [f], { ...bins, requireBlocks: true, ...(own(f) && { budget: s.budget }) })
    const n = (...st) => r.blocks.filter((b) => st.includes(b.status)).length
    io.stdout(say("report", { file: named(r).file, ok: n("ok", "expected-error"), fail: n("fail"), skipped: n("skipped", "fragment"), tokens: r.tokens }) + "\n")
    if (r.failures.length) (failed = true), io.stdout(show(r.failures.map(named)))
  }
  if (flags.lint) files.forEach((file, i) => {
    const name = slash(relative(loaded.root, file)), ds = lintPage(loaded, name, readFileSync(file, "utf8"), { fresh: s.text, examples: s.examples, definitionLints: i === 0 }).map(named)
    io.stdout(`${named({ file: name }).file}: ${ds.length ? `${ds.length} lint finding(s)\n${show(ds)}` : "lints clean\n"}`)
    failed ||= ds.some((d) => d.category === "error")
  })
  return failed ? 1 : 0
} }

const skills = { ...row("skills"), async run({ io, flags, positionals: [verb, name, extra] }) {
  if (verb === "list" && !name) {
    const list = skillList(io.cwd)
    io.stdout(flags.json ? JSON.stringify(list.map(({ root, ...s }) => s), null, 2) + "\n" : list.map((s) => `${`${s.name.padEnd(24)} ${s.kind.padEnd(10)} ${s.version ?? ""}`.trimEnd()}${s.shadowedBy ? say("shadowed", { kind: s.shadowedBy }) : ""}\n`).join(""))
    return 0
  }
  if (verb !== "get" || !name || extra) return (io.stderr(say("skillsUsage") + "\n"), 2)
  const r = getSkill(io.cwd, name, { allowMismatch: flags["allow-mismatch"] === true })
  if (r.error) return (io.stderr(`${r.error}\n`), r.code)
  if (r.warning) io.stderr(`${r.warning}\n`)
  io.stdout(flags.json ? JSON.stringify(r.json, null, 2) + "\n" : r.text)
  return 0
} }

const generator = { id: "skill", summary: "generated/skills/<name>/SKILL.md: the language's skill, every block checkable, under its token budget.", async generate({ loaded, io, commands, bin }) {
  const s = await fresh(loaded, commands, bin, io)
  if (s.diagnostics.length) throw (io.stderr(show(s.diagnostics)), new Error(say("overBuild", { name: loaded.language.name, tokens: s.tokens, budget: s.budget })))
  return [{ path: target(loaded), content: s.text }]
} }

export const extension = { id: "skill", commands: [skill, skills], generators: [generator] }
