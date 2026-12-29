import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { loadPlugins, transformSource } from "../../packages/compiler/core/index.mjs"
import { predictions } from "../native/release.mjs"

// Share the compiler's TypeScript without installing site dependencies.
async function playground(t) {
  const root = mkdtempSync(join(tmpdir(), "analysis-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const require = createRequire(new URL("../../packages/compiler/package.json", import.meta.url))
  mkdirSync(join(root, "node_modules"))
  symlinkSync(dirname(require.resolve("typescript/package.json")), join(root, "node_modules/typescript"), "junction")
  const source = new URL("../../site/src/components/play/", import.meta.url)
  copyFileSync(new URL("dialect.mjs", source), join(root, "dialect.mjs"))
  copyFileSync(new URL("analyze.ts", source), join(root, "analyze.ts"))
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  const { analyze } = await import(pathToFileURL(join(root, "analyze.ts")).href)
  return { root, analyze: files => analyze({ files, manifests: [], skipped: [] }) }
}

function writePreview(root, config) {
  // Playground.tsx passes the raw dialect.mjs to play/export.ts, which names it
  // dialect/project.mjs beside the generated config in the downloaded archive.
  assert.equal(config.plugins[0].package, "./project.mjs")
  copyFileSync(join(root, "dialect.mjs"), join(root, "project.mjs"))
  const path = join(root, "vibe.config.json")
  writeFileSync(path, JSON.stringify(config))
  return path
}

test("playground roles round-trip across reused names and declaration lookalikes", async t => {
  const { root, analyze } = await playground(t)
  const forms = predictions("Playground")
  const bodies = [
    "{ id: number }", '= "one" | "two"', "= { id: number }", "{ One, Two }", "{}",
    "() { return 1 }", "= (n: number) => n + 1", "= 7"
  ]
  const files = []
  let seed = 1189
  for (let i = 0; i < 128; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const [role, keyword] = forms[i % bodies.length]
    const spelling = role + "::Ticket"
    const prefix = seed & 512 ? "export " : "/* 😀 */ export /* λ */ "
    const source = [
      "// " + spelling, "void " + JSON.stringify(spelling),
      prefix + keyword + " Ticket " + bodies[i % bodies.length],
      "void /" + spelling + "/", "void " + JSON.stringify(spelling.repeat((seed >>> 16) % 11))
    ].join(seed & 1024 ? "\r\n" : "\n")
    files.push({ path: "case-" + i + ".ts", source })
  }
  const report = analyze(files)
  assert.deepEqual(report.skipped, [])
  assert.equal(report.files.length, files.length)
  const config = writePreview(root, report.config)
  const plugins = await loadPlugins(config)
  for (const [i, file] of report.files.entries()) {
    const [role, keyword] = forms[i % bodies.length]
    const original = files[i].source
    assert.equal(file.count, 1)
    assert.equal(file.dialect, original.replace(keyword + " Ticket", role + "::Ticket"))
    assert.equal(file.output, original)
    const result = transformSource(file.path, file.dialect, plugins)
    assert.equal(result.source, original)
    assert.deepEqual(result.diagnostics, [])
  }
})

test("the CLI checks a generated dialect with a late cross-file reference and an isolated syntax error", async t => {
  const { root, analyze } = await playground(t)
  const report = analyze([
    { path: "main.ts", source: 'import type { Item as Row } from "./model.js"\nexport const get = (row: Row) => row.id' },
    { path: "other.ts", source: "export interface Item { different: boolean }" },
    { path: "broken.ts", source: "export type =" },
    { path: "model.ts", source: "// λ\nexport interface Item { id: number }" }
  ])
  assert.equal(report.skipped.length, 1)
  assert.match(report.skipped[0], /broken\.ts/)
  const method = report.concepts.find(item => item.name === "get")
  assert.deepEqual(method.targets, [{ reference: "Row", name: "Item", path: "model.ts", line: 2 }])
  const files = []
  for (const file of report.files) {
    if (file.path === "broken.ts") {
      assert.equal(file.dialect, undefined)
      continue
    }
    writeFileSync(join(root, file.path), file.dialect)
    files.push(file.path)
  }
  writePreview(root, report.config)
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    files, compilerOptions: { strict: true, module: "NodeNext", target: "ES2022", types: [] }
  }))
  const cli = fileURLToPath(new URL("../../packages/compiler/bin/vibelang", import.meta.url))
  execFileSync(process.execPath, [cli, "--noEmit"], { cwd: root, timeout: 60000 })
})
