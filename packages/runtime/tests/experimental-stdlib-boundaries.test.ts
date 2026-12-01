import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// Boundaries the standard-library VIPs state about their own code.
const source = (relative: string) => readFileSync(join(import.meta.dir, "..", "src", "experimental", relative), "utf8")
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1")

test("VIP-71 rule 6: Experimental.Test and its internals read no environment variable", () => {
  for (const file of ["Test.ts", "internal/testHost.ts", "internal/engineConformance.ts", "internal/hostConformance.ts", "internal/record.ts"]) {
    expect([file, /process\.env|Bun\.env|import\.meta\.env/.test(code(source(file)))]).toEqual([file, false])
  }
})

test("VIP-73: the patterns depend on effect alone", () => {
  const dir = join(import.meta.dir, "..", "src", "experimental", "patterns")
  const files = ["../Patterns.ts", ...readdirSync(dir).filter((name) => name.endsWith(".ts"))]
  for (const file of files) {
    const specifiers = [...code(source(join("patterns", file))).matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!)
    const foreign = specifiers.filter((s) => !(s === "effect" || s.startsWith("effect/") || s.startsWith("./") || (file === "../Patterns.ts" && s.startsWith("./patterns/"))))
    expect([file, foreign]).toEqual([file, []])
  }
})

test("VIP-67 and VIP-68: Sandbox and Secrets import no Node built-in, so they bundle for a browser", () => {
  for (const file of ["Sandbox.ts", "internal/sandbox.ts", "internal/sandboxInterpreter.ts", "internal/sandboxProviders.ts", "internal/sandboxConformance.ts", "Secrets.ts", "internal/secrets.ts", "Otlp.ts", "Logger.ts"]) {
    expect([file, /from\s+["'](node:|bun:)/.test(code(source(file)))]).toEqual([file, false])
  }
})
