// A VibeLang module of schemas that build on one another declares each
// constant once. A long inferred type refers to an earlier or imported
// constant with typeof instead of repeating its structure, so the sidecar
// grows with the source, not exponentially with the nesting, and a wide union
// no longer passes the length the compiler will serialize (TS7056).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// run-seconds: 300
const root = fileURLToPath(new URL("../../../", import.meta.url))
const binary = process.env.VIBELANG_BINARY || path.join(root, "built/local/tsc")
const modules = process.env.EFFECT_NODE_MODULES || fileURLToPath(new URL("./node_modules", import.meta.url))
fs.mkdirSync(new URL("./out/", import.meta.url), { recursive: true })
const dir = fs.mkdtempSync(fileURLToPath(new URL("./out/value-references-", import.meta.url)))
const depth = 24

const kit = `export interface Leaf<T> { readonly leaf: T }
export interface Struct<F> { readonly fields: F }
export interface Union<M> { readonly members: M }
export declare function leaf<T>(): Leaf<T>
export declare function struct<const F>(fields: F): Struct<F>
export declare function union<const M extends ReadonlyArray<unknown>>(members: M): Union<M>
export type Shape<S> = S extends Leaf<infer T> ? T
  : S extends Struct<infer F> ? { readonly [K in keyof F]: Shape<F[K]> }
  : S extends Union<infer M extends ReadonlyArray<unknown>> ? Shape<M[number]> : never
`
// Each schema holds the three before it, so its structure is about 1.8 times
// the previous one's: 24 of them written out would be over a hundred megabytes.
let wide = `import { leaf, struct, union } from "./kit.ts"
import { Base } from "./base.vibe"
import * as Names from "./base.vibe"
const Hidden = struct({ hidden: leaf<boolean>(), base: Base })
export const S0 = struct({ tag: leaf<"s0">(), a: leaf<string>(), b: leaf<number>(), hidden: Hidden, named: Names.Other })
`
for (let i = 1; i < depth; i++) {
  const fields = [1, 2, 3].filter(k => i - k >= 0).map(k => `f${k}: S${i - k}`).join(", ")
  wide += `export const S${i} = struct({ tag: leaf<"s${i}">(), ${fields} })\n`
}
wide += `export const Wide = union([${Array.from({ length: depth }, (_, i) => "S" + i).join(", ")}])
export const Same = S${depth - 1}
export const Mixed = struct({ hidden: Hidden, base: Base, other: Names.Other, last: S${depth - 1} })
`
const base = `import { leaf, struct } from "./kit.ts"
export const Base = struct({ id: leaf<string>(), size: leaf<number>() })
export const Other = struct({ other: leaf<"other">() })
`
const write = (name, text) => fs.writeFileSync(path.join(dir, name), text)
write("kit.ts", kit)
write("base.vibe", base)
write("wide.vibe", wide)
write("package.json", '{"type":"module","private":true}')
write("tsconfig.json", JSON.stringify({
  compilerOptions: { strict: true, target: "es2022", module: "nodenext", types: [], noEmit: true, allowImportingTsExtensions: true },
  vibe: { effectGlobals: false, effectModules: false },
  files: ["wide.vibe"],
}))

try {
  const run = spawnSync(binary, ["-p", dir, "--pretty", "false"], { encoding: "utf8", timeout: 120000 })
  assert.ifError(run.error)
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.doesNotMatch(run.stdout + run.stderr, /TS7056/)
  const sidecar = fs.readFileSync(path.join(dir, "wide.d.vibe.ts"), "utf8")
  assert.ok(sidecar.length < 64 * 1024, `the sidecar is ${sidecar.length} bytes`)
  assert.doesNotMatch(sidecar, /\bany\b/)
  // An earlier constant, a constant the file does not export, a named import
  // and a member of a namespace import are each referred to by name.
  assert.match(sidecar, /readonly f1: typeof S22;/)
  assert.match(sidecar, /readonly hidden: typeof Hidden;/)
  assert.match(sidecar, /readonly base: typeof Base;/)
  assert.match(sidecar, /readonly other: typeof Names\.Other;/)
  // A constant's own type is written out, never as typeof another constant.
  assert.doesNotMatch(sidecar, /declare const \w+: typeof/)

  // Stock TypeScript reads the same types from the sidecars alone.
  for (const name of ["wide.vibe", "base.vibe"]) fs.rmSync(path.join(dir, name))
  if (process.env.KEEP_SIDECAR) fs.writeFileSync(process.env.KEEP_SIDECAR, sidecar)
  write("good.ts", `import type { Shape } from "./kit.ts"
import { Mixed, S1, S${depth - 1}, Wide } from "./wide.vibe"
export const one: Shape<typeof S1> = { tag: "s1", f1: { tag: "s0", a: "a", b: 1, hidden: { hidden: true, base: { id: "i", size: 1 } }, named: { other: "other" } } }
export const last: Shape<typeof S${depth - 1}>["f1"]["f1"]["tag"] = "s${depth - 3}"
export const member: Shape<typeof Wide>["tag"] = "s${depth - 1}"
export const mixed: Shape<typeof Mixed>["hidden"]["base"]["size"] = 1
export const other: Shape<typeof Mixed>["other"]["other"] = "other"
`)
  write("bad.ts", `import type { Shape } from "./kit.ts"
import { S1 } from "./wide.vibe"
export const one: Shape<typeof S1>["f1"]["hidden"]["base"]["size"] = "not a number"
`)
  write("tsconfig.json", JSON.stringify({
    compilerOptions: { strict: true, target: "es2022", module: "nodenext", types: [], noEmit: true, allowImportingTsExtensions: true, allowArbitraryExtensions: true },
    files: ["good.ts", "bad.ts"],
  }))
  const stock = spawnSync(process.execPath, [path.join(modules, "typescript/bin/tsc"), "-p", dir, "--pretty", "false"], { encoding: "utf8", timeout: 120000 })
  assert.ifError(stock.error)
  const lines = (stock.stdout + stock.stderr).split("\n").filter(line => line.includes("error"))
  assert.equal(lines.length, 1, stock.stdout + stock.stderr)
  assert.match(lines[0], /bad\.ts\(3,14\): error TS2322: Type 'string' is not assignable to type 'number'\./)
  console.log("declared once")
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
