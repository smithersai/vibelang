import { expect, test } from "bun:test"
import type { BunPlugin } from "bun"
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { tmpdir } from "node:os"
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

// A bundler plugin that refuses every Node or Bun built-in, wherever in the
// import graph it is imported.
const builtins = new Set(builtinModules)
const noBuiltins: BunPlugin = {
  name: "no-node-builtins",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      const name = args.path
      if (name.startsWith("node:") || name.startsWith("bun:") || builtins.has(name) || builtins.has(name.split("/")[0]!)) {
        throw new Error(`${args.importer} imports the built-in ${name}`)
      }
      return undefined
    })
  }
}

test("VIP-67, VIP-68 and VIP-72: Sandbox, Secrets, Otlp and Logger bundle for a browser with no Node built-in", async () => {
  for (const file of ["Sandbox.ts", "Secrets.ts", "Otlp.ts", "Logger.ts"]) {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, "..", "src", "experimental", file)],
      target: "browser",
      plugins: [noBuiltins],
      throw: false
    })
    expect([file, built.success, built.logs.map((log) => String(log.message))]).toEqual([file, true, []])
  }
}, 60000)

test("the browser bundle check refuses a module that imports a Node built-in", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vibelang-browser-bundle-"))
  writeFileSync(join(directory, "leaf.ts"), `import "node:fs"\nexport const leaf = 1\n`)
  writeFileSync(join(directory, "entry.ts"), `export { leaf } from "./leaf.ts"\n`)
  const built = await Bun.build({ entrypoints: [join(directory, "entry.ts")], target: "browser", plugins: [noBuiltins], throw: false })
  expect(built.success).toBe(false)
})
