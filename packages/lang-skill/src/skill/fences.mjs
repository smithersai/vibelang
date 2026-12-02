// Fenced blocks of Markdown and their checks (10.7). Every reported position is a Markdown line.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { sortDiagnostics } from "vibelang-lang"
import { splitTrailingComment } from "vibelang-lang/scan"
import { checkVirtual, LanguageLoadError, loadLanguage } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { findBinary } from "vibelang/binary"
import { compileProjectSync } from "vibelang/project"
import T from "./text.json" with { type: "json" }

export const say = (key, v = {}) => T[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")
export const slash = (p) => p.split(sep).join("/")
/** How a page is named in reports: relative to the language root, or its own path when outside it. */
export const pageName = (root, file) => ((p) => (p.startsWith("../") ? slash(file) : p))(slash(relative(root, resolve(root, file))))
export const diag = (file, line, column, code, text, category = "error") => ({ file, line, column, category, code, text, origin: "kit" })
const DIRECTIVES = ["expect-error", "fragment", "continues", "lowered", "file"], SHELL = ["sh", "bash", "console", "shell", ""]

/** A line that is only a `// name` or `// name: value` comment (found by the kit's scanner): [, name, value]. */
function directive(line) {
  const [code, comment] = splitTrailingComment(line)
  return code.trim() ? null : /^\s*([a-z-]+)(?::\s*(.*?))?\s*$/.exec(comment.slice(2))
}

export function extractFences(markdown, file) {
  const lines = markdown.split("\n"), fences = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i])
    if (!m || (m[1][0] === "`" && m[2].includes("`"))) continue
    const close = new RegExp(`^ {0,3}${m[1][0]}{${m[1].length},}\\s*$`), info = m[2].trim(), body = [], directives = {}
    let j = i + 1
    while (j < lines.length && !close.test(lines[j])) body.push(lines[j++])
    for (const line of body) {
      const d = directive(line)
      if (!d || !DIRECTIVES.includes(d[1])) break
      directives[d[1]] = d[2] || true
    }
    fences.push({ file, line: i + 1, lang: info.split(/\s+/)[0], info, text: body.join("\n"), directives })
    i = j
  }
  return fences
}

/** Subcommands of a command: declared ones for a language command, else the second words of its usage alternatives. */
export function subcommandsOf(spec, language) {
  const declared = language?.definition.cli?.commands?.[spec.name]?.subcommands
  if (spec.home === language?.name && declared) return declared
  const subs = spec.usage.split(" | ").map((u) => u.trim().split(/\s+/)).filter((a) => a[0] === spec.name && /^[a-z][\w-]*$/.test(a[1] ?? "")).map((a) => a[1])
  return subs.length ? subs : undefined
}
export const runFlags = (spec, language) => {
  const run = spec.name === "run" ? language?.definition.run ?? {} : {}
  return [...Object.keys(run.options ?? {}), ...Object.values(run.provideOptions ?? {}).map((o) => o.flag)]
}

export function commandProblems(line, { commands, bins, language }) {
  const problems = []
  let checked = false, start = 0
  for (const seg of [...line.matchAll(/&&|\|\||[|;]/g), { index: line.length, 0: "" }]) {
    const s = start, ws = [...line.slice(s, seg.index).matchAll(/"[^"]*"|'[^']*'|\S+/g)].map((m) => ({ text: m[0], column: m.index + 1 + s }))
    start = seg.index + seg[0].length
    while (["npx", "bunx", "$", "sudo"].includes(ws[0]?.text)) ws.shift()
    if (!bins.includes(ws[0]?.text)) continue
    checked = true
    let i = 1
    while (["--lang", "--help", "-h", "--version"].includes(ws[i]?.text.split("=")[0])) i += ws[i].text === "--lang" ? 2 : 1
    const name = ws[i], spec = commands.find((c) => c.name === name?.text)
    if (!name) continue
    if (!spec) {
      problems.push({ column: name.column, text: say("noCommand", { bin: ws[0].text, name: name.text }) })
      continue
    }
    const flags = [...spec.flags.map((f) => f.name), ...runFlags(spec, language), "lang", "help"], subs = subcommandsOf(spec, language), rest = ws.slice(i + 1)
    if (subs && rest[0] && !rest[0].text.startsWith("-") && !subs.includes(rest[0].text)) problems.push({ column: rest[0].column, text: say("badSub", { name: spec.name, sub: rest[0].text, subs: subs.join(", ") }) })
    for (const w of rest.slice(0, rest.findIndex((w) => w.text === "--") >>> 0)) {
      const flag = w.text.startsWith("--") && w.text.slice(2).split("=")[0]
      if (flag && !flags.includes(flag)) problems.push({ column: w.column, text: say("badFlag", { name: spec.name, flag }) })
    }
  }
  return { checked, problems }
}

function shellFence(fence, options) {
  const diagnostics = []
  let checked = false
  fence.text.split("\n").forEach((full, k) => {
    const raw = full.replace(/^\s*\$ /, "")
    if (/^\s*#/.test(raw)) return
    const r = commandProblems(raw.replace(/\s+#.*$/, ""), options)
    checked ||= r.checked
    for (const p of r.problems) diagnostics.push(diag(fence.file, fence.line + 1 + k, p.column + full.length - raw.length, "LK0504", p.text))
  })
  return { status: !checked ? "skipped" : diagnostics.length ? "fail" : "ok", diagnostics }
}

/** A scratch directory under <root>/.vibelang/tmp, removed after `f` settles. */
async function scratch(loaded, tag, f) {
  const dir = join(loaded.root, ".vibelang", "tmp", `skill-${tag}-${process.pid}-${Date.now().toString(36)}`)
  mkdirSync(dir, { recursive: true })
  try {
    return await f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Type-checks standalone `vibe` fences in one compiler project; diagnostics by file name. */
const compileVibe = (loaded, entries) => !entries.length ? {} : scratch(loaded, "vibe", (dir) => {
  for (const e of entries) writeFileSync(join(dir, e.name), e.text)
  const base = join(loaded.root, "tsconfig.json"), has = existsSync(base)
  const defaults = { target: "es2022", lib: ["esnext"], module: "nodenext", moduleResolution: "nodenext", strict: true, types: [], skipLibCheck: true }
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...(has ? { extends: slash(relative(dir, base)) } : {}), compilerOptions: { ...(has ? {} : defaults), noEmit: true, allowArbitraryExtensions: true, allowImportingTsExtensions: true, rootDir: slash(relative(dir, loaded.root)) }, include: [], files: entries.map((e) => e.name) }))
  const result = compileProjectSync({ project: join(dir, "tsconfig.json"), root: loaded.root, compiler: findBinary() }), byFile = {}
  for (const d of [...result.errors, ...result.warnings]) (byFile[d.file === undefined ? entries[0].name : relative(dir, resolve(loaded.root, d.file))] ??= []).push(d)
  return byFile
})

const definitionFence = (loaded, fence) => scratch(loaded, "def", async (dir) => {
  writeFileSync(join(dir, "language.ts"), fence.text)
  try {
    await loadLanguage({ cwd: dir, definition: join(dir, "language.ts") })
    return []
  } catch (error) {
    const found = error instanceof LanguageLoadError ? error.diagnostics : [{ code: "LK0301", text: String(error?.message ?? error).split("\n")[0] }]
    return found.map((d) => diag(fence.file, fence.line, 1, "LK0501", say("badDefinition", d)))
  }
})

const isOk = (r) => r.status === "ok" || r.status === "expected-error"
const lines = (l) => l.code.slice(l.preludeLength).split("\n").map((x) => x.trimEnd()).filter(Boolean)

/** `// lowered`: its lines, in order, must be lines of the previous language fence's lowering. */
function loweredFence(fence, before) {
  const shown = fence.text.split("\n").map((text, k) => ({ text: text.trimEnd(), line: fence.line + 1 + k })).filter((l) => l.text && !(directive(l.text)?.[1] === "lowered" && !directive(l.text)[2]))
  const target = before ? lines(before.lowered) : []
  let at = 0
  const miss = shown.find((l) => {
    while (at < target.length && target[at] !== l.text) at++
    return at++ >= target.length
  })
  if (before && shown.length && !miss) return { status: isOk(before) ? "ok" : "fail", diagnostics: [] }
  return { status: "fail", diagnostics: [diag(fence.file, miss?.line ?? fence.line, 1, "LK0501", say(!before ? "noBefore" : shown.length ? "notLowered" : "emptyLowered"))] }
}

export async function checkMarkdown(loaded, files, options) {
  const language = loaded.language, ext = language.extension.slice(1), reports = []
  const shell = { commands: options.commands, bins: options.bins ?? [...new Set([options.bin, "vibe-lang"])], language }
  for (const file of files) {
    const markdown = readFileSync(file, "utf8"), name = pageName(loaded.root, file), fences = extractFences(markdown, name)
    const results = fences.map((fence) => ({ fence, status: "skipped", diagnostics: [] }))
    // Language fences: one virtual check per page; `// continues` prepends the previous language fence.
    const sources = {}, chains = [], vibe = []
    let previous
    fences.forEach((fence, i) => {
      const skip = fence.directives.fragment
      if (fence.lang === language.name || fence.lang === ext) {
        if (skip) return void (results[i].status = "fragment")
        const chain = fence.directives.continues && previous ? [...previous.chain] : []
        const offset = chain.reduce((n, c) => n + c.text.split("\n").length, 0), key = typeof fence.directives.file === "string" ? fence.directives.file : `block-${fence.line}${language.extension}`
        chains.push((previous = { i, chain: [...chain, fence], key, offset }))
        sources[key] = previous.chain.map((c) => c.text).join("\n")
      } else if (fence.lang === "vibe" && !fence.directives.lowered && !skip) vibe.push({ i, name: `block-${fence.line}.vibe`, text: fence.text })
    })
    const checked = chains.length ? await checkVirtual(loaded, sources) : { diagnostics: [], lowered: {} }
    for (const { i, key, offset } of chains) {
      const fence = fences[i], r = results[i], expect = fence.directives["expect-error"]
      const ds = checked.diagnostics.filter((d) => d.file === key && d.line > offset).map(({ lowered, ...d }) => ({ ...d, file: name, line: fence.line + d.line - offset }))
      const errors = ds.filter((d) => d.category === "error"), hit = errors.some((d) => expect === true || d.code === expect)
      r.lowered = Object.values(checked.lowered).find((l) => l.program.file === key)
      r.status = expect ? (hit ? "expected-error" : "fail") : errors.length ? "fail" : "ok"
      r.diagnostics = [...ds, ...(expect ? (hit ? [] : [diag(name, fence.line, 1, "LK0501", say("expected", { what: expect === true ? "an error" : expect }))]) : errors.map((d) => ({ ...diag(name, d.line, d.column, "LK0501", say("failed", { lang: fence.lang, code: d.code, text: d.text.split("\n")[0] })), cause: d.code })))]
    }
    const compiled = await compileVibe(loaded, vibe)
    for (const { i, name: key } of vibe) {
      const ds = (compiled[key] ?? []).map((d) => ({ ...d, file: name, line: fences[i].line + (d.line ?? 1), column: d.column ?? 1, origin: "vibe" })), errors = ds.filter((d) => d.category === "error")
      Object.assign(results[i], { status: errors.length ? "fail" : "ok", diagnostics: [...ds, ...errors.map((d) => ({ ...diag(name, d.line, d.column, "LK0501", say("failed", { lang: "vibe", code: d.code, text: d.text.split("\n")[0] })), cause: d.code }))] })
    }
    for (const [i, fence] of fences.entries()) {
      if (fence.directives.fragment) continue
      // `// lowered` under a block this language does not check (another language's) is not checked either.
      const above = results.slice(0, i).reverse(), own = above.find((x) => x.fence.lang !== "vibe" && !SHELL.includes(x.fence.lang))
      if (fence.lang === "vibe" && fence.directives.lowered) own?.status === "skipped" || Object.assign(results[i], loweredFence(fence, above.find((x) => x.lowered)))
      else if (SHELL.includes(fence.lang)) Object.assign(results[i], shellFence(fence, shell))
      else if (fence.lang === "ts" && /\blanguage\.ts\b/.test(fence.info)) {
        const ds = await definitionFence(loaded, fence)
        Object.assign(results[i], { status: ds.length ? "fail" : "ok", diagnostics: ds })
      }
    }
    const tokens = countTokens(markdown), page = []
    if (options.requireBlocks && !results.some((r) => isOk(r) || r.status === "fail")) page.push(diag(name, 1, 1, "LK0502", say("noBlocks", { name })))
    if (options.budget !== undefined && tokens > options.budget) page.push(diag(name, 1, 1, "LK0503", say("overPage", { name, tokens, budget: options.budget })))
    const blocks = results.map(({ lowered, ...r }) => ({ ...r, diagnostics: sortDiagnostics(r.diagnostics) }))
    reports.push({ file: name, tokens, blocks, failures: sortDiagnostics([...blocks.flatMap((b) => b.diagnostics.filter((d) => d.origin === "kit" && d.code.startsWith("LK05"))), ...page]) })
  }
  return reports
}
