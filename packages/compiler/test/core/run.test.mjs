import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { checkProjectTrace } from "./project-oracle.mjs"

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

test("requests the checker cannot see run the target for their own syntax", (t) => {
  assertRunsLikeBuild(t, [
    ["create-require.mts", 'import {v} from "#x"; import {createRequire} from "node:module"; console.log(v, createRequire(import.meta.url)("#x").v)', "esm cjs"],
    ["computed.mts", 'import type {N} from "#x" with {"resolution-mode": "require"}; const n: N = 1; const name: string = "#x"; console.log((await import(name)).v, n)', "esm 1"]
  ])
})

test("a separately configured project keeps its import and require targets apart", (t) => {
  const { dir, write, run } = conditionalProject(t, "library/", [
    ["both.mts", 'import {v} from "#x"; import r = require("#x"); export const values = [v, r.v]']
  ])
  rmSync(join(dir, "tsconfig.json"))
  write("main.mjs", 'import {values} from "./library/src/both.mts"; console.log(...values)')
  const r = run("main.mjs")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "esm cjs")
})

test("createRequire of an imported relative path prefers checked source over stale JS", (t) => {
  const { write, run } = conditionalProject(t, "", [
    ["lib.ts", "export const v = 42"],
    ["index.ts", 'import {v} from "./lib.js"; import {createRequire} from "node:module"; console.log(v, createRequire(import.meta.url)("./lib.js").v)']
  ])
  write("src/lib.js", "export const v = 0")
  const r = run("src/index.ts")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), "42 42")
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

test("an entry outside the build's rootDir or include list still runs checked", (t) => {
  const { dir, write, run } = project(t)
  write("src/value.ts", "export const value: number = 7")
  write("scripts/helper.ts", "export const helper: number = 1")
  write("scripts/plain.js", "export const plain = 2")
  write("scripts/seed.ts", 'import {value} from "../src/value.js"; import {helper} from "./helper.js"; import {plain} from "./plain.js"; console.log(value + helper + plain)')
  write("scripts/bad.ts", 'const value: string = 1; console.log("side effect")')
  for (const [include, options] of [["src", { rootDir: "src" }], ["missing", {}]]) {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", strict: true, allowJs: true, outDir: "dist", noEmitOnError: true, ...options }, include: [include] }))
    const good = run("scripts/seed.ts")
    assert.equal(good.status, 0, good.stderr)
    assert.equal(good.stdout.trim(), "10")
    const bad = run("scripts/bad.ts")
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /scripts\/bad\.ts\(1,7\): error TS2322/)
    assert.equal(bad.stdout, "")
  }
  assert.equal(existsSync(join(dir, "dist")), false)
  // The project's own sources still have to satisfy the layout a build enforces.
  write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", rootDir: "src" }, include: ["src", "scripts/helper.ts"] }))
  assert.match(run("src/value.ts").stderr, /error TS6059/)
})

test("package imports with TypeScript extensions run when the project accepts them", (t) => {
  const { write, run } = project(t)
  const config = (options) => write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", strict: true, noEmitOnError: true, ...options }, include: ["src"] }))
  write("package.json", '{"type":"module","imports":{"#lib/*":"./src/*"}}')
  write("src/value.ts", "export const value: number = 7")
  write("src/index.ts", 'import {value} from "#lib/value.ts"; console.log(value)')
  config({})
  const denied = run("src/index.ts")
  assert.notEqual(denied.status, 0)
  assert.match(denied.stderr, /error TS5097/)
  assert.equal(denied.stdout, "")
  write("src/index.ts", 'import {value} from "./value.ts"; console.log(value)')
  assert.match(run("src/index.ts").stderr, /error TS5097/)
  write("src/index.ts", 'import {value} from "#lib/value.ts"; console.log(value)')
  config({ allowImportingTsExtensions: true, noEmit: true })
  const good = run("src/index.ts")
  assert.equal(good.status, 0, good.stderr)
  assert.equal(good.stdout.trim(), "7")
  // A project that asks for rewriting gets the same error here as in a build.
  config({ rewriteRelativeImportExtensions: true, outDir: "dist", rootDir: "src" })
  assert.match(run("src/index.ts").stderr, /error TS2877/)
})

test("JSX left for another tool only stops an entry that imports it", (t) => {
  const { write, run } = project(t)
  write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "bundler", strict: true, noEmit: true, jsx: "preserve" }, include: ["src"] }))
  write("src/jsx.d.ts", "declare namespace JSX { interface IntrinsicElements { div: {} } }")
  write("src/view.tsx", "export const view = () => <div/>")
  write("src/script.ts", 'console.log("script")')
  write("src/page.ts", 'import {view} from "./view"; console.log("page", view)')
  const script = run("src/script.ts")
  assert.equal(script.status, 0, script.stderr)
  assert.equal(script.stdout.trim(), "script")
  const page = run("src/page.ts")
  assert.notEqual(page.status, 0)
  assert.equal(page.stdout, "")
  assert.match(page.stderr, /view\.tsx must emit Node-compatible JavaScript/)
})

test("a solution-style workspace runs files with the referenced project that includes them", (t) => {
  const { write, run } = project(t)
  const config = (name, paths, include) => write(name, JSON.stringify({ compilerOptions: { composite: true, module: "NodeNext", strict: true, types: [], paths }, include }))
  write("tsconfig.json", '{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./tools"}]}')
  config("tsconfig.app.json", { "@/*": ["./src/*"] }, ["src"])
  config("tools/tsconfig.json", { "~/*": ["./*"] }, ["*.vibe"])
  write("tools/vibe.config.json", '{"plugins":["./token.mjs"]}')
  write("tools/token.mjs", 'export default {name:"token",forms:["TOKEN"],transform({source}){const start=source.indexOf("TOKEN");return {edits:start<0?[]:[{start,end:start+5,text:"42"}]}}}')
  write("tools/value.vibe", "export const value: number = TOKEN")
  write("tools/task.vibe", 'import {value} from "~/value.vibe.js"; console.log(value)')
  write("src/value.ts", "export const value: number = 7")
  write("src/index.ts", 'import {value} from "@/value.js"; console.log(value)')
  write("src/start.mjs", 'await import("./index.ts")')
  for (const [entry, output] of [["src/index.ts", "7"], ["src/start.mjs", "7"], ["tools/task.vibe", "42"]]) {
    const r = run(entry)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), output)
  }
  write("src/index.ts", 'import {value} from "@/value.js"; const label: string = value; console.log("side effect")')
  const bad = run("src/index.ts")
  assert.match(bad.stderr, /src\/index\.ts\(1,41\): error TS2322/)
  assert.equal(bad.stdout, "")
})

// Node cannot open a pseudo-terminal, and only a terminal signals the group.
const python = process.platform !== "win32" && spawnSync("python3", ["-c", "import pty"]).status === 0
test("Ctrl-C reaches a running program once, so its cleanup can finish", { skip: !python && "needs python3 for a pseudo-terminal", timeout: 30000 }, (t) => {
  const { dir, write } = project(t)
  write("src/keepalive.ts", "export {}")
  write("entry.mjs", 'process.once("SIGINT",()=>{console.log("cleaning");setTimeout(()=>{console.log("cleaned");process.exit(7)},300)});console.log("ready");setInterval(()=>{},1000);')
  // Signals that arrive together can merge. Delay the parent's own handler so
  // that a relayed signal always follows the one the terminal delivered.
  write("cli.mjs", `import {runCommand} from ${JSON.stringify(runner)};process.on("SIGINT",()=>{const until=Date.now()+150;while(Date.now()<until);});process.exitCode=await runCommand(process.argv.slice(2));`)
  write("terminal.py", `import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execv(sys.argv[1], sys.argv[1:])
seen, sent = b"", False
while True:
    try: data = os.read(fd, 4096)
    except OSError: break
    if not data: break
    seen += data
    if b"ready" in seen and not sent:
        sent = True
        os.write(fd, b"\\x03")
status = os.waitpid(pid, 0)[1]
sys.stdout.write(seen.decode())
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`)
  const r = spawnSync("python3", ["terminal.py", process.execPath, "cli.mjs", "entry.mjs"], { cwd: dir, encoding: "utf8", timeout: 25000 })
  assert.match(r.stdout, /cleaning\s+cleaned/, r.stdout + r.stderr)
  assert.equal(r.status, 7)
})

test("computed imports and createRequire ignore stale outputs of checked modules", (t) => {
  const { write, run } = project(t)
  write("package.json", JSON.stringify({ type: "module", imports: { "#lib": "./dist/lib.mjs" } }))
  write("tsconfig.json", JSON.stringify({
    compilerOptions: { rootDir: "src", outDir: "dist", module: "NodeNext", target: "ES2022", types: [] },
    include: ["src"]
  }))
  write("src/env.d.ts", 'interface ImportMeta { url: string }\ndeclare module "node:module" { export function createRequire(url: string): (id: string) => any }')
  write("src/value.cts", 'export const n = 42')
  write("src/lib.mts", 'export const n = 7')
  write("src/value.cjs", "exports.n = 0")
  write("dist/lib.mjs", "export const n = 0")
  write("src/other.cjs", "exports.n = 5")
  write("src/index.mts", `import { createRequire } from "node:module"
    const req = createRequire(import.meta.url)
    const specifier: string = "#lib"
    console.log(req("./value.cjs").n, (await import(specifier)).n, req("./other.cjs").n)`)
  for (const viaCLI of [false, true]) {
    const r = run("src/index.mts", [], viaCLI)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), "42 7 5")
  }
})

test("conditional imports use current sources when separate declarations are stale", (t) => {
  const { write, run } = project(t)
  write("package.json", JSON.stringify({ type: "module", imports: {
    "#value": { types: "./types/value.d.ts", default: "./lib/value.js" }
  } }))
  write("tsconfig.json", JSON.stringify({ compilerOptions: {
    module: "NodeNext", target: "ES2022", strict: true, skipLibCheck: true, types: [],
    rootDir: "src", outDir: "lib", declaration: true, declarationDir: "types"
  }, include: ["src"] }))
  write("types/value.d.ts", "export declare const value: number")
  write("lib/value.js", "export const value = 1")
  write("src/value.ts", 'export const value: string = "fresh"')
  write("src/index.ts", 'import { value } from "#value"; const answer: string = value; console.log(answer)')
  const good = run("src/index.ts")
  assert.equal(good.status, 0, good.stderr)
  assert.equal(good.stdout.trim(), "fresh")
  write("src/index.ts", 'import { value } from "#value"; const answer: number = value; console.log(answer)')
  const bad = run("src/index.ts")
  assert.notEqual(bad.status, 0)
  assert.match(bad.stderr, /TS2322/)
})

// #734: change both the first syntax the checker sees and the condition order.
// All emitted files and declaration files deliberately disagree with the source.
test("checked import and require edges remain independent across generated package aliases", async t => {
  const { compileRuntime } = await import("../../core/run-project.mjs")
  const { dir, write, run } = project(t)
  write("tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "NodeNext", target: "ES2022", strict: true, skipLibCheck: true, types: [],
      rootDir: "src", outDir: "dist", declaration: true, declarationDir: "types"
    },
    include: ["src"]
  }))
  write("src/env.d.ts", 'interface ImportMeta { url: string }\ndeclare module "node:module" { export function createRequire(url: string): (id: string) => any }')
  const imports = {}, declarations = [], reads = [], expected = []
  const aliases = Array.from({ length: 16 }, (_, i) => "#alias-" + ((i * 13) % 16))
  for (const [i, alias] of aliases.entries()) {
    const esm = "es" + i
    const cjs = "cjs" + i
    const modes = [
      ["import", { types: "./types/" + esm + ".d.mts", default: "./dist/" + esm + ".mjs" }],
      ["require", { types: "./types/" + cjs + ".d.cts", default: "./dist/" + cjs + ".cjs" }]
    ]
    imports[alias] = Object.fromEntries(i & 1 ? modes.reverse() : modes)
    write("src/" + esm + ".mts", "export const v = " + (2 * i))
    write("src/" + cjs + ".cts", "export const v = " + (2 * i + 1))
    write("types/" + esm + ".d.mts", "export declare const v: string")
    write("types/" + cjs + ".d.cts", "export declare const v: string")
    write("dist/" + esm + ".mjs", 'export const v = "stale"')
    write("dist/" + cjs + ".cjs", 'exports.v = "stale"')
    const from = 'import { v as e' + i + ' } from "' + alias + '"'
    const require = 'import r' + i + ' = require("' + alias + '")'
    declarations.push(...(i & 2 ? [from, require] : [require, from]))
    reads.push(i & 4 ? '(await import(String("' + alias + '"))).v' : "e" + i,
      i & 8 ? 'req("' + alias + '").v' : "r" + i + ".v")
    expected.push(2 * i, 2 * i + 1)
  }
  write("package.json", JSON.stringify({ type: "module", imports }))
  write("src/index.mts", [
    'import { createRequire } from "node:module"', ...declarations,
    "const req = createRequire(import.meta.url)",
    "const values: number[] = [" + reads.join(",") + "]",
    "console.log(JSON.stringify(values))"
  ].join("\n"))
  for (const viaCLI of [false, true]) {
    const result = run("src/index.mts", [], viaCLI)
    assert.equal(result.status, 0, result.stderr)
    const observed = JSON.parse(result.stdout)
    assert.deepEqual(observed, expected)
    if (viaCLI) checkProjectTrace("aliases", observed)
  }
  const entry = join(dir, "src/index.mts")
  const outputs = compileRuntime(join(dir, "tsconfig.json"), [], [entry])
  const edges = outputs.get(entry).imports
  for (const [i, alias] of aliases.entries()) {
    assert.equal(edges.import.get(alias), join(dir, "src/es" + i + ".mts"))
    assert.equal(edges.require.get(alias), join(dir, "src/cjs" + i + ".cts"))
  }
})

test("#734 runtime validation preserves authored TypeScript extension rules", async t => {
  const { compileRuntime } = await import("../../core/run-project.mjs")
  const { dir, write } = project(t)
  const entry = join(dir, "src/index.mts")
  const config = join(dir, "tsconfig.json")
  write("package.json", '{"type":"module","imports":{"#lib/*":"./src/*"}}')
  write("src/value.ts", "export const value: number = 7")
  const decisions = []
  // Absence and an explicit false are distinct TypeScript settings.
  for (const rewriteRelativeImportExtensions of [undefined, false, true]) {
    for (const allowImportingTsExtensions of [undefined, false, true]) {
      const compilerOptions = {
        module: "NodeNext", noEmit: true, noEmitOnError: true, rootDir: "src", outDir: "dist",
        lib: ["ES5"], types: [], strict: true, skipLibCheck: true,
        rewriteRelativeImportExtensions, allowImportingTsExtensions
      }
      write("tsconfig.json", JSON.stringify({ compilerOptions, include: ["src"] }))
      for (const alias of [false, true]) {
        const specifier = (alias ? "#lib/" : "./") + "value.ts"
        write("src/index.mts", 'import { value } from "' + specifier + '"; export const result = value')
        const expected = rewriteRelativeImportExtensions
          ? (alias ? 2877 : 0)
          : (allowImportingTsExtensions ? 0 : 5097)
        let code = 0
        try {
          const output = compileRuntime(config, [], [entry])
          assert.ok(output.has(entry))
        } catch (error) {
          if (error.code !== "ERR_VIBELANG_COMPILE") throw error
          const diagnostics = Array.from(error.message.matchAll(/error TS(\d+)/g), m => Number(m[1]))
          assert.equal(diagnostics.length, 1, error.message)
          code = diagnostics[0]
        }
        assert.equal(code, expected, JSON.stringify({ compilerOptions, specifier }))
        decisions.push(code)
      }
    }
  }
  checkProjectTrace("extensions", decisions)
})

test("runtime selects the owning project per file within one source directory", async t => {
  const { owningConfig } = await import("../../core/project.mjs")
  const { dir, write, run } = project(t)
  const config = join(dir, "tsconfig.json")
  const groups = [[], [], []]
  const entries = Array.from({ length: 24 }, (_, i) => {
    const file = "src/task" + i + (i % 2 ? ".vibe" : ".ts")
    groups[i % 3].push(file)
    write(file, 'import { value } from "@value"; export const result = value')
    return file
  })
  const references = groups.map((files, i) => {
    const target = "src/value" + i + ".ts"
    write(target, "export const value = " + i)
    const path = "tsconfig." + i + ".json"
    write(path, JSON.stringify({
      compilerOptions: {
        module: "NodeNext", strict: true, composite: true, types: [], lib: ["ES5"],
        paths: { "@value": ["./" + target] }
      },
      files: [...files, target]
    }))
    return { path }
  })
  write("tsconfig.json", JSON.stringify({ files: [], references }))
  const inputs = new Map()
  for (const [i, file] of entries.entries()) {
    assert.equal(owningConfig(config, join(dir, file), inputs), join(dir, references[i % 3].path))
  }
  assert.equal(inputs.size, groups.length + 1)
  write("start.mjs", "const results = [];\n" + entries.map(file =>
    'results.push((await import("./' + file + '")).result)').join("\n") +
    "\nconsole.log(JSON.stringify(results))")
  const result = run("start.mjs", [], true)
  assert.equal(result.status, 0, result.stderr)
  const values = JSON.parse(result.stdout)
  assert.deepEqual(values, entries.map((_, i) => i % 3))
  checkProjectTrace("owners", values)
})

test("runtime emits outside the build root only after checking authored diagnostics", async t => {
  const { compileRuntime } = await import("../../core/run-project.mjs")
  const { dir, write } = project(t)
  const entry = join(dir, "scripts/task.ts")
  const config = join(dir, "tsconfig.json")
  const decisions = []
  write("src/index.ts", "export const value = 1")
  for (const noEmitOnError of [false, true]) {
    for (const include of ["src", "missing"]) {
      write("tsconfig.json", JSON.stringify({
        compilerOptions: {
          module: "NodeNext", rootDir: "src", outDir: "dist", noEmitOnError,
          lib: ["ES5"], types: [], strict: true, skipLibCheck: true
        },
        include: [include]
      }))
      for (const type of ["number", "string"]) {
        write("scripts/task.ts", "export const n: " + type + " = 42")
        const compile = () => compileRuntime(config, [], [entry])
        if (type === "number") {
          const output = compile().get(entry)
          assert.match(output?.source, /n = 42/)
          decisions.push(true)
        } else {
          assert.throws(compile, { code: "ERR_VIBELANG_COMPILE", message: /TS2322/ })
          decisions.push(false)
        }
        assert.equal(existsSync(join(dir, "dist")), false)
        assert.equal(existsSync(join(dir, "scripts/task.js")), false)
      }
    }
  }
  checkProjectTrace("emitted", decisions)
})
