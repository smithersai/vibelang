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

export const ledgerPath = "docs/tools/release-note-ledger.json"
const changesDir = "docs/user/changes"
const notesPath = "docs/user/src/setup/release-notes.md"

const compilerDirectories = ["vibelang", "vibelangestree", "vibelangfmt", "vibelangmapper", "vibelangprotocol", "vibelangwasm"]
  .map(name => "typescript/tsc/internal/" + name).concat(["typescript/tsc/cmd/tsc"])

// Tests and fixtures do not ship, and build output (ignored by .gitignore:
// dist/, the compiler's native/ binaries, its dprint plugin, packed
// tarballs) is not a source change. Dot directories and node_modules are
// never listed.
const shipped = path => !/(?:_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|\.tgz)$/.test(path) &&
  !/\/(?:testdata|test|tests|__tests__|fixtures|dist|native)\//.test(path) &&
  path !== "packages/compiler/dprint-plugin.json"

/** Each shipped area: the compiler, every public package and each starter template. */
export function areas(ctx) {
  const result = { compiler: compilerDirectories }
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
 * The digest of an area's shipped files. The release version is replaced by a
 * placeholder, so the version bump of a release is not itself a change.
 */
export function digest(ctx, directories, version) {
  const hash = createHash("sha256")
  const release = new RegExp(`(?<![\\d.])${version.replaceAll(".", "\\.")}(?![\\d.])`, "g")
  for (const path of directories.flatMap(directory => ctx.list(directory, "")).filter(shipped).sort()) {
    hash.update(path + "\n").update(ctx.read(path).replace(release, "<version>")).update("\n")
  }
  return hash.digest("hex").slice(0, 16)
}

const quoteOf = text => text.trim().replace(/\s+/g, " ").slice(0, 60)

/** A recorded note still covers the change while its file is pending or its text is in the release notes. */
const noteStands = (ctx, note, published) => ctx.exists(`${changesDir}/${note.file}`) || published.includes(note.quote)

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
    for (const note of notes) if (!noteStands(ctx, note, published)) problems.push(`${ledgerPath}: ${area} cites ${changesDir}/${note.file}, which is neither pending nor in ${notesPath}`)
  }
  for (const area of Object.keys(ledger.areas ?? {})) if (!current[area]) problems.push(`${ledgerPath}: ${area} is no longer a shipped area; remove it`)
  return problems
}

/** The ledger with one area acknowledged by a pending note or an exemption. */
export function acknowledge(ctx, version, area, { note, exempt }) {
  const directories = areas(ctx)[area]
  if (!directories) throw new Error(`unknown area ${area}; areas: ${Object.keys(areas(ctx)).join(", ")}`)
  if (!note === !exempt) throw new Error("pass exactly one of --note <file.md> or --exempt \"<reason>\"")
  const ledger = JSON.parse(ctx.read(ledgerPath))
  const entry = { digest: digest(ctx, directories, version) }
  if (note) {
    const path = `${changesDir}/${note}`
    if (!ctx.exists(path)) throw new Error(`${path} does not exist; write the note first`)
    entry.notes = [{ file: note, quote: quoteOf(ctx.read(path)) }]
  } else entry.exempt = exempt.trim()
  const next = { ...ledger, areas: { ...ledger.areas, [area]: entry } }
  next.areas = Object.fromEntries(Object.entries(next.areas).sort(([left], [right]) => left < right ? -1 : 1))
  return JSON.stringify(next, null, 2) + "\n"
}
