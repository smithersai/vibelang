#!/usr/bin/env node
// Run against the packed three-plugin consumer with Z3 on PATH.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const [host, consumer] = process.argv.slice(2)
assert.ok(host && consumer, "Usage: node plugin-composition-editor.mjs <host repo> <installed consumer>")
const editor = resolve(consumer, "node_modules/vibelang/core/editor.mjs")
assert.ok(readFileSync(editor).equals(readFileSync(resolve(host, "packages/compiler/core/editor.mjs"))),
  "Editor in installed compiler does not match the host checkout")
const { EditorWorkspace } = await import(pathToFileURL(editor))
const { TextDocument } = createRequire(editor)("vscode-languageserver-textdocument")
const root = mkdtempSync(resolve(consumer, "editor-"))
const ws = new EditorWorkspace([root])
try {
  const write = (name, text) => writeFileSync(join(root, name), text)
  write("package.json", '{"private":true,"type":"module"}')
  write("tsconfig.json", JSON.stringify({ compilerOptions: {
    target: "ES2022", module: "NodeNext", strict: true, skipLibCheck: true
  }, include: ["**/*"] }))
  write("vibe.config.json", '{"plugins":["vibelang-proofs","vibelang-effect","vibelang-smithers"]}')
  const helper = "export function bump(x: number): number { return x + 1 }"
  write("lib.ts", helper)
  write("barrel.ts", 'export { bump as next } from "./lib.js"')
  const app = join(root, "app.vibe"), lib = join(root, "lib.ts")
  const clean = [
    'import { Effect } from "effect"',
    'import { next as step } from "./barrel.js"',
    'export effect function inc(n: number) { const v = try Effect.succeed(n); return step(v) }',
    'export task Bump { effect call(n: number): number { return step(n) } }',
    'export workflow RunBump { effect call(n: number): number { return try Bump(n) } }',
    'theorem exact(x: number) { /* 🧪 */ assert(step(x) === x + 1) }',
    '/* 🧭 */ const observed: number = step(1)'
  ].join("\r\n")
  write("app.vibe", clean)
  let version = 0
  function edit(path, text) {
    const doc = TextDocument.create(pathToFileURL(path).href, "typescript", ++version, text)
    ws.update(doc)
    return doc
  }
  let doc = edit(app, clean)
  const project = await ws.project(app)
  function check(label, proof, typeError = false) {
    const issues = project.diagnostics(app)
    const expected = []
    if (proof) expected.push(["vibelang", 95001, proof])
    if (typeError) expected.push(["typescript", 2322, "observed"])
    assert.deepEqual(issues.map(d => [d.source, d.code, doc.getText(d.range)]), expected,
      label + " " + JSON.stringify(issues))
    if (proof) assert.match(issues[0].message, /vibelang-proofs PROOF_UNPROVEN/)
    for (const [i, [, , span]] of expected.entries()) {
      const start = doc.getText().indexOf(span)
      assert.deepEqual(issues[i].range, { start: doc.positionAt(start), end: doc.positionAt(start + span.length) })
    }
    console.log("PASS", label, JSON.stringify(expected))
  }
  check("clean")
  edit(lib, helper.replace("+", "-"))
  check("unsaved helper through renamed export", "step(x) === x + 1")
  const moved = "// moved\r\n" + clean.replace("= step(1)", '= "bad"')
  doc = edit(app, moved)
  check("shifted proof and TypeScript diagnostics", "step(x) === x + 1", true)
  ws.close(lib)
  check("discard helper change", null, true)
  // The erased theorem has the same width, so generated TypeScript is identical.
  doc = edit(app, moved.replace("x + 1", "x + 2"))
  check("proof-only change", "step(x) === x + 2", true)
  doc = edit(app, moved)
  check("proof-only repair", null, true)
  doc = edit(app, clean)
  check("all repairs unsaved")
} finally {
  ws.reload()
  rmSync(root, { recursive: true, force: true })
}
