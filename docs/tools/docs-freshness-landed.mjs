// Docs freshness: every landed change to what users install has a release note
// or an explicit exemption (docs-freshness.mjs runs this as `landed-changes`).
//
// Without history, a change is visible as a change in content: the ledger
// docs/tools/release-note-ledger.json records a digest of each shipped area
// with the pending notes (docs/user/changes/) or the exemption that covers
// it. Any change to an area's shipped files, including a second fix to a
// feature an older release already documents, changes its digest, and the
// check fails until the change is acknowledged:
//
//   node docs/tools/docs-freshness.mjs --acknowledge <area> --note <file.md>
//   node docs/tools/docs-freshness.mjs --acknowledge <area> --exempt "<reason>"
import { createHash } from "node:crypto"
import { parseChange } from "./release-changes.mjs"

export const ledgerPath = "docs/tools/release-note-ledger.json"
const changesDir = "docs/user/changes"
const notesPath = "docs/user/src/setup/release-notes.md"

// The compiler ships every non-test source of the Go module, as the native
// build's file group in typescript/tsc/PACKAGE.ts lists them: a change to
// configuration parsing (internal/tsoptions) or the checker is as visible as
// one in internal/vibelang. The fuzz oracle and the mapper's form decision
// snapshots are excluded there too; PACKAGE.ts is the build file itself.
const compilerSources = [
  "typescript/tsc",
  "!typescript/tsc/internal/vibelangfuzz/",
  "!typescript/tsc/internal/vibelangmapper/forms_decisions.txt",
  "!typescript/tsc/internal/vibelangmapper/forms_decisions_approved.txt",
  "!typescript/tsc/PACKAGE.ts"
]

// Tests and fixtures do not ship, and build output (ignored by .gitignore:
// dist/, the compiler's native/ binaries, its dprint plugin, packed
// tarballs) is not a source change. Dot directories and node_modules are
// never listed.
const shipped = path => !/(?:_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|\.tgz)$/.test(path) &&
  !/\/(?:testdata|test|tests|__tests__|fixtures|dist|native)\//.test(path) &&
  path !== "packages/compiler/dprint-plugin.json"

/** Each shipped area: the compiler, every public package and each starter template. */
export function areas(ctx) {
  const result = { compiler: compilerSources }
  for (const path of ctx.list("packages", "package.json").filter(path => /^packages\/[^/]+\/package\.json$/.test(path))) {
    const manifest = JSON.parse(ctx.read(path))
    if (!manifest.private) result["package:" + manifest.name] = [path.slice(0, -"/package.json".length)]
  }
  for (const path of ctx.list("templates", "package.json").filter(path => /^templates\/[^/]+\/package\.json$/.test(path))) {
    result["template:" + path.split("/")[1]] = [path.slice(0, -"/package.json".length)]
  }
  return result
}

/**
 * The digest of an area's shipped files: those under each listed directory
 * except paths starting with a `!`-prefixed entry. The release version is replaced by a
 * placeholder, so the version bump of a release is not itself a change.
 */
export function digest(ctx, sources, version) {
  const hash = createHash("sha256")
  const release = new RegExp(`(?<![\\d.])${version.replaceAll(".", "\\.")}(?![\\d.])`, "g")
  const excluded = sources.filter(source => source.startsWith("!")).map(source => source.slice(1))
  const files = sources.filter(source => !source.startsWith("!")).flatMap(directory => ctx.list(directory, ""))
  for (const path of files.filter(path => shipped(path) && !excluded.some(prefix => path.startsWith(prefix))).sort()) {
    hash.update(path + "\n").update(ctx.read(path).replace(release, "<version>")).update("\n")
  }
  return hash.digest("hex").slice(0, 16)
}

const quoteOf = text => text.trim().replace(/\s+/g, " ").slice(0, 60)

/** Why `file` is not a pending release note, or undefined when it is one: a nonempty entry parseChange accepts. */
function pendingNoteProblem(ctx, file) {
  const path = `${changesDir}/${file}`
  if (typeof file !== "string" || !ctx.exists(path)) return `${path} does not exist; write the note first`
  try {
    parseChange(file, ctx.read(path))
  } catch (error) {
    return error.message
  }
  return undefined
}

/**
 * A recorded note still covers the change while it is a valid pending note,
 * or once a release has folded its nonempty text into the release notes.
 */
const noteStands = (ctx, note, published) => pendingNoteProblem(ctx, note.file) === undefined ||
  (!ctx.exists(`${changesDir}/${note.file}`) && typeof note.quote === "string" && note.quote.trim() !== "" && published.includes(note.quote))

export function checkLanded(ctx, version) {
  const ledger = JSON.parse(ctx.read(ledgerPath))
  const published = ctx.read(notesPath).replace(/\s+/g, " ")
  const problems = []
  const current = areas(ctx)
  for (const [area, directories] of Object.entries(current)) {
    const entry = ledger.areas?.[area]
    const how = `add a note in ${changesDir}/ and run \`node docs/tools/docs-freshness.mjs --acknowledge ${area} --note <file.md>\`, or \`--acknowledge ${area} --exempt "<reason>"\` for a change users cannot observe`
    if (!entry) { problems.push(`${ledgerPath}: shipped area ${area} has no entry; ${how}`); continue }
    if (entry.digest !== digest(ctx, directories, version)) { problems.push(`${area} changed since its last release note or exemption; ${how}`); continue }
    const notes = entry.notes ?? []
    if (notes.length === 0 && !(entry.exempt ?? "").trim()) problems.push(`${ledgerPath}: ${area} names neither a note nor an exemption reason`)
    for (const note of notes) if (!noteStands(ctx, note, published)) problems.push(`${ledgerPath}: ${area} cites ${changesDir}/${note.file}, which is neither pending nor in ${notesPath} (it is not a nonempty pending note: ${pendingNoteProblem(ctx, note.file)})`)
  }
  for (const area of Object.keys(ledger.areas ?? {})) if (!current[area]) problems.push(`${ledgerPath}: ${area} is no longer a shipped area; remove it`)
  return problems
}

/**
 * The ledger with one area acknowledged by a pending note or an exemption. The
 * area's earlier notes stay until a release folds them, so acknowledging a
 * later change never discards coverage for an earlier one.
 */
export function acknowledge(ctx, version, area, { note, exempt }) {
  const directories = areas(ctx)[area]
  if (!directories) throw new Error(`unknown area ${area}; areas: ${Object.keys(areas(ctx)).join(", ")}`)
  if (!note === !exempt) throw new Error("pass exactly one of --note <file.md> or --exempt \"<reason>\"")
  const ledger = JSON.parse(ctx.read(ledgerPath))
  const published = ctx.read(notesPath).replace(/\s+/g, " ")
  const previous = ledger.areas?.[area] ?? {}
  // A note a release has folded (its file gone, its text published) is done.
  const outstanding = (previous.notes ?? []).filter(old => old.file !== note && !(noteStands(ctx, old, published) && !ctx.exists(`${changesDir}/${old.file}`)))
  const entry = { digest: digest(ctx, directories, version) }
  if (note) {
    const problem = pendingNoteProblem(ctx, note)
    if (problem) throw new Error(problem)
    entry.notes = [...outstanding, { file: note, quote: quoteOf(ctx.read(`${changesDir}/${note}`)) }]
  } else {
    if (!exempt.trim()) throw new Error("--exempt needs a reason")
    if (outstanding.length) entry.notes = outstanding
    entry.exempt = exempt.trim()
  }
  const next = { ...ledger, areas: { ...ledger.areas, [area]: entry } }
  next.areas = Object.fromEntries(Object.entries(next.areas).sort(([left], [right]) => left < right ? -1 : 1))
  return JSON.stringify(next, null, 2) + "\n"
}
