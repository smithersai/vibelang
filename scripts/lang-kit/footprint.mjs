// Source bytes of the language-kit packages (and the contentMapper's lang-lower, lang-dag and lang-mapper), measured the way .agents/uphill/metrics/footprint.ts measures
// pkg-source-bytes: every .ts, .tsx, .mjs and .js file under the package, skipping node_modules, dist, native,
// testdata and dot-directories, and skipping any path containing ".test.", "/test/" or "/tests/" (design 3, item 5).
//
//   node scripts/lang-kit/footprint.mjs [--json] [--limit <package>=<bytes>]...
// Exits 1 when a package is over 40,000 bytes (or over a given --limit).
import { existsSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const KIT_PACKAGES = ["lang-syntax", "lang", "lang-dsl", "lang-compose", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]
/** The contentMapper's packages: held to the same limit, but not kit packages (no index.d.mts for dts-check). */
export const MAPPER_PACKAGES = ["lang-lower", "lang-dag", "lang-mapper"]
export const LIMIT = 40_000
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ["node_modules", "dist", "native", "testdata"].includes(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if ([".ts", ".tsx", ".mjs", ".js"].some((ext) => entry.name.endsWith(ext))) out.push(relative(ROOT, full).split("\\").join("/"))
  }
  return out
}

/** { package -> { bytes, files } } for the kit packages. */
export function measureFootprint(root = ROOT) {
  return Object.fromEntries([...KIT_PACKAGES, ...MAPPER_PACKAGES].map((p) => {
    const files = walk(join(root, "packages", p)).filter((f) => !f.includes(".test.") && !f.includes("/test/") && !f.includes("/tests/"))
    return [`packages/${p}`, { bytes: files.reduce((n, f) => n + statSync(join(root, f)).size, 0), files }]
  }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const limits = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "--limit" ? [a.split("=")] : [])).map(([p, n]) => [`packages/${p.replace(/^packages\//, "")}`, Number(n)]))
  const result = measureFootprint()
  const over = Object.entries(result).filter(([p, r]) => r.bytes > Math.min(LIMIT, limits[p] ?? LIMIT))
  if (args.includes("--json")) console.log(JSON.stringify({ limit: LIMIT, limits, packages: Object.fromEntries(Object.entries(result).map(([p, r]) => [p, r.bytes])), over: over.map(([p]) => p) }, null, 2))
  else {
    for (const [p, r] of Object.entries(result)) console.log(`${p.padEnd(28)} ${String(r.bytes).padStart(6)} bytes  ${r.files.length} files${r.bytes > Math.min(LIMIT, limits[p] ?? LIMIT) ? "  OVER" : ""}`)
    console.log(over.length ? `footprint: ${over.length} package(s) over the limit` : `footprint: every kit package is at most ${LIMIT} bytes`)
  }
  process.exitCode = over.length ? 1 : 0
}
