#!/usr/bin/env node
// Docs freshness: one deterministic check per kind of documentation drift.
// `bun run docs:check` in .smithers runs this script with --check; the docs
// page docs/user/src/setup/docs-freshness.md states what it guarantees.
//
//   node docs/tools/docs-freshness.mjs --check [--only id,id]
//   node docs/tools/docs-freshness.mjs --write      # regenerate the VIP page table and the code map's code index
//   node docs/tools/docs-freshness.mjs --acknowledge <area> (--note <file.md> | --exempt "<reason>")
//
// Every check reads through a context, so a test can plant drift as an
// overlay of file contents without editing the tree (docs-freshness.test.mjs).
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { checkDiagnosticCodes, checkRetiredCodes, codeMapPath, writeCodeMap } from "./docs-freshness-diagnostics.mjs"
import { checkRetiredForms } from "./docs-freshness-forms.mjs"
import { acknowledge, checkLanded, ledgerPath } from "./docs-freshness-landed.mjs"

export { compilerCodes, identifiedCodes, renderCodeIndex } from "./docs-freshness-diagnostics.mjs"

export const repository = fileURLToPath(new URL("../../", import.meta.url))
export const vipTablePath = "docs/design/generated/vip-user-pages.md"
const baselinePath = "docs/tools/docs-freshness-baseline.json"
const notesPath = "docs/user/src/setup/release-notes.md"

/** A read-only view of the repository with planted contents layered on top. */
export function context(root = repository, overlay = {}) {
  const read = path => {
    if (Object.hasOwn(overlay, path)) {
      if (overlay[path] === null) throw new Error(`missing ${path}`)
      return overlay[path]
    }
    return readFileSync(join(root, path), "utf8")
  }
  const exists = path => Object.hasOwn(overlay, path) ? overlay[path] !== null : existsSync(join(root, path))
  const list = (directory, extension) => {
    const found = new Set()
    const walk = relativeDirectory => {
      const absolute = join(root, relativeDirectory)
      if (!existsSync(absolute)) return
      for (const entry of readdirSync(absolute, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
        const path = relativeDirectory + "/" + entry.name
        if (entry.isDirectory()) walk(path)
        else if (path.endsWith(extension)) found.add(path)
      }
    }
    walk(directory)
    return withOverlay(found, directory, extension)
  }
  const withOverlay = (found, directory, extension) => {
    for (const [path, content] of Object.entries(overlay)) {
      if (!path.startsWith(directory + "/") || !path.endsWith(extension)) continue
      if (content === null) found.delete(path)
      else found.add(path)
    }
    return [...found].sort()
  }
  // The files git's index tracks (jj keeps it in step with the working
  // copy), so build output and other untracked files are never sources.
  // Outside a git checkout every file counts.
  let index
  const tracked = directory => {
    if (index === undefined) index = trackedFiles(root) ?? null
    if (index === null) return list(directory, "")
    return withOverlay(new Set(index.filter(path => path.startsWith(directory + "/") && existsSync(join(root, path)))), directory, "")
  }
  return { root, read, exists, list, tracked }
}

/** The paths git's index or a Jujutsu workspace tracks under `root`, or undefined outside a checkout. */
export function trackedFiles(root) {
  const gitRun = spawnSync("git", ["ls-files", "-z", "--cached"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
  if (gitRun.status === 0 && !gitRun.error) return gitRun.stdout.split("\0").filter(Boolean)
  if (!existsSync(join(root, ".jj"))) return undefined
  const jjRun = spawnSync("jj", ["--no-pager", "--ignore-working-copy", "file", "list"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
  if (jjRun.status !== 0 || jjRun.error) return undefined
  return jjRun.stdout.split(/\r?\n/).filter(Boolean).map(path => path.replaceAll("\\", "/"))
}

// ---------------------------------------------------------------------------
// VIPs, their user pages, and the release notes

/** Every VIP file with its number, title and status word. */
export function readVips(ctx) {
  return ctx.list("docs/design/vips", ".md")
    .filter(path => /^docs\/design\/vips\/\d{4}-[^/]+\.md$/.test(path))
    .map(path => {
      const text = ctx.read(path)
      const number = Number(path.slice("docs/design/vips/".length, "docs/design/vips/".length + 4))
      const title = (/^# VIP-\d+: (.+)$/m.exec(text)?.[1] ?? "").trim()
      const status = (/^\*\*Status:\*\*\s*([A-Za-z]+)/m.exec(text)?.[1] ?? "missing").toLowerCase()
      return { number, path, title, status }
    })
}

const cites = (text, vip) =>
  new RegExp(`\\bVIP-${vip.number}(?![0-9])|vips/0*${vip.number}-`).test(text)

/** User pages, outside the release notes, that cite each VIP. */
export function vipPages(ctx) {
  const pages = ctx.list("docs/user/src", ".md").filter(path => path !== notesPath)
  const texts = new Map(pages.map(path => [path, ctx.read(path)]))
  return readVips(ctx).map(vip => ({
    ...vip,
    pages: pages.filter(path => cites(texts.get(path), vip))
  }))
}

/** The generated VIP-to-page table, written from the VIP status lines and the user pages. */
export function renderVipTable(ctx) {
  const rows = vipPages(ctx).map(vip => {
    const pages = vip.pages.length
      ? vip.pages.map(path => `[${path.slice("docs/user/src/".length)}](../../user/src/${path.slice("docs/user/src/".length)})`).join(", ")
      : "none"
    const title = vip.title.replaceAll("|", "\\|")
    return `| [VIP-${vip.number}](../vips/${vip.path.slice("docs/design/vips/".length)}) | ${title} | ${vip.status} | ${pages} |`
  })
  return [
    "<!-- Generated by docs/tools/docs-freshness.mjs --write from docs/design/vips and docs/user/src; do not edit. -->",
    "",
    "# VIPs and the user pages that teach them",
    "",
    "The docs check (`//:docs-check`) fails when this table is stale or an accepted VIP has no user page outside the release notes.",
    "",
    "| VIP | Title | Status | User pages |",
    "| --- | --- | --- | --- |",
    ...rows,
    ""
  ].join("\n")
}

function checkVipPages(ctx) {
  const problems = []
  for (const vip of vipPages(ctx)) {
    if (vip.status === "missing") problems.push(`${vip.path}: no **Status:** line`)
    if (vip.status === "accepted" && vip.pages.length === 0) problems.push(`VIP-${vip.number} is accepted but no page under docs/user/src (other than the release notes) cites it`)
  }
  if (!ctx.exists(vipTablePath) || ctx.read(vipTablePath) !== renderVipTable(ctx)) {
    problems.push(`${vipTablePath} is stale; run node docs/tools/docs-freshness.mjs --write`)
  }
  return problems
}

function checkVipIndex(ctx) {
  const index = ctx.read("docs/design/vips/README.md")
  const rows = new Map([...index.matchAll(/^\| \[(\d+)\]\([^)]*\) \| .* \| ([A-Za-z]+)\b[^|]*\|$/gm)].map(match => [Number(match[1]), match[2].toLowerCase()]))
  const problems = []
  // The index's status word must appear in the VIP's own status line, so a
  // denial the VIP records as superseded may be indexed as superseded.
  for (const vip of readVips(ctx)) {
    const line = (/^\*\*Status:\*\*.*$/m.exec(ctx.read(vip.path))?.[0] ?? "").toLowerCase()
    if (!rows.has(vip.number)) problems.push(`docs/design/vips/README.md: the index has no row for VIP-${vip.number}`)
    else if (!new RegExp(`\\b${rows.get(vip.number)}\\b`).test(line)) problems.push(`docs/design/vips/README.md: VIP-${vip.number} is ${rows.get(vip.number)} in the index, but ${vip.path} says: ${line.slice(0, 80)}`)
  }
  return problems
}

function checkReleaseNotes(ctx) {
  const notes = [ctx.read(notesPath), ...ctx.list("docs/user/changes", ".md").map(ctx.read)].join("\n")
  const baseline = JSON.parse(ctx.read(baselinePath))
  const before = new Map(Object.entries(baseline.vipsAcceptedBeforeReleaseNotes).map(([number, reason]) => [Number(number), reason]))
  const problems = []
  for (const vip of readVips(ctx).filter(vip => vip.status === "accepted")) {
    const named = cites(notes, vip)
    if (!named && !before.has(vip.number)) problems.push(`VIP-${vip.number} is accepted but ${notesPath} and docs/user/changes/ never name it`)
    if (named && before.has(vip.number)) problems.push(`${baselinePath}: VIP-${vip.number} is now in the release notes; remove it from vipsAcceptedBeforeReleaseNotes`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// Commands, flags and configuration keys

// Flags the compiler accepts only from its own tools, never from a user.
const internalFlags = new Map([
  ["--api", "the TypeScript API server for editor tooling"],
  ["--parent-pid", "dprint starts the formatter plugin with it"],
  ["--write-dprint-plugin", "vibelang format writes its dprint plugin with it"],
  ["--estree", "the vibelang/eslint parser calls it"],
  ["--ts-projection", "the vibelang/oxlint plugin calls it"]
])

/**
 * Every quoted label of the case clauses of each `switch <subject> {` in a Go
 * source, at that switch's own depth, so `case "a", "b":` yields both and a
 * nested switch yields none.
 */
export function switchLabels(source, subject) {
  const labels = []
  const lines = source.split("\n")
  for (let index = 0; index < lines.length; index++) {
    const head = /^(\t*)switch (.+) \{$/.exec(lines[index])
    if (!head || head[2] !== subject) continue
    const indent = head[1]
    for (let next = index + 1; next < lines.length && lines[next] !== indent + "}"; next++) {
      if (!lines[next].startsWith(indent + "case ")) continue
      let clause = lines[next]
      while (!/:\s*(?:\/\/.*)?$/.test(clause) && next + 1 < lines.length) clause += lines[++next]
      for (const [, label] of clause.matchAll(/"((?:[^"\\]|\\.)*)"/g)) labels.push(label)
    }
  }
  return labels
}

/** The commands and flags the `vibelang` executable dispatches on before TypeScript's own options. */
export function cliCommands(ctx) {
  const native = switchLabels(ctx.read("typescript/tsc/cmd/tsc/main.go"), "args[0]")
  const bin = ctx.read("packages/compiler/bin/vibelang")
  const node = [...bin.matchAll(/process\.argv\[2\] === "([^"]+)"/g)].map(match => match[1])
  return [...new Set([...native, ...node])]
}

/** The keys of the `vibe` and `vibelang` objects in tsconfig.json. */
export function configKeys(ctx) {
  const keys = new Set(["vibe", "vibelang"])
  for (const path of ["typescript/tsc/internal/tsoptions/vibe.go", "typescript/tsc/internal/tsoptions/vibelang.go"]) {
    for (const key of switchLabels(ctx.read(path), "key")) keys.add(key)
  }
  return [...keys]
}

function checkCliAndConfig(ctx) {
  const docs = ctx.list("docs/user/src", ".md").filter(path => path !== notesPath).map(ctx.read).join("\n")
  const problems = []
  for (const command of cliCommands(ctx)) {
    if (internalFlags.has(command)) continue
    const escaped = command.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")
    if (!new RegExp(`\\bvibe(?:lang)? ${escaped}(?![\\w-])`).test(docs)) problems.push(`\`vibelang ${command}\` is a command the compiler accepts, but no user page outside the release notes shows it`)
  }
  for (const key of configKeys(ctx)) {
    if (!new RegExp(`[\`"]${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\`"]`).test(docs)) problems.push(`configuration key \`${key}\` is read by the compiler, but no user page outside the release notes names it`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// README install commands

// The lines of each README `sh` block the shell executes: comments, including
// a trailing ` # …`, and blank lines are dropped.
function readmeBlocks(ctx) {
  return [...ctx.read("README.md").matchAll(/```sh\n([\s\S]*?)```/g)]
    .map(match => match[1].split("\n").map(line => line.replace(/(?:^|\s)#.*$/, "").trim()).filter(Boolean))
}

/**
 * The paths a published `vibelang` package contains: package.json's files
 * (a directory entry covers what is under it in the checkout) and the files
 * scripts/release/make-packages.mjs adds when it packs (its `required` list).
 */
export function publishedPath(ctx, path) {
  const compiler = JSON.parse(ctx.read("packages/compiler/package.json"))
  const pack = ctx.read("scripts/release/make-packages.mjs")
  const packed = [.../\bname: "vibelang",[\s\S]*?required: \[([^\n]*)\]/.exec(pack)?.[1].matchAll(/"([^"]+)"/g) ?? []].map(match => match[1])
  if (packed.includes(path)) return true
  return compiler.files.some(entry => entry === path ? ctx.exists("packages/compiler/" + path) : path.startsWith(entry + "/") && ctx.exists("packages/compiler/" + path))
}

const createCommand = /^(npm|bun|pnpm|yarn) create vibelang(?:@\S+)?(?:\s|$)/

function checkCreateCommand(ctx, lines, usage, create) {
  const problems = []
  if (create.name !== "create-vibelang" || create.private) problems.push("README.md: `create vibelang` needs the public create-vibelang package")
  const words = lines[0].replace(createCommand, "").trim().split(/\s+/).filter(Boolean)
  const accepted = new Set([...usage.matchAll(/\[(--?[a-z-]+)\]/g)].map(match => match[1]))
  const positional = []
  const flags = []
  for (const [index, word] of words.entries()) {
    if (word === "--" && lines[0].startsWith("npm ") && !words.slice(0, index).includes("--")) continue
    if (word.startsWith("-")) flags.push(word)
    else positional.push(word)
  }
  for (const flag of flags) if (!accepted.has(flag)) problems.push(`README.md: \`${lines[0]}\` passes ${flag}, which create-vibelang does not accept (${usage})`)
  if (positional.length !== 1) problems.push(`README.md: \`${lines[0]}\` must name exactly one directory (${usage})`)
  const template = flags.includes("--ui") ? "templates/effect-ui" : "templates/app"
  const scripts = JSON.parse(ctx.read(template + "/package.json")).scripts ?? {}
  // The block starts where the reader created the app: outside it, in a
  // directory with no package.json. Each script runs where the block's `cd`
  // commands have left the shell.
  let inside = false
  for (const line of lines.slice(1)) {
    const cd = /^cd\s+(\S+)$/.exec(line)
    if (/^cd(?:\s|$)/.test(line)) {
      if (cd && !inside && cd[1].replace(/\/$/, "") === positional[0]) inside = true
      else problems.push(`README.md: \`${line}\` does not enter the created ${positional[0]}`)
      continue
    }
    const run = /^(?:npm|bun|pnpm|yarn) run (\S+)/.exec(line)
    if (run && !inside) problems.push(`README.md: \`${line}\` runs outside the created ${positional[0]}, where no package.json defines it; \`cd ${positional[0]}\` first`)
    else if (run && typeof scripts[run[1]] !== "string") problems.push(`README.md: \`${line}\` runs a script ${template}/package.json does not define`)
  }
  return problems
}

function checkReadmeInstall(ctx) {
  const create = JSON.parse(ctx.read("packages/create-vibelang/package.json"))
  const createBin = ctx.read("packages/create-vibelang/bin/" + Object.values(create.bin ?? { b: "create-vibelang.mjs" })[0].split("/").pop())
  const usage = /const usage = "([^"]+)"/.exec(createBin)?.[1] ?? ""
  const compiler = JSON.parse(ctx.read("packages/compiler/package.json"))
  const problems = []
  for (const lines of readmeBlocks(ctx)) {
    // Each create command, wherever it stands, with the commands that follow it.
    const starts = lines.flatMap((line, index) => createCommand.test(line) ? [index] : [])
    for (const [order, start] of starts.entries()) problems.push(...checkCreateCommand(ctx, lines.slice(start, starts[order + 1]), usage, create))
    for (const line of lines) {
      for (const [, path] of line.matchAll(/node_modules\/vibelang\/([^\s"'`)]+)/g)) {
        if (!publishedPath(ctx, path)) problems.push(`README.md: \`${line}\` reads ${path}, which the vibelang package does not publish`)
      }
    }
  }
  const node = /You need Node ([\d.]+) \(\d+\.x\) or Node ([\d.]+) or later/.exec(ctx.read("README.md"))
  if (!node || compiler.engines.node !== `^${node[1]} || >=${node[2]}`) problems.push(`README.md: the Node versions it names do not match packages/compiler/package.json engines.node (${compiler.engines.node})`)
  return problems
}

// ---------------------------------------------------------------------------
// Relative links

/** The Markdown files whose relative links must resolve. */
export function linkedFiles(ctx) {
  return [
    ...["README.md", "AGENTS.md", "CONTRIBUTING.md", "MAINTAINERS.md"],
    ...["docs/design/src", "docs/design/vips", "docs/design/generated", "docs/user/src", "docs/maintainers"].flatMap(directory => ctx.list(directory, ".md")),
    "docs/user/inventory.md",
    "docs/user/llms-essentials.md",
    "packages/compiler/skills/vibelang/SKILL.md"
  ].filter(ctx.exists)
}

function checkLinks(ctx) {
  const problems = []
  for (const path of linkedFiles(ctx)) {
    const text = ctx.read(path).replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1/gm, "").replace(/`[^`\n]+`/g, "")
    // A destination is `<…>`, which may hold spaces, or a run of non-space
    // characters; a title may follow it.
    const title = `(?:[ \\t]+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^)\\n]*\\)))?`
    // A bare destination may hold balanced parentheses, as in `setup(old).md`.
    const bare = "((?:[^()\\s<]|\\((?:[^()\\s]|\\([^()\\s]*\\))*\\))(?:[^()\\s]|\\((?:[^()\\s]|\\([^()\\s]*\\))*\\))*)"
    const inline = [...text.matchAll(new RegExp(`\\]\\((?:<([^<>\\n]*)>|${bare})${title}[ \\t]*\\)`, "g"))]
    // Reference definitions: `[label]: destination "title"`.
    const definitions = [...text.matchAll(new RegExp(`^ {0,3}\\[[^\\]\\n]+\\]:[ \\t]*(?:<([^<>\\n]*)>|(\\S+))${title}[ \\t]*$`, "gm"))]
    for (const match of [...inline, ...definitions]) {
      const raw = (match[1] ?? match[2]).split("#")[0]
      if (raw === "") continue
      if (/^(?:[a-z][a-z+.-]*:|\/|#)/i.test(raw)) continue
      const target = normalize(join(dirname(path), decodeURIComponent(raw)))
      if (target.startsWith("..")) { problems.push(`${path}: link ${raw} leaves the repository`); continue }
      if (!ctx.exists(target)) problems.push(`${path}: broken relative link ${raw}`)
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// Links into the published site, and the skill's page paths

// The site build produces these files in site/scripts/check-core-docs.mjs. SKILL.md is
// the compiler package's skill, published unchanged; it is a file, not a page copy.
// Each is one exact address: `llms.txt.md` and `SKILL.md.md` name nothing.
const buildArtifacts = new Set(["llms.txt", "llms-full.txt", "SKILL.md"])

const sitePage = (ctx, path) => path === "" ||
  [".mdx", ".md", "/index.mdx"].some(suffix => ctx.exists(`site/src/pages/${path}${suffix}`)) || ctx.exists(`site/public/${path}`)

function checkSiteUrls(ctx) {
  const pages = [
    "README.md", "CONTRIBUTING.md", "docs/user/llms-essentials.md", "packages/compiler/skills/vibelang/SKILL.md",
    ...ctx.list("packages", "README.md").filter(path => /^packages\/[^/]+\/README\.md$/.test(path)),
    ...ctx.list("docs/user/src", ".md"), ...ctx.list("docs/design/src", ".md")
  ].filter(ctx.exists)
  const problems = []
  for (const path of pages) {
    for (const [, raw] of ctx.read(path).matchAll(/https:\/\/vibelang\.sh\/([A-Za-z0-9_./-]*)/g)) {
      const target = raw.replace(/[.]$/, "").replace(/\/$/, "")
      const page = target.replace(/\.md$/, "")
      if (!buildArtifacts.has(target) && !sitePage(ctx, page)) problems.push(`${path}: https://vibelang.sh/${page} names no site page`)
    }
  }
  return problems
}

// SKILL.md's Idioms name pages as `section/page` under https://vibelang.sh/.
function checkSkillPaths(ctx) {
  const skill = "packages/compiler/skills/vibelang/SKILL.md"
  const idioms = ctx.read(skill).split("\n## Idioms\n")[1]
  if (idioms === undefined) return [] // The modular skill has no legacy idioms table.
  return [...idioms.matchAll(/`([a-z0-9-]+\/[a-z0-9-]+)(?:#[a-z0-9-]+)?`/g)]
    .map(match => match[1])
    .filter(page => !ctx.exists(`docs/user/src/${page}.md`))
    .map(page => `${skill}: \`${page}\` names no page docs/user/src/${page}.md`)
}

// ---------------------------------------------------------------------------
// Versions and counts quoted in prose

const versionPages = ctx => [
  "README.md", "docs/user/llms-essentials.md", "packages/compiler/skills/vibelang/SKILL.md",
  ...ctx.list("packages", "README.md").filter(path => /^packages\/[^/]+\/README\.md$/.test(path)),
  ...ctx.list("docs/user/src", ".md").filter(path => path !== notesPath),
  ...ctx.list("docs/design/src", ".md")
].filter(ctx.exists)

/** The compiler's VibeLang version, from the identity every package must match. */
export function currentVersion(ctx) {
  return /const Version = "([^"]+)"/.exec(ctx.read("typescript/tsc/internal/vibelang/identity.go"))[1]
}

function checkVersions(ctx) {
  const version = currentVersion(ctx)
  const names = ["vibelang", "vibelang-runtime", "vibelang-vite", "vibelang-unplugin", "create-vibelang"]
  const pattern = new RegExp(`\\b(?:Vibe|VibeLang|alpha) (\\d+\\.\\d+\\.\\d+)\\b|(?<![\\w@/-])(?:${names.join("|")})@(\\d+\\.\\d+\\.\\d+)\\b`, "g")
  const problems = []
  for (const path of versionPages(ctx)) {
    for (const match of ctx.read(path).matchAll(pattern)) {
      const quoted = match[1] ?? match[2]
      if (quoted !== version) problems.push(`${path}: "${match[0]}" quotes ${quoted}, but this compiler is ${version}`)
    }
  }
  return problems
}

const countClaims = [
  {
    pattern: /\b(\d+) accepted VIPs numbered (\d+) to (\d+)\b/g,
    actual: (ctx, match) => readVips(ctx).filter(vip => vip.status === "accepted" && vip.number >= Number(match[2]) && vip.number <= Number(match[3])).length,
    count: match => Number(match[1])
  },
  {
    pattern: /\bThis pin has (\d+) rules\b/g,
    actual: ctx => Object.keys(JSON.parse(ctx.read("docs/tools/lint-code-assignments.json"))).length,
    count: match => Number(match[1])
  }
]

function checkCounts(ctx) {
  const problems = []
  for (const path of versionPages(ctx)) {
    const text = ctx.read(path)
    for (const claim of countClaims) {
      for (const match of text.matchAll(claim.pattern)) {
        const actual = claim.actual(ctx, match)
        if (claim.count(match) !== actual) problems.push(`${path}: "${match[0]}" is stale; the source of truth says ${actual}`)
      }
    }
  }
  return problems
}

// ---------------------------------------------------------------------------

/** Each check, keyed by the drift it catches. */
export const checks = [
  { id: "vip-pages", drift: "an accepted VIP with no user page, or a stale VIP-to-page table", run: checkVipPages },
  { id: "vip-index", drift: "a VIP missing from, or with another status in, the VIP index", run: checkVipIndex },
  { id: "release-notes", drift: "an accepted VIP the release notes never name", run: checkReleaseNotes },
  { id: "landed-changes", drift: "a change to a shipped area with no pending release note or exemption", run: ctx => checkLanded(ctx, currentVersion(ctx)) },
  { id: "diagnostic-codes", drift: "an EK code the compiler declares with no row that identifies it, or a stale generated code index", run: checkDiagnosticCodes },
  { id: "retired-codes", drift: "a page that still prints a retired EK code", run: checkRetiredCodes },
  { id: "retired-forms", drift: "a page that shows a retired form in inline code, or a retirement diagnostic the retired-forms registry does not cover", run: checkRetiredForms },
  { id: "cli-config", drift: "a compiler command or configuration key no user page shows", run: checkCliAndConfig },
  { id: "readme-install", drift: "a README install command that names a missing flag, script or file", run: checkReadmeInstall },
  { id: "relative-links", drift: "a broken relative link", run: checkLinks },
  { id: "site-urls", drift: "a https://vibelang.sh link to a page the site does not have", run: checkSiteUrls },
  { id: "skill-paths", drift: "a page path in SKILL.md that no longer exists", run: checkSkillPaths },
  { id: "versions", drift: "a stale VibeLang version quoted in prose", run: checkVersions },
  { id: "counts", drift: "a stale count quoted in prose", run: checkCounts }
]

/**
 * Runs the selected checks and returns each one's problems. A problem the
 * baseline's knownDrift lists, with the owner who fixes it, is reported apart;
 * a knownDrift entry that no longer occurs is itself a problem, so the list
 * only shrinks.
 */
export function runChecks(ctx = context(), only = checks.map(check => check.id)) {
  const known = JSON.parse(ctx.read(baselinePath)).knownDrift ?? []
  return checks.filter(check => only.includes(check.id)).map(check => {
    const found = check.run(ctx)
    const listed = known.filter(entry => entry.check === check.id)
    const problems = found.filter(problem => !listed.some(entry => entry.problem === problem))
    for (const entry of listed) {
      if (!found.includes(entry.problem)) problems.push(`${baselinePath}: knownDrift no longer occurs; remove it: ${entry.problem}`)
    }
    return { id: check.id, problems, known: listed.filter(entry => found.includes(entry.problem)) }
  })
}

/**
 * Renders every generated file before writing any, so a refusal (such as the
 * code map's broken markers) leaves each file byte for byte as it was.
 */
export function writeGenerated(ctx, write) {
  const outputs = [[vipTablePath, renderVipTable(ctx)], [codeMapPath, writeCodeMap(ctx)]]
  for (const [path, content] of outputs) write(path, content)
}

const usage = "usage: node docs/tools/docs-freshness.mjs --check [--only id,id] | --write | --acknowledge <area> (--note <file.md> | --exempt \"<reason>\")"

const option = (argv, name) => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined

/** The check IDs --only names, or an error naming the unknown ones. */
export function selectChecks(value) {
  if (value === undefined) return { only: checks.map(check => check.id) }
  const only = value.split(",").filter(Boolean)
  const unknown = only.filter(id => !checks.some(check => check.id === id))
  if (only.length === 0 || unknown.length) return { error: `unknown check ${unknown.join(", ") || "(none)"}; checks: ${checks.map(check => check.id).join(", ")}` }
  return { only }
}

function main(argv) {
  const ctx = context()
  if (argv.includes("--write")) {
    writeGenerated(ctx, (path, content) => writeFileSync(join(repository, path), content))
    return 0
  }
  if (argv.includes("--acknowledge")) {
    writeFileSync(join(repository, ledgerPath), acknowledge(ctx, currentVersion(ctx), option(argv, "--acknowledge"), { note: option(argv, "--note"), exempt: option(argv, "--exempt") }))
    return 0
  }
  if (!argv.includes("--check")) {
    console.error(usage)
    return 2
  }
  const { only, error } = selectChecks(argv.includes("--only") ? option(argv, "--only") ?? "" : undefined)
  if (error) {
    console.error(`docs-freshness: ${error}\n${usage}`)
    return 2
  }
  let failed = 0
  for (const { id, problems, known } of runChecks(ctx, only)) {
    for (const entry of known) console.log(`docs-freshness ${id}: known drift (${entry.owner}): ${entry.problem}`)
    for (const problem of problems) console.error(`docs-freshness ${id}: ${problem}`)
    failed += problems.length
  }
  if (failed) console.error(`docs-freshness: ${failed} problem(s); see docs/user/src/setup/docs-freshness.md`)
  return failed ? 1 : 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) process.exitCode = main(process.argv.slice(2))
