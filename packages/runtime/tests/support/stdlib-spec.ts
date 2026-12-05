// The names the stdlib VIPs specify, read from each VIP's tables, and the
// tests of this package split into named blocks. Used by
// tests/stdlib-spec-coverage.test.ts and tests/support/stdlib-coverage.ts.
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repo = join(import.meta.dir, "..", "..", "..", "..")
export const testsDir = join(import.meta.dir, "..")

export const vips = [
  "0058-capabilities", "0061-std-triggers", "0067-std-sandbox", "0068-std-secrets", "0069-std-eval",
  "0070-std-fuzz", "0071-std-test", "0072-std-observe", "0073-std-patterns"
] as const

const modules = new Set([
  "Capability", "Trigger", "WorkQueue", "Sandbox", "Secrets", "Eval", "Scorer", "Fuzz", "FuzzSimulation", "Test", "Otlp", "Logger"
])

export interface Specified {
  readonly vip: string
  /** As the VIP writes it, without `Experimental.`: `Sandbox.run`, `Panel.run`, `PatternError`. */
  readonly name: string
  /** The runtime module that exports it, and the path inside the module. */
  readonly module: string
  readonly path: ReadonlyArray<string>
}

/**
 * Every name in the first column of a VIP table: a qualified name
 * (`Module.name`, `Pattern.run`) or a bare capitalized one (`PatternError`),
 * but not Effect's own (`Redacted` (Effect)).
 */
export const specified = (): ReadonlyArray<Specified> => {
  const out: Array<Specified> = []
  for (const vip of vips) {
    const text = readFileSync(join(repo, "docs", "design", "vips", `${vip}.md`), "utf8")
    for (const match of text.matchAll(/^\| `(?:Experimental\.)?([A-Z]\w*(?:\.[A-Za-z_]\w*)*)[^`]*`( \(Effect\))?/gm)) {
      const name = match[1]!
      if (match[2] !== undefined || out.some((s) => s.name === name)) continue
      const parts = name.split(".")
      const [module, path] = modules.has(parts[0]!) && parts.length > 1 ? [parts[0]!, parts.slice(1)] : ["Patterns", parts]
      out.push({ vip: vip.slice(0, 4), name, module, path })
    }
  }
  return out
}

export interface Block {
  readonly file: string
  readonly name: string
  /** The test's own source, from its `test(` to the next test. */
  readonly body: string
  /** The file's source above its first test: shared helpers. */
  readonly header: string
}

export const blocks = (): ReadonlyArray<Block> => {
  const out: Array<Block> = []
  const files = readdirSync(testsDir, { recursive: true }).map(String).filter((f) => /\.test\.(ts|mjs)$/.test(f))
  for (const file of files) {
    const text = readFileSync(join(testsDir, file), "utf8")
    const re = /^\s*(?:test|it(?:\.effect)?(?:\.fuzz)?)(?:\.skipIf\([^)]*\))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/gm
    const starts = [...text.matchAll(re)].map((m) => ({ index: m.index!, name: m[2]! }))
    const header = starts.length > 0 ? text.slice(0, starts[0]!.index) : text
    starts.forEach((s, i) => out.push({ file, name: s.name, header, body: text.slice(s.index, starts[i + 1]?.index ?? text.length) }))
  }
  return out
}

/** A pattern that finds `name` used in code. */
export const reference = (name: string): RegExp => new RegExp(`\\b${name.split(".").map((p) => p.replace(/[$]/g, "\\$&")).join("\\.")}\\b`)
