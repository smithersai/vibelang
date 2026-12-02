#!/usr/bin/env node
// The languages page, vibelang.sh/languages: a registry of languages built with the VibeLang language kit.
//
//   node scripts/languages-docs.mjs --add <path/to/package.json> [--published] [--example]
//   node scripts/languages-docs.mjs --remove <package>
//   node scripts/languages-docs.mjs --refresh
//   node scripts/languages-docs.mjs --write
//   node scripts/languages-docs.mjs --check
//
// (paths are relative to the current directory; `--registry <file>` and `--page <file>` replace the defaults,
// site/languages.json and site/src/pages/languages.mdx.)
//
// The page is fed by the `vibelang` field of a language package's package.json. `--add` reads that file's `name`,
// `version`, `repository` (a string or `{ url, directory }`, normalised to an https web URL) and `vibelang` field,
// validates the field with validateRegistryField (packages/lang/src/registry.mjs, which has no dependencies), takes
// the badge from the health file beside it when `vibelang.health` is a relative path that exists, and inserts or
// replaces the entry in site/languages.json, sorted by package name. `--example` marks an entry that is shown under
// "Example entry" because it is not a real language. `--add` and `--remove` rewrite the page too. Without
// `--published`, ingestion is offline and deterministic: it reads only the given package.json and its health file.
//
// `--published` says the package is on npm at that version, so its package-relative paths link to unpkg. The claim
// is checked: npm must serve `<package>@<version>` with the same `vibelang` field, or nothing is written.
//
// `--refresh` feeds the page from npm (the site build runs it; see build-docs.ts). For each entry that is not an
// example it reads the package.json npm serves as `<package>@latest`; when that has a `vibelang` field, the entry is
// re-ingested from it as published, with the badge from its health file on unpkg. An entry marked published that npm
// does not serve with a `vibelang` field is an error. Unpublished entries that are not on npm are kept as added.
//
// `--write` renders site/src/pages/languages.mdx from site/languages.json; `--check` exits 1 when the committed
// page differs from that rendering or an entry is invalid. The page is a pure function of the registry file.
// site/scripts/languages-markdown.mjs writes the page's Markdown copy and its llms.txt section from the same data.
//
// npm is read over https (registry.npmjs.org and unpkg.com). VIBELANG_LANGUAGES_NPM_FILE names a JSON file of
// `{ "<url>": <body> }` answered instead (any other URL is a 404), for offline rehearsals and tests.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateRegistryField } from '../../packages/lang/src/registry.mjs'
import { convertText } from './docs-markdown.mjs'

const count = (n) => `${n} ${n === 1 ? 'entry' : 'entries'}`
const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const REGISTRY_FILE = path.join(SITE, 'languages.json')
export const PAGE_FILE = path.join(SITE, 'src/pages/languages.mdx')
/** The convert-my-repo issue form (.github/ISSUE_TEMPLATE/convert-my-repo.yml). */
export const CONVERT_FORM = 'https://github.com/smithersai/vibelang/issues/new?template=convert-my-repo.yml'
const HOSTS = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }
const ENTRY_KEYS = ['package', 'version', 'published', 'repository', 'directory', 'vibelang', 'badge', 'example']

const fail = (message) => { throw new Error(message) }
const relative = (v) => typeof v === 'string' && v !== '' && !v.startsWith('/') && !v.includes(':') && !v.split(/[\\/]/).includes('..')
const plainText = (v) => typeof v === 'string' && /^[\w .,:%/+()-]{1,60}$/.test(v)

/** A package.json `repository` (string or `{ url, directory }`) as an https web URL and an optional directory. */
export function readRepository(repository) {
  if (repository === undefined) return {}
  const raw = typeof repository === 'string' ? repository : repository?.url
  if (typeof raw !== 'string' || raw.trim() === '') fail('`repository`: expected a URL string or { url, directory }.')
  const s = raw.trim()
  let host, route
  const short = /^(?:(github|gitlab|bitbucket):)?([\w.-]+\/[\w.-]+)$/.exec(s)
  const scp = /^[\w.-]+@([\w.-]+\.[a-z]{2,}):([^\s]+)$/i.exec(s)
  const full = /^(?:git\+)?(?:https?|git|ssh|git\+ssh):\/\/(?:[^@/\s]+@)?([\w.-]+\.[a-z]{2,})(?::\d+)?\/([^\s?#]+)$/i.exec(s)
  if (short) [host, route] = [HOSTS[short[1] ?? 'github'], short[2]]
  else if (scp) [host, route] = [scp[1], scp[2]]
  else if (full) [host, route] = [full[1], full[2]]
  else fail(`\`repository\`: "${s}" is not a repository URL this page can link to.`)
  route = route.replace(/\/+$/, '').replace(/\.git$/, '')
  if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(route)) fail(`\`repository\`: "${s}" is not a repository URL this page can link to.`)
  const out = { repository: `https://${host.toLowerCase()}/${route}` }
  const directory = typeof repository === 'object' ? repository.directory : undefined
  if (directory !== undefined) {
    const dir = String(directory).replace(/^\.\//, '').replace(/\/+$/, '')
    if (!relative(dir)) fail('`repository.directory`: expected a path inside the repository.')
    out.directory = dir
  }
  return out
}

/** The badge snapshot of a health file's text (`badge.message`, `badge.color`). */
export function readBadge(text, file = 'health file') {
  let report
  try { report = JSON.parse(text) } catch { fail(`${file}: not JSON.`) }
  const badge = report?.badge
  if (!plainText(badge?.message)) fail(`${file}: \`badge.message\` must be short plain text.`)
  if (typeof badge.color !== 'string' || !/^(?:[a-z]+|#[0-9a-f]{3}|#[0-9a-f]{6})$/i.test(badge.color)) fail(`${file}: \`badge.color\` must be a color name or hex color.`)
  return { message: badge.message, color: badge.color }
}

export const NPM_REGISTRY = 'https://registry.npmjs.org'
const canonical = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x))

/** A fetch that answers from a `{ "<url>": <body> }` table (a string body as is, any other value as JSON); else 404. */
export function fetchFromTable(table) {
  return async (url) => {
    const has = Object.hasOwn(table, url)
    const body = !has ? '' : typeof table[url] === 'string' ? table[url] : JSON.stringify(table[url])
    return { status: has ? 200 : 404, ok: has, text: async () => body }
  }
}
const defaultFetch = () => process.env.VIBELANG_LANGUAGES_NPM_FILE ? fetchFromTable(JSON.parse(fs.readFileSync(process.env.VIBELANG_LANGUAGES_NPM_FILE, 'utf8'))) : fetch

async function fetchText(url, fetchImpl) {
  let res
  try { res = await fetchImpl(url) } catch (e) { fail(`could not read ${url}: ${e.message}`) }
  if (res.status === 404) return undefined
  if (!res.ok) fail(`${url} answered ${res.status}`)
  return res.text()
}

/** The package.json npm serves for `name@version` (a version or a dist-tag), or undefined when it has none. */
export async function npmManifest(name, version, fetchImpl = defaultFetch()) {
  const text = await fetchText(`${NPM_REGISTRY}/${name}/${encodeURIComponent(version)}`, fetchImpl)
  if (text === undefined) return undefined
  try { return JSON.parse(text) } catch { fail(`npm's package.json for ${name}@${version} is not JSON`) }
}

/** Problems with an entry's claim to be published: npm must serve that version with the same `vibelang` field. */
export async function publishedProblems(entry, fetchImpl = defaultFetch()) {
  const manifest = await npmManifest(entry.package, entry.version, fetchImpl)
  if (!manifest) return [`\`published\`: npm has no ${entry.package}@${entry.version}; publish it first, or drop --published.`]
  if (canonical(manifest.vibelang) !== canonical(entry.vibelang)) return [`\`published\`: the \`vibelang\` field of ${entry.package}@${entry.version} on npm differs from this package.json.`]
  return []
}

/**
 * The registry fed from npm (see the header). Returns the refreshed registry, the problems that stop it being
 * written, and one note per entry saying what happened to it.
 */
export async function refreshRegistry(registry, fetchImpl = defaultFetch()) {
  const problems = [], notes = []
  const languages = []
  for (const entry of registry.languages) {
    if (entry.example) { languages.push(entry); notes.push(`${entry.package}: example, kept`); continue }
    try {
      const latest = await npmManifest(entry.package, 'latest', fetchImpl)
      if (latest?.vibelang === undefined) {
        if (entry.published) problems.push(`${entry.package}: marked published at ${entry.version}, but npm serves ${latest ? `${latest.version} with no \`vibelang\` field` : 'no such package'}.`)
        else notes.push(`${entry.package}: not on npm with a \`vibelang\` field, kept as added`)
        languages.push(entry)
        continue
      }
      const health = latest.vibelang.health
      const healthText = relative(health) ? await fetchText(resolveLink({ package: latest.name, version: latest.version, published: true }, health), fetchImpl) : undefined
      const repository = latest.repository ?? (entry.repository && { url: entry.repository, directory: entry.directory })
      const refreshed = entryFromPackage({ ...latest, repository }, { published: true, readHealth: () => healthText })
      if (refreshed.package !== entry.package) fail(`npm serves ${refreshed.package} for ${entry.package}`)
      languages.push(refreshed)
      notes.push(`${entry.package}: ${entry.published && entry.version === refreshed.version ? 'refreshed' : 'now'} ${refreshed.version} from npm`)
    } catch (e) {
      problems.push(...e.message.split('\n').map((m) => `${entry.package}: ${m}`))
      languages.push(entry)
    }
  }
  return { registry: { languages: languages.sort(byPackage) }, problems, notes }
}

/**
 * The registry entry for one package.json. `readHealth(path)` returns the text of a file next to the package.json,
 * or undefined when it does not exist. Throws an Error that lists every problem found.
 */
export function entryFromPackage(pkg, { published = false, example = false, readHealth = () => undefined } = {}) {
  const errors = []
  if (typeof pkg?.name !== 'string' || !/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(pkg.name)) errors.push('`name`: expected an npm package name.')
  if (typeof pkg?.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(pkg.version)) errors.push('`version`: expected a semver version.')
  if (pkg?.vibelang === undefined) errors.push('`vibelang`: this package.json has no `vibelang` field.')
  else errors.push(...validateRegistryField(pkg.vibelang).errors)
  if (published && pkg?.private === true) errors.push('`private`: a private package is not on npm; drop --published.')
  let repo = {}
  try { repo = readRepository(pkg?.repository ?? pkg?.vibelang?.repository) } catch (e) { errors.push(e.message) }
  if (errors.length) fail(errors.join('\n'))
  const entry = { package: pkg.name, version: pkg.version, published, ...repo, vibelang: pkg.vibelang }
  const health = pkg.vibelang.health
  if (health !== undefined && relative(health)) {
    const text = readHealth(health)
    if (text !== undefined) entry.badge = readBadge(text, `vibelang.health (${health})`)
  }
  if (example) entry.example = true
  return entry
}

/** Checks a registry file's value; returns its problems (an empty list when it is valid). */
export function registryProblems(registry) {
  if (!registry || !Array.isArray(registry.languages) || Object.keys(registry).join() !== 'languages') return ['expected { "languages": [entries] }.']
  const problems = []
  const names = registry.languages.map((e) => e?.package)
  registry.languages.forEach((entry, i) => {
    const at = `languages[${i}]${typeof entry?.package === 'string' ? ` (${entry.package})` : ''}`
    if (!entry || typeof entry !== 'object') return problems.push(`${at}: expected an entry.`)
    for (const key of Object.keys(entry)) if (!ENTRY_KEYS.includes(key)) problems.push(`${at}: unknown key \`${key}\`.`)
    if (typeof entry.published !== 'boolean') problems.push(`${at}: \`published\` must be true or false.`)
    if (entry.example !== undefined && entry.example !== true) problems.push(`${at}: \`example\` is true or absent.`)
    if (entry.repository !== undefined && !/^https:\/\/[\w.-]+\/[\w./-]+$/.test(entry.repository)) problems.push(`${at}: \`repository\` must be an https web URL.`)
    if (entry.directory !== undefined && !relative(entry.directory)) problems.push(`${at}: \`directory\` must be a relative path.`)
    if (entry.directory !== undefined && entry.repository === undefined) problems.push(`${at}: \`directory\` needs \`repository\`.`)
    if (entry.badge !== undefined) { try { readBadge(JSON.stringify({ badge: entry.badge }), at) } catch (e) { problems.push(e.message) } }
    try { entryFromPackage({ name: entry.package, version: entry.version, vibelang: entry.vibelang }) } catch (e) { problems.push(...e.message.split('\n').map((m) => `${at}: ${m}`)) }
  })
  if (names.some((n, i) => i > 0 && !(String(names[i - 1]) < String(n)))) problems.push('languages: entries must be sorted by package name, each once.')
  return problems
}

const byPackage = (a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0)

/** Inserts or replaces an entry, keeping the list sorted by package name. */
export function addEntry(registry, entry) {
  const languages = registry.languages.filter((e) => e.package !== entry.package)
  languages.push(entry)
  return { languages: languages.sort(byPackage) }
}

export function removeEntry(registry, name) {
  if (!registry.languages.some((e) => e.package === name)) fail(`no entry for ${name}`)
  return { languages: registry.languages.filter((e) => e.package !== name) }
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/')
const packageUrlPart = (name) => name.startsWith('@') ? `@${encodePath(name.slice(1))}` : encodeURIComponent(name)

/**
 * Where a value of the `vibelang` field links: an https value as is; a package-relative path to unpkg when the
 * package is published, else to the repository's blob URL, else nowhere (`href: null`, shown as code).
 */
export function resolveLink(entry, value) {
  if (typeof value !== 'string') return null
  if (value.startsWith('https://')) return value
  if (entry.published) return `https://unpkg.com/${packageUrlPart(entry.package)}@${encodeURIComponent(entry.version)}/${encodePath(value)}`
  if (entry.repository) return `${entry.repository}/blob/HEAD/${entry.directory ? `${encodePath(entry.directory)}/` : ''}${encodePath(value)}`
  return null
}

/** Every linkable value of an entry with the link it resolves to (`null` when it is shown as code). */
export function entryLinks(entry) {
  const f = entry.vibelang
  const values = { skill: f.skill, explainer: f.explainer, playground: f.playground, 'grammar.lark': f.grammar?.lark, 'grammar.treeSitter': f.grammar?.treeSitter, 'grammar.textmate': f.grammar?.textmate, health: f.health, 'mcp.url': f.mcp?.url }
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => [k, { value: v, href: resolveLink(entry, v) }]))
}

const code = (s) => {
  if (/[`\n\r]/.test(s)) fail(`cannot show ${JSON.stringify(s)} as code`)
  return `\`${s.replace(/\|/g, '\\|')}\``
}
const linkTo = (label, href) => `[${label}](${href})`
/**
 * True when a value links to an HTML file's source in a repository (an unpublished entry): a repository host shows
 * the markup there, not the page, so the page says "source" beside the link.
 */
export function linksToSource(entry, value) {
  return typeof value === 'string' && /\.html?$/i.test(value) && !entry.published && resolveLink(entry, value)?.startsWith(`${entry.repository}/blob/`) === true
}
function cell(entry, value, label) {
  if (value === undefined) return 'none'
  const href = resolveLink(entry, value)
  if (href === null) return code(value)
  return linkTo(value.startsWith('https://') ? label ?? new URL(value).host : code(value), href) + (linksToSource(entry, value) ? ' (source)' : '')
}
function languageCell(entry) {
  const name = entry.vibelang.name
  const home = entry.published ? `https://www.npmjs.com/package/${packageUrlPart(entry.package)}/v/${encodeURIComponent(entry.version)}` : entry.repository
  return `${home ? linkTo(name, home) : name} ${entry.version}`
}
function mcpCell(entry) {
  const mcp = entry.vibelang.mcp ?? {}
  const parts = [mcp.command && code(mcp.command), mcp.url && linkTo(new URL(mcp.url).host, mcp.url)].filter(Boolean)
  return parts.length ? parts.join(', ') : 'none'
}
function healthCell(entry) {
  const health = entry.vibelang.health
  if (!entry.badge) return health === undefined ? 'none' : `${cell(entry, health)} (no snapshot)`
  const text = `health: ${entry.badge.message}`
  const href = resolveLink(entry, health)
  return href ? linkTo(text, href) : text
}

function table(entries) {
  return [
    '| Language | Extension | Skill | Playground | MCP | Explainer | Health |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...entries.map((e) => `| ${[languageCell(e), code(e.vibelang.extension), cell(e, e.vibelang.skill), cell(e, e.vibelang.playground, 'playground'), mcpCell(e), cell(e, e.vibelang.explainer), healthCell(e)].join(' | ')} |`),
  ]
}

function details(entry) {
  const f = entry.vibelang
  const grammar = [['Lark', f.grammar?.lark], ['tree-sitter', f.grammar?.treeSitter], ['TextMate', f.grammar?.textmate]].filter(([, v]) => v !== undefined)
  return [
    `### ${entry.package}`,
    '',
    `- Package: ${code(entry.package)} ${entry.version}, ${entry.published ? `${linkTo('published on npm', `https://www.npmjs.com/package/${packageUrlPart(entry.package)}/v/${encodeURIComponent(entry.version)}`)}` : 'not published on npm'}`,
    `- Repository: ${entry.repository ? linkTo(entry.repository.replace(/^https:\/\//, ''), entry.repository) + (entry.directory ? `, directory ${code(entry.directory)}` : '') : 'not given'}`,
    `- Definition: ${code(f.definition)}, compiled to ${code(f.language)} (hash ${code(f.hash)})`,
    `- Compiler: ${code(f.compiler)}`,
    `- Grammars: ${grammar.length ? grammar.map(([label, v]) => `${label} ${cell(entry, v)}`).join(', ') : 'none declared'}`,
    '',
  ]
}

function section(entries) {
  return [...table(entries), '', ...entries.flatMap(details)]
}

export const TITLE = 'Languages'
export const DESCRIPTION = 'Languages built with the VibeLang language kit, read from the vibelang field of each package.json: file extension, agent skill, playground, MCP server, explainer and health.'

/** The page body as Markdown (no front matter). The .mdx page and the published .md copy are both made from it. */
export function renderLanguagesMarkdown(registry) {
  const problems = registryProblems(registry)
  if (problems.length) fail(`languages.json is invalid:\n${problems.join('\n')}`)
  const listed = registry.languages.filter((e) => !e.example)
  const examples = registry.languages.filter((e) => e.example)
  return [
    `# ${TITLE}`,
    '',
    'A language built with the VibeLang language kit describes itself in the `vibelang` field of its package.json: its name, file extension, definition and the files the kit generated for it. This page is read from that field. Each language links its agent skill, its playground, its MCP server, its explainer page and its health report.',
    '',
    '## Listed languages',
    '',
    ...(listed.length ? section(listed) : ['No language is listed yet. The example entry below shows what a listing contains.', '']),
    '## Convert my repo',
    '',
    `To turn an existing repository into a language, open a [convert-my-repo request](${CONVERT_FORM}) with the repository, what the language should make easy, one slice to port first and the command that runs its tests. A durable conversion flow drafts the ontology, scaffolds the language package and ports that slice; the result comes back as a pull request for review.`,
    '',
    '## How entries are read',
    '',
    'An entry is added from a package.json with `node site/scripts/languages-docs.mjs --add <package.json>` in this repository; the page is generated from `site/languages.json`. A path in the `vibelang` field is relative to the package. It links to the file on unpkg when the package is published at that version, otherwise to the file in its repository, otherwise it is shown as a path. An HTML file in a repository links to its source, marked (source); it opens as a page once the package is published. An https value links as written. An entry marked published was checked against npm when it was added, and the site build refreshes each entry from the version npm serves. The health column is the badge from the health report when the entry was added or refreshed.',
    '',
    ...(examples.length ? [
      '## Example entry',
      '',
      `This entry is the language kit's test fixture. It is not a published language; it shows what a listing contains.${examples.every((e) => !e.published && !e.repository) ? ' Its files are shown as paths: the fixture is neither published nor in a repository with its generated files, so there is nothing to link to.' : ''}`,
      '',
      ...section(examples),
    ] : []),
  ].join('\n').replace(/\n+$/, '\n')
}

/** The .mdx page: front matter plus the body with MDX's syntax characters escaped outside code. */
export function renderLanguagesPage(registry) {
  const body = renderLanguagesMarkdown(registry).split('\n').map((line) => convertText(line, 'languages.mdx', (href) => href)).join('\n')
  return `---\ntitle: ${JSON.stringify(TITLE)}\ndescription: ${JSON.stringify(DESCRIPTION)}\n---\n\n${body}`
}

export const readRegistry = (file = REGISTRY_FILE) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { languages: [] }
export const serializeRegistry = (registry) => `${JSON.stringify(registry, null, 2)}\n`

async function main(argv) {
  const flag = (name) => argv.includes(name)
  const value = (name) => {
    const i = argv.indexOf(name)
    if (i < 0) return undefined
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) fail(`${name} needs a value`)
    return argv[i + 1]
  }
  const registryFile = path.resolve(value('--registry') ?? REGISTRY_FILE)
  const pageFile = path.resolve(value('--page') ?? PAGE_FILE)
  const actions = ['--add', '--remove', '--refresh', '--write', '--check'].filter(flag)
  if (actions.length !== 1) {
    console.error('usage: node scripts/languages-docs.mjs --add <package.json> [--published] [--example] | --remove <package> | --refresh | --write | --check  [--registry <file>] [--page <file>]')
    return 2
  }
  let registry = readRegistry(registryFile)
  if (flag('--check')) {
    const problems = registryProblems(registry)
    if (problems.length) {
      for (const p of problems) console.error(`languages-docs: ${p}`)
      return 1
    }
    const expected = renderLanguagesPage(registry)
    const actual = fs.existsSync(pageFile) ? fs.readFileSync(pageFile, 'utf8') : ''
    if (actual !== expected) {
      console.error(`languages-docs: ${path.relative(process.cwd(), pageFile) || pageFile} is stale; run node site/scripts/languages-docs.mjs --write`)
      return 1
    }
    console.log(`languages-docs: languages.mdx is current (${count(registry.languages.length)})`)
    return 0
  }
  if (flag('--add')) {
    const pkgFile = path.resolve(value('--add'))
    const dir = path.dirname(pkgFile)
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
    const readHealth = (rel) => { const f = path.join(dir, rel); return fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f, 'utf8') : undefined }
    const entry = entryFromPackage(pkg, { published: flag('--published'), example: flag('--example'), readHealth })
    if (entry.published) {
      const problems = await publishedProblems(entry)
      if (problems.length) fail(problems.join('\n'))
    }
    registry = addEntry(registry, entry)
    console.log(`languages-docs: added ${entry.package} ${entry.version}${entry.published ? ' (published)' : ''}${entry.example ? ' (example)' : ''}`)
  } else if (flag('--refresh')) {
    const refreshed = await refreshRegistry(registry)
    for (const note of refreshed.notes) console.log(`languages-docs: ${note}`)
    if (refreshed.problems.length) fail(refreshed.problems.join('\n'))
    registry = refreshed.registry
  } else if (flag('--remove')) {
    const name = value('--remove')
    registry = removeEntry(registry, name)
    console.log(`languages-docs: removed ${name}`)
  }
  const page = renderLanguagesPage(registry)
  if (!flag('--write')) {
    fs.mkdirSync(path.dirname(registryFile), { recursive: true })
    fs.writeFileSync(registryFile, serializeRegistry(registry))
  }
  fs.mkdirSync(path.dirname(pageFile), { recursive: true })
  fs.writeFileSync(pageFile, page)
  if (flag('--write')) console.log(`languages-docs: wrote languages.mdx (${count(registry.languages.length)})`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    for (const line of String(error.message).split('\n')) console.error(`languages-docs: ${line}`)
    process.exitCode = 1
  }
}
