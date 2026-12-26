#!/usr/bin/env node
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isMain } from "../../is-main.mjs"
import { runSuite } from "../lib/harness.mjs"

export function apiIdentityWorkloads() {
  return [40, 200].map(symbols => {
    const lines = []
    for (let i = 0; i < symbols / 2; i++) {
      lines.push(`/** Record ${i} */\nexport interface Rec${i} { readonly id: string; readonly count: number; readonly tag?: "a" | "b" }`)
      lines.push(`/** Compute ${i} */\nexport declare function compute${i}(input: Rec${i}, extra?: number): Promise<ReadonlyArray<Rec${i}>>`)
    }
    const source = lines.join("\n") + "\n"
    return { name: "compareApiIdentity (" + symbols + " exported decls)", symbols, source }
  })
}

if (isMain(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
  const { compareApiIdentity, loadTypeScript } = await import(path.join(root, "scripts/api-identity.mjs"))
  const ts = loadTypeScript([path.join(root, "packages/compiler")])

  const work = mkdtempSync(path.join(os.tmpdir(), "vibelang-api-identity-bench-"))
  try {
    const makePkg = (dir, source) => {
      mkdirSync(path.join(dir, "dist"), { recursive: true })
      writeFileSync(path.join(dir, "package.json"), JSON.stringify({
        name: "@bench/api-surface",
        version: "1.0.0",
        type: "module",
        exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }
      }, null, 2))
      writeFileSync(path.join(dir, "dist/index.d.ts"), source)
      writeFileSync(path.join(dir, "dist/index.js"), "export {}\n")
    }

    const cases = apiIdentityWorkloads()
    await runSuite({
      suite: "api-identity",
      category: "tooling",
      description: "Published declaration identity comparator across " + cases.map(item => item.symbols).join(" and ") + " exported symbols.",
      cases: cases.map(({ name, symbols, source }) => {
        const parsed = ts.createSourceFile("index.d.ts", source, ts.ScriptTarget.Latest)
        const exports = parsed.statements.filter(s => s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
        assert.equal(new Set(exports.map(s => s.name.text)).size, symbols, "unexpected public workload")
        const base = path.join(work, "base-" + symbols)
        const candidate = path.join(work, "candidate-" + symbols)
        makePkg(base, source)
        makePkg(candidate, source)
        return {
          name,
          samples: 5,
          warmup: 1,
          batch: 1,
          fn: () => compareApiIdentity(ts, base, candidate),
          verify: (r) => assert.equal(r.identical, true, JSON.stringify(r))
        }
      })
    })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
