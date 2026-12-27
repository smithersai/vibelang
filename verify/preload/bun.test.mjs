import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { before, test } from "node:test"
import { predictions, project } from "../native/compiler.mjs"

const oracle = predictions("Outputs")
const release = process.env.VIBELANG_ARCHIVED_PACKAGE
before(() => {
  assert.ok(release && isAbsolute(release), "supply the archived vibelang package directory")
  const pkg = JSON.parse(readFileSync(join(release, "package.json"), "utf8"))
  assert.equal(pkg.name, "vibelang")
  assert.equal(pkg.version, "0.0.16")
})

function fixture(t) {
  const { root, write } = project(t)
  const cwd = realpathSync(root)
  const run = (entry, preload = true, flags = []) => {
    const args = preload ? ["--preload", join(release, "bun.mjs")] : []
    const result = spawnSync("bun", ["--no-install", ...flags, ...args, entry], {
      cwd, encoding: "utf8", timeout: 60000,
      env: { ...process.env, BUN_OPTIONS: "", NODE_OPTIONS: "", VIBELANG_PROJECT: "", VIBELANG_BINARY: process.env.VIBELANG_ARCHIVED_COMPILER,
        VIBELANG_CACHE_DIR: join(cwd, "cache"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(cwd, "transpile") }
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { cwd, write, run }
}

test("#350 Bun loads Vibex edges with the same values as TSX across edits", t => {
  const { write, run } = fixture(t)
  const names = ["./src/view.vibex", "./src/view", "./src/folder", "./src/folder/", "@view", "./src/view.js", "./src/view.jsx"]
  const program = (specifiers, dynamic) => specifiers.map((name, i) => dynamic ?
    'const { value: v' + i + ' } = await import("' + name + '")' :
    'import { value as v' + i + ' } from "' + name + '"').join("\n") +
    "\nconsole.log(JSON.stringify([" + specifiers.map((_, i) => "v" + i).join(",") + "]))"
  const twins = names.map(name => name.includes("folder") ? "./src/indexTwin.tsx" : "./src/viewTwin.tsx")
  const view = value => [
    "/** @jsxRuntime classic */", "/** @jsx h */",
    "function h(tag: string, props: unknown, n: number) { return n }",
    "export const value = <span>{" + value + "}</span>"
  ].join("\n")
  write("src/jsx.d.ts", "declare namespace JSX { interface IntrinsicElements { span: unknown } }")
  const observed = []
  for (const jsx of ["preserve", "react", "react-native"]) {
    write("tsconfig.json", { compilerOptions: {
      target: "ESNext", module: "ESNext", moduleResolution: "Bundler", jsx, jsxFactory: "h",
      noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true, types: [], strict: true,
      paths: { "@view": ["./src/view.vibex"] }
    }, vibe: { effectModules: false, effectGlobals: false }, include: ["src"] })
    for (const dynamic of [false, true]) {
      write("app.ts", program(names, dynamic))
      write("twin.ts", program(twins, dynamic))
      for (const n of [7, 19]) {
        const src = view(n)
        write("src/view.vibex", jsx === "react" ? "module ui {\n" + src + "\n}\nexport { value } from ui" : src)
        write("src/folder/index.vibex", view(n * 2))
        write("src/viewTwin.tsx", src)
        write("src/indexTwin.tsx", view(n * 2))
        const expected = run("twin.ts", false)
        const actual = run("app.ts")
        assert.deepEqual(actual, expected, jsx + " dynamic=" + dynamic + " n=" + n)
        assert.deepEqual(actual, [n, n, n * 2, n * 2, n, n, n])
        observed.push(actual)
      }
    }
  }
  assert.deepEqual(observed, oracle.preload)
})

const options = {
  target: "ES2022", module: "ESNext", moduleResolution: "Bundler", skipLibCheck: true,
  strict: true, noEmit: true, allowImportingTsExtensions: true, types: []
}

test("literal and encoded percent imports keep distinct targets through reexports in either order", t => {
  const { write, run } = fixture(t)
  write("tsconfig.json", { compilerOptions: options, include: ["src"] })
  const expected = []
  const imports = []
  for (const prefix of ["plain", "space ", "snow-雪", "hash#"]) {
    for (const reverse of [false, true]) {
      const i = imports.length
      const stem = prefix + i
      write("src/" + stem + "%25name.vibe", "export const value = " + (2*i))
      write("src/" + stem + "%name.vibe", "export const value = " + (2*i+1))
      const bindings = [
        'import { value as source } from "./' + stem + '%name.vibe"',
        'import { value as emitted } from "./' + stem + '%25name.js"'
      ]
      if (reverse) bindings.reverse()
      write("src/pair" + i + ".vibe", bindings.join("\n") + "\nexport const pair = [emitted, source]")
      write("src/hop" + i + ".vibe", 'export { pair } from "./pair' + i + '.vibe"')
      imports.push('import { pair as p' + i + ' } from "./src/hop' + i + '.vibe"')
      expected.push([2*i, 2*i+1])
    }
  }
  write("app.ts", imports.join("\n") + "\nconsole.log(JSON.stringify([" + imports.map((_, i) => "p" + i).join(",") + "]))")
  const pairs = run("app.ts")
  assert.deepEqual(pairs, expected)
  assert.deepEqual(pairs, oracle.collisions)
})

test("a cached shebang importer follows source moves and ignores CommonJS lookalikes", t => {
  const { cwd, write, run } = fixture(t)
  write("tsconfig.json", { compilerOptions: options, include: ["src"] })
  const script = [
    "#!/usr/bin/env bun",
    'import { value } from "./item.js"',
    'const holder = { module: { exports: 8 }, exports: { default: 9 } }',
    'const words = "module.exports = require(42)"',
    '// Object.defineProperty(exports,"__esModule",{value:true})',
    'console.log(JSON.stringify([value,holder.module.exports,holder?.exports.default,words]))',
    "//" + "pad ".repeat(18000)
  ].join("\n")
  write("src/app.ts", script)
  for (const [i, ext] of ["ts", "vibe", "ts", "vibe"].entries()) {
    for (const kind of ["ts", "vibe"]) rmSync(join(cwd, "src/item." + kind), { force: true })
    write("src/item." + ext, "export const value = " + i)
    assert.deepEqual(run("src/app.ts"), [i, 8, 9, "module.exports = require(42)"])
  }
  const cache = join(cwd, "transpile")
  const containsEntry = readdirSync(cache).some(name =>
    readFileSync(join(cache, name), "latin1").includes("module.exports = require(42)"))
  assert.ok(containsEntry, "Bun must cache the importer itself")
})

test("Vibe sources load TypeScript siblings and preserve command-line definitions", t => {
  const { write, run } = fixture(t)
  write("tsconfig.json", { compilerOptions: { ...options, jsx: "preserve" }, include: ["src"] })
  write("src/leaf-雪.ts", "export const answer = 6")
  write("src/leaf space.tsx", "export const answer = 7")
  write("src/main.vibe", [
    'import { answer as x } from "./leaf-\\u96ea.ts"',
    'import { answer as y } from "./leaf space.tsx"',
    "declare const BUILD_NUMBER: number",
    "export const values = [x, y, BUILD_NUMBER]"
  ].join("\n"))
  write("app.ts", 'import { values } from "./src/main.vibe"; console.log(JSON.stringify(values))')
  for (const n of [42, 43]) assert.deepEqual(run("app.ts", true, ["--define", "BUILD_NUMBER:" + n]), [6, 7, n])
})
