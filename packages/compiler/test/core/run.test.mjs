import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const register = new URL("../../core/run-register.mjs", import.meta.url).href
const runner = new URL("../../core/run.mjs", import.meta.url).href
const cli = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-run-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function write(name, source) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  write("package.json", '{"type":"module"}')
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        target: "ES2022",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        outDir: "dist"
      },
      include: ["src"]
    })
  )
  function run(entry, args = [], viaCLI = false) {
    write(
      "cli.mjs",
      `import {runCommand} from ${JSON.stringify(runner)};process.exitCode=await runCommand(process.argv.slice(2));`
    )
    const parameters = viaCLI ? ["cli.mjs", entry, ...args] : ["--import", register, entry, ...args]
    return spawnSync(process.execPath, parameters, { cwd: dir, encoding: "utf8" })
  }
  return { dir, write, run }
}

test("executes plain TypeScript, relative emitted names and mixed module formats", (t) => {
  const { dir, write, run } = project(t)
  write("src/value.cts", "const value: number=5; export = {value,format:typeof __dirname};")
  write("src/vars.d.ts", "declare const __dirname: string; declare const process: {argv:string[]};")
  write("src/reader.mts", 'import x from "./value.cjs";export const get=()=>[x.value,x.format]')
  write(
    "src/index.ts",
    'import {get} from "./reader.mjs";console.log(JSON.stringify([get(),process.argv.slice(2)]));'
  )
  const r = run("src/index.ts", ["--project", "space here"], true)
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), [
    [5, "string"],
    ["--project", "space here"]
  ])
  assert.equal(existsSync(join(dir, "dist")), false)
})

test("register maps stack frames to authored plugin input", (t) => {
  const { write, run } = project(t)
  write("vibe.config.json", '{"plugins":["./extra.mjs"]}')
  write(
    "extra.mjs",
    `export default {name:"shift",forms:["change"],transform({source}){const i=source.indexOf("change value");return {edits:i<0?[]:[{start:i,end:i+12,text:"let\\n value"}]}}}`
  )
  write("src/boom.vibe", 'change value = 1;\nexport function fail(){\n  throw new Error("oh no")\n}\n')
  write("src/index.ts", 'import {fail} from "./boom.vibe.js";fail();')
  const r = run("src/index.ts")
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /boom\.vibe:3:/)
})

test("project-wide plugin diagnostics and disabled syntax prevent entry side effects", (t) => {
  const { write, run } = project(t)
  write("src/index.ts", 'console.log("ENTRY RAN")')
  write("src/bad.vibe", "reject proof")
  const noPlugin = run("src/index.ts")
  assert.notEqual(noPlugin.status, 0)
  assert.match(noPlugin.stderr, /bad\.vibe\(1,/)
  assert.equal(noPlugin.stdout, "")
  write("vibe.config.json", '{"plugins":["./guard.mjs"]}')
  write(
    "guard.mjs",
    `export default {name:"guard",forms:["proof"],transform({source}){return {edits:source.includes("reject proof")?[{start:0,end:12,text:"export {}"}]:[]}},checkProject({sources}){return [...sources].filter(([,s])=>s.startsWith("reject proof")).map(([fileName])=>({fileName,start:0,length:6,message:"unproved obligation"}))}}`
  )
  const r = run("src/index.ts")
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /bad\.vibe\(1,1\).*unproved obligation/)
  assert.equal(r.stdout, "")
})

test("register resolves a separately configured project imported by a JS entry", (t) => {
  const { dir, write, run } = project(t)
  rmSync(join(dir, "tsconfig.json"))
  write("main.mjs", 'import {n} from "./library/value.vibe.js";console.log(n)')
  write("library/tsconfig.json", '{"compilerOptions":{"module":"NodeNext","strict":true},"include":["*"]}')
  write("library/vibe.config.json", '{"plugins":["./number.mjs"]}')
  write(
    "library/number.mjs",
    'await Promise.resolve();export default {name:"number",forms:["forty two"],transform({source}){const start=source.indexOf("forty two");return {edits:start<0?[]:[{start,end:start+9,text:"42"}]}}}'
  )
  write("library/value.vibe", "export const n = forty two")
  const r = run("main.mjs")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "42")
})

test(
  "run forwards termination to the child and preserves its exit status",
  { skip: process.platform === "win32", timeout: 15000 },
  async (t) => {
    const { dir, write } = project(t)
    write("src/keepalive.ts", "export {}")
    write(
      "entry.mjs",
      'process.once("SIGTERM",()=>process.exit(42));console.log("ready");setInterval(()=>{},1000);'
    )
    write(
      "cli.mjs",
      `import {runCommand} from ${JSON.stringify(runner)};process.exitCode=await runCommand(process.argv.slice(2));`
    )
    const child = spawn(process.execPath, ["cli.mjs", "entry.mjs"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"]
    })
    try {
      const exited = new Promise((done, fail) => {
        child.on("exit", (code, signal) => done({ code, signal }))
        child.on("error", fail)
      })
      const ready = new Promise((done) => child.stdout.once("data", (data) => done(data.toString().trim())))
      assert.equal(await Promise.race([ready, exited]), "ready")
      child.kill("SIGTERM")
      assert.deepEqual(await exited, { code: 42, signal: null })
    } finally {
      child.kill()
    }
  }
)

test("checked sources win over stale JS including package imports and physical .vibe.ts", (t) => {
  const { write, run } = project(t)
  write("tsconfig.json", JSON.stringify({ compilerOptions: { rootDir: ".", outDir: "dist", module: "NodeNext" }, include: ["src"] }))
  write("package.json", JSON.stringify({ type: "module", imports: { "#lib": "./dist/src/lib.js" } }))
  write("src/lib.ts", "export const n = 42")
  write("src/value.vibe.ts", "export const v = 12")
  write("src/number.vibe", "export const x = 7")
  write("src/index.ts", 'import {n} from "#lib"; import {v} from "./value.vibe.js"; import {x} from "./number.vibe.js"; console.log(n,v,x)')
  for (const viaCLI of [false, true]) {
    if (viaCLI) {
      write("dist/src/lib.js", "export const n = 0")
      write("src/value.vibe.js", "export const v = 0")
      write("src/number.vibe.js", "export const x = 0")
    }
    const r = run("src/index.ts", [], viaCLI)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), "42 12 7")
  }
})

test("a type-only edge cannot bypass a sibling project validator", (t) => {
  const { write, run } = project(t)
  write("src/tsconfig.json", JSON.stringify({ compilerOptions: { rootDir: "..", module: "NodeNext" } }))
  write("lib/tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext" } }))
  write("lib/vibe.config.json", '{"plugins":["./guard.mjs"]}')
  write("lib/guard.mjs", `export default {name:"guard",forms:[],transform(){return {edits:[]}},
    checkProject({sources}) { return [...sources].map(([fileName])=>({fileName,start:0,length:1,message:"blocked sibling"})) }}`)
  write("lib/mod.ts", "export type N = number; export const n = 42")
  write("src/index.ts", 'import type {N} from "../lib/mod.js"; const path = "../lib/mod.js"; console.log((await import(path)).n)')
  const r = run("src/index.ts")
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /blocked sibling/)
  assert.equal(r.stdout, "")
})

test("in-memory JS emit tolerates JS inputs and declaration-specific build options", (t) => {
  const { dir, write, run } = project(t)
  for (const options of [{ allowJs: true }, { declaration: true, declarationDir: "types" },
                         { declaration: true, isolatedDeclarations: true }]) {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", noEmit: true, ...options } }))
    write("src/num.js", "export const n = 42")
    write("src/index.ts", options.allowJs ? 'import {n} from "./num.js"; console.log(n)' : 'export const n: number = 42; console.log(n)')
    const r = run("src/index.ts")
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), "42")
    assert.equal(existsSync(join(dir, "types")), false)
    assert.equal(existsSync(join(dir, "src/index.js")), false)
    assert.equal(readFileSync(join(dir, "src/num.js"), "utf8"), "export const n = 42")
  }
})

test("rewritten explicit TS imports execute checked code instead of previous output", (t) => {
  const { write, run } = project(t)
  write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", allowImportingTsExtensions: true, noEmit: true } }))
  write("src/index.ts", 'import {n} from "./lib.ts"; console.log(n)')
  write("src/lib.ts", "export const n = 42")
  write("src/lib.js", "export const n = 21")
  const r = run("src/index.ts")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "42")
})

test("register compiles symlinked projects once and prefers checked sources over stale JS through symlinks", { skip: process.platform === "win32" }, (t) => {
  const { dir, write } = project(t)
  const linkDir = mkdtempSync(join(tmpdir(), "vibe-symlink-"))
  t.after(() => rmSync(linkDir, { recursive: true, force: true }))
  const link = join(linkDir, "linked-app")
  symlinkSync(dir, link)

  write("vibe.config.json", '{"plugins":["./counter.mjs"]}')
  write(
    "counter.mjs",
    `import { appendFileSync } from "node:fs"
    export default {
      name: "counter",
      forms: ["ANSWER"],
      transform({ fileName, source }) {
        appendFileSync(${JSON.stringify(join(dir, "transforms.log"))}, fileName + "\\n")
        const i = source.indexOf("ANSWER")
        return { edits: i < 0 ? [] : [{ start: i, end: i + 6, text: "42" }] }
      }
    }`
  )
  write("src/lib.ts", "export const n: number = ANSWER\n")
  write("src/lib.js", "export const n = 0\n")
  write("src/index.ts", 'import { n } from "./lib.js"; console.log(n)\n')

  const r = spawnSync(process.execPath, ["--import", register, join(link, "src/index.ts")], {
    cwd: link,
    encoding: "utf8"
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "42")
  const logged = readFileSync(join(dir, "transforms.log"), "utf8").trim().split("\n")
  assert.equal(logged.length, 2, "expected single compile pass through symlink, got: " + logged.join(", "))
})

test("register resolves tsconfig paths aliases, #imports with query strings, and vibe run -- separator", (t) => {
  const { write, run } = project(t)
  write("package.json", JSON.stringify({ type: "module", imports: { "#shared": "./dist/src/shared.js" } }))
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        target: "ES2022",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        rootDir: ".",
        outDir: "dist",
        paths: { "@app/*": ["./src/*"] }
      },
      include: ["src"]
    })
  )
  write("src/env.d.ts", "declare const process: { argv: string[] };\n")
  write("src/shared.ts", "export const base = 40\n")
  write("src/helper.ts", "export const delta = 2\n")
  write(
    "src/index.ts",
    'import { base } from "#shared"; import { delta } from "@app/helper.js"; console.log(JSON.stringify([base + delta, process.argv.slice(2)]))\n'
  )
  const r = run("--", ["src/index.ts", "--flag", "ok"], true)
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), [42, ["--flag", "ok"]])
})

// #x and #dep name different modules for import and require. Each program's
// annotations hold TypeScript to the targets that it prints.
function conditionalProject(t, root, programs) {
  const { dir, write, run } = project(t)
  write(root + "package.json", JSON.stringify({ type: "module", imports: {
    "#x": { import: "./dist/esm.mjs", require: "./dist/cjs.cjs" },
    "#dep": { import: "dep", require: "./dist/cjs.cjs" }
  } }))
  write(root + "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "NodeNext", target: "ES2022", strict: true, types: [], rootDir: "src", outDir: "dist" },
    include: ["src"]
  }))
  write(root + "node_modules/dep/package.json", '{"name":"dep","type":"module","exports":"./index.js"}')
  write(root + "node_modules/dep/index.js", 'export const v = "dep"')
  write(root + "node_modules/dep/index.d.ts", 'export declare const v: "dep"')
  write(root + "src/env.d.ts", 'interface ImportMeta { url: string }\ndeclare module "node:module" { export function createRequire(url: string): (id: string) => { v: unknown } }')
  write(root + "src/esm.mts", 'export const v = "esm" as const; export type N = number')
  write(root + "src/cjs.cts", 'export const v = "cjs" as const; export type N = number')
  for (const [name, source] of programs) write(root + "src/" + name, source)
  return { dir, write, run }
}

// The project's own build is the reference for what each program should load.
function assertRunsLikeBuild(t, programs) {
  const { dir, run } = conditionalProject(t, "", programs)
  const matches = (name, expected, r) => {
    assert.equal(r.status, 0, name + ": " + r.stderr)
    assert.equal(r.stdout.trim(), expected, name)
  }
  for (const [name, , expected] of programs) matches(name, expected, run("src/" + name))
  const node = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" })
  const build = node(cli, "-p", ".")
  assert.equal(build.status, 0, build.stdout + build.stderr)
  for (const [name, , expected] of programs) matches("built " + name, expected, node("dist/" + name.replace(/ts$/, "js")))
}

test("import and require of one specifier each run the module TypeScript checked", (t) => {
  assertRunsLikeBuild(t, [
    ["import-first.mts", 'import {v} from "#x"; import r = require("#x"); const e: "esm" = v; const c: "cjs" = r.v; console.log(e, c)', "esm cjs"],
    ["require-first.mts", 'import r = require("#x"); import {v} from "#x"; const e: "esm" = v; const c: "cjs" = r.v; console.log(e, c)', "esm cjs"],
    ["dynamic.cts", 'import r = require("#x"); const c: "cjs" = r.v; import("#x").then((m) => { const e: "esm" = m.v; console.log(e, c) })', "esm cjs"],
    ["type-only.mts", 'import {v} from "#x"; import type {N} from "#x" with {"resolution-mode": "require"}; const e: "esm" = v; const n: N = 1; console.log(e, n)', "esm 1"],
    ["package.mts", 'import {v} from "#dep"; import r = require("#dep"); const e: "dep" = v; const c: "cjs" = r.v; console.log(e, c)', "dep cjs"]
  ])
})

test("register executes CommonJS projects with extensionless relative imports", (t) => {
  const { write, run } = project(t)
  write("package.json", '{"type":"commonjs"}')
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        target: "ES2022",
        strict: true,
        skipLibCheck: true,
        noEmit: true
      },
      include: ["src"]
    })
  )
  write("src/math.ts", "export function add(a: number, b: number): number { return a + b }\n")
  write("src/math.js", 'throw new Error("stale CommonJS build")\n')
  write("src/index.ts", 'import { add } from "./math"; console.log(add(20, 22))\n')
  const r = run("src/index.ts")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "42")
})
