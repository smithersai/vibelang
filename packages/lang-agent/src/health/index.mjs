// vibelang-lang-agent/health: feature 8 (design 14); see index.d.mts.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { formatDiagnostic, locateKeys, sortDiagnostics } from "vibelang-lang"
import { splitTrailingComment } from "vibelang-lang/scan"
import { build, check, checkRegistry } from "vibelang-lang-cli"
import { checkMarkdown, commandProblems, harvestExamples, literalExamples, renderSection } from "vibelang-lang-skill"
import T from "./text.json" with { type: "json" }

const say = (key, v = {}) => T[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")
const slash = (p) => p.split(sep).join("/")
const { shells: SHELL, sections: SECTIONS } = T
const END = /^\s*<!--\s*vibe-lang:end\s*-->\s*$/, MARKER = /^\s*corpus:\s*(ok|gap|pending)\b\s*(.*)$/

function walk(root, dir, keep, out = []) {
  for (const e of existsSync(join(root, dir)) ? readdirSync(join(root, dir), { withFileTypes: true }) : []) {
    const path = `${dir}/${e.name}`
    if (e.isDirectory()) /^\.|^node_modules$/.test(e.name) || walk(root, path, keep, out)
    else if (keep(path)) out.push(path)
  }
  return out.sort()
}

export function healthDocuments(loaded) {
  return [...["README.md", "SKILL.md"].filter((f) => existsSync(join(loaded.root, f))), ...walk(loaded.root, "generated/skills", (p) => p.endsWith("/SKILL.md")), ...walk(loaded.root, "docs", (p) => p.endsWith(".md"))]
}

// 1-3. Fences (LK0501 has the raised code as `cause`), commands, regions.
async function documents(loaded, context, claim, fail) {
  const docs = healthDocuments(loaded), bins = [...new Set([context.bin, "vibe-lang"])], cache = {}
  const shell = { ...context, bins, language: loaded.language }, seg = "(^|&&|\\|\\||[|;])\\s*"
  const isClaim = RegExp(`${seg}((npx|bunx|\\$|sudo)\\s+)*(${bins.map((b) => b.replace(/\W/g, "\\$&")).join("|")})\\s+[^\\s<[{]`)
  let file, page
  // LK0504 (`X=1` prefixes skipped, brackets blanked); `at`: [offset, line, column]s.
  const read = (text, at) => {
    const e = text.replace(RegExp(`${seg}((\\w+=("[^"]*"|'[^']*'|\\S)*\\s+)+)`, "g"), (m, a) => a + " ".repeat(m.length - a.length))
    if (!isClaim.test(e)) return
    claim("command", file, at[0][1], text.trim())
    for (const p of commandProblems(e.replace(/[[\]]/g, " "), shell).problems) {
      const [o, line, c] = at.findLast((s) => s[0] < p.column)
      fail(file, line, c + p.column - 1 - o, "LK0504", p.text)
    }
  }
  // LK0505 unless the region equals renderSection.
  const region = async (i) => {
    const id = /begin\s+(\S+)/.exec(page[i].text)[1], at = page[i].line, end = page.findIndex((l, k) => k > i && END.test(l.text))
    claim("region", file, at, id)
    if (!SECTIONS.includes(id) || end < 0) return fail(file, at, 1, "LK0505", say(end < 0 ? "regionOpen" : "regionUnknown", { id })), end
    cache.ctx ??= { ...context, examples: await harvestExamples(loaded), literals: loaded.language.definition.rewrite ? await literalExamples(loaded) : [] }
    const want = [...renderSection(loaded, id, cache.ctx).split("\n").filter((w) => w.trim()), "<!-- vibe-lang:end -->"], have = [...page.slice(i + 1, end).filter((l) => l.text.trim()), page[end]]
    const k = want.findIndex((w, n) => have[n].text.trim() !== w.trim())
    if (k >= 0) fail(file, have[k].line, 1, "LK0505", say(k === have.length - 1 ? "regionShorter" : "regionDiffers", { id, want: want[k] }))
    return end
  }
  const reports = docs.length ? await checkMarkdown(loaded, docs.map((f) => join(loaded.root, f)), shell) : []
  for (const [n, report] of reports.entries()) {
    file = report.file
    page = readFileSync(join(loaded.root, docs[n]), "utf8").split("\n").map((text, i) => ({ text, line: i + 1 }))
    for (const d of report.failures) fail(d.file, d.line, d.column, d.code, d.text, d.cause)
    for (const { fence, status } of report.blocks) SHELL.includes(fence.lang) || fence.directives.fragment || status === "skipped" || claim("fence", file, fence.line, fence.lang)
    // Shell fences at any indent (`$ ` and `#` comments dropped, `\` lines joined), else regions and code spans.
    for (let i = 0; i < page.length; i++) {
      const t = page[i].text, f = /^\s*(`{3,}(?!.*`)|~{3,})\s*(\S*)/.exec(t)
      if (f) {
        const close = RegExp(`^\\s*${f[1][0]}{${f[1].length},}\\s*$`), j = page.findIndex((l, k) => k > i && close.test(l.text)) >>> 0
        let text = "", at = []
        for (const l of SHELL.includes(f[2]) ? page.slice(i + 1, j) : []) {
          const p = l.text.replace(/^(\s*)\$ /, "$1  ")
          if (!text && /^\s*#/.test(p)) continue
          at.push([text.length, l.line, 1]), (text += p.replace(/\s+#.*$/, ""))
          if (text.endsWith("\\")) text = text.slice(0, -1) + " "
          else read(text, at), (text = ""), (at = [])
        }
        if (at.length) read(text, at)
        i = j
      } else if (/^\s*<!--\s*vibe-lang:begin\s/.test(t)) i = Math.max(i, await region(i))
      else for (const m of t.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)) read(m[2], [[0, page[i].line, m.index + m[1].length + 1]])
    }
  }
}

// LK0508 at the key or path it names in package.json.
function registryFailures(loaded) {
  const path = join(loaded.root, "package.json"), text = existsSync(path) ? readFileSync(path, "utf8") : ""
  return checkRegistry(loaded).map((d) => {
    const named = /names `([^`]+)`, which/.exec(d.text)?.[1], key = /`(vibelang\.[\w.]+)`/.exec(d.text)?.[1]
    return { ...d, ...locateKeys(text, (key ?? (named ? "vibelang" : /hash/.test(d.text) ? "vibelang.hash" : "vibelang.name")).split("."), named) }
  })
}

// Each corpus/*.<ext> checked alone (design 12).
async function corpus(loaded, context, claim, fail, failures) {
  const dir = join(loaded.root, "corpus"), all = []
  const files = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(loaded.language.extension)).sort().map((f) => `corpus/${f}`)
  for (const file of files) all.push(await check(loaded, { files: [file], extensions: context.extensions }))
  const each = (k) => all.flatMap((r) => r[k]), sum = (k) => all.reduce((n, r) => n + r[k], 0)
  const result = { ok: all.every((r) => r.ok), diagnostics: each("diagnostics"), declarations: each("declarations"), lowered: Object.assign({}, ...each("lowered")), undecided: sum("undecided"), suppressed: sum("suppressed"), timings: { lowerMs: 0, compileMs: 0 } }
  const counts = { total: files.length, ok: 0, gaps: 0, pending: 0, failing: 0 }, backlog = new Map()
  for (const file of files) {
    // Line 1's `// corpus:` comment, found by the kit's scanner (D26).
    const [lead, note] = splitTrailingComment(readFileSync(join(loaded.root, file), "utf8").split("\n")[0])
    const [kind, rest = ""] = (lead.trim() ? null : MARKER.exec(note.slice(2).trim()))?.slice(1) ?? []
    const errors = result.diagnostics.filter((d) => d.file === file && d.category === "error"), codes = [...new Set(errors.map((d) => d.code))], code = rest.split(/\s+/)[0]
    if (errors.length) counts.failing++
    for (const c of codes) backlog.set(c, [...(backlog.get(c) ?? []), file])
    if (kind === "ok" || kind === "gap") claim("corpus", file, 1, `${kind} ${code}`.trim())
    if (kind === "ok") errors.length || counts.ok++, failures.push(...errors)
    else if (kind === "pending") counts.pending++
    else if (kind !== "gap") fail(file, 1, 1, "LK0506", say("noMarker", { file }))
    else {
      counts.gaps++
      const text = !code ? "gapNoCode" : !/^[A-Z]+\d+$/.test(code) ? "gapBadCode" : !errors.length ? "gapPasses" : !codes.includes(code) ? "gapOther" : 0
      if (text) fail(file, 1, 1, "LK0506", say(text, { file, code, codes: codes.join(", ") }))
    }
  }
  const list = [...backlog].map(([code, fs]) => ({ code, count: fs.length, files: fs })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
  return { counts: { ...counts, backlog: list }, result }
}

export async function inspectHealth(loaded, context) {
  const claims = [], failures = [], { name, hash } = loaded.language, def = slash(relative(loaded.root, loaded.definitionPath))
  const claim = (kind, file, line, text) => claims.push({ kind, file, line, text })
  const fail = (file, line, column, code, text, cause) => failures.push({ file, line, column, category: "error", code, text, origin: "kit", cause })
  await documents(loaded, context, claim, fail)
  // 4. build --check (a generator that throws: index.d.mts), the registry field.
  claim("build", "generated", 1, "build --check"), claim("registry", "package.json", 1, "vibelang")
  let thrown = 0
  const io = { cwd: loaded.root, env: {}, stdout() {}, stderr() {} }, threw = (id, e) => {
    e = `${e?.message ?? e}`.split("\n")[0]
    return thrown++, fail(def, 1, 1, /^LK\d{4}/.exec(e)?.[0] ?? "LK0402", say("buildFailed", { id, error: e })), []
  }
  const extensions = context.extensions.map((x) => ({ ...x, generators: x.generators?.map((g) => ({ ...g, generate: (c) => g.generate(c).catch((e) => threw(g.id, e)) })) }))
  try {
    const r = await build({ ...context, extensions, loaded, io }, { write: false })
    for (const f of r.generated.filter((f) => r.stale.includes(f.path) && !(thrown && f.path === "package.json"))) {
      const p = join(loaded.root, f.path), have = existsSync(p) ? readFileSync(p, "utf8").split("\n") : [], want = `${Buffer.from(f.content)}`.split("\n")
      fail(f.path, want.findIndex((l, n) => l !== have[n]) + 1 || want.length + 1, 1, "LK0402", say("stale", { file: f.path }))
    }
  } catch (e) {
    threw("build", e)
  }
  failures.push(...registryFailures(loaded))
  // 5. Corpus, then extension `checks`.
  const { counts, result } = await corpus(loaded, context, claim, fail, failures)
  for (const e of context.extensions.filter((x) => x.checks)) {
    claim("checks", def, 1, e.id)
    failures.push(...(await e.checks({ loaded, result })).filter((d) => d.category === "error"))
  }
  // checkMarkdown and read() both see fence commands.
  const sorted = sortDiagnostics([...new Set(failures.map(({ lowered, ...d }) => JSON.stringify(d)))].map((d) => JSON.parse(d))), ok = !sorted.length
  const badge = { schemaVersion: 1, label: "health", message: ok ? say("passing") : say("failing", { n: sorted.length }), color: ok ? "brightgreen" : "red" }
  return { report: { ok, language: name, hash, claims: claims.length, failures: sorted, corpus: counts, badge }, claims }
}

export async function health(loaded, context) {
  return (await inspectHealth(loaded, context)).report
}

export function healthJson(loaded, report, bin = "vibe-lang") {
  const notice = say("notice", { bin, definition: slash(relative(loaded.root, loaded.definitionPath)), hash: loaded.language.hash.slice(0, 12) })
  return JSON.stringify({ "//": notice, ...report }, null, 2) + "\n"
}

export function healthText(report, options = {}) {
  const c = report.corpus, lines = report.failures.map((d) => formatDiagnostic(d))
  lines.push(say("summary", { ...c, language: report.language, result: report.badge.message, claims: report.claims }))
  if (options.backlog) lines.push(say(c.backlog.length ? "backlogHead" : "backlogNone", { n: c.failing }), ...c.backlog.map((b) => `  ${b.code.padEnd(8)} ${`${b.count}`.padStart(3)}  ${b.files.join(", ")}`))
  return lines.join("\n") + "\n"
}
