import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { predictions, project } from "./compiler.mjs"

const oracle = predictions("Outputs")
const ts = createRequire(new URL("../../packages/compiler/package.json", import.meta.url))("typescript")
const options = {
  target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, types: [],
  skipLibCheck: true, preserveSymlinks: true, rootDir: ".", outDir: "out", jsx: "preserve"
}

test("#347 repeat checks of Vibex inputs keep genuine type errors visible", t => {
  const { root, write, build } = project(t)
  write("tsconfig.json", { compilerOptions: options, include: ["src/**/*"] })
  const files = ["src/a", "src/deep/b", "src/with spaces/c", "src/name.with.dots"]
  for (const file of files) write(file + ".vibex", 'export const n: number = 1')
  const first = build()
  assert.equal(first.status, 0, first.output)
  for (const file of files) {
    assert.match(readFileSync(join(root, file + ".d.vibex.ts"), "utf8"), /n: number/)
    assert.equal(existsSync(join(root, file + ".d.vibe.ts")), false)
    write(file + ".vibex", 'export const n: number = "bad"')
  }
  const attempts = []
  for (let retry = 0; retry < 3; retry++) {
    const { status, output } = build()
    assert.notEqual(status, 0)
    assert.doesNotMatch(output, /TS5055/)
    const codes = [...output.matchAll(/error (\w+):/g)].map(m => m[1])
    assert.deepEqual(codes, files.map(() => "TS2322"), output)
    attempts.push(codes.length)
  }
  assert.deepEqual(attempts, oracle.attempts)
  for (const file of files) write(file + ".vibex", "export const n: string = 'ok'")
  const repaired = build()
  assert.equal(repaired.status, 0, repaired.output)
  for (const file of files) assert.match(readFileSync(join(root, file + ".d.vibex.ts"), "utf8"), /n: string/)
})

test("#348 native importers find extensionless, explicit and index Vibex sources", t => {
  const { write, build } = project(t)
  const imports = ["./item", "./item.vibex", "./item.jsx", "./widgets", "./widgets/index", "./widgets/index.vibex"]
  write("tsconfig.json", { compilerOptions: { ...options, allowImportingTsExtensions: true, noEmit: true },
    files: ["src/main.vibe", "src/widgets/consumer.vibe"] })
  write("src/item.vibex", 'export const value: "item" = "item"')
  write("src/widgets/index.vibex", 'export const value: "widget" = "widget"')
  const edge = (specifier, i) => 'import { value as x' + i + ' } from "' + specifier +
    '"; export const y' + i + ': "' + (specifier.includes("item") ? "item" : "widget") + '" = x' + i
  write("src/main.vibe", imports.map(edge).join("\n"))
  write("src/widgets/consumer.vibe", [".", "./", "./index", "./index.vibex"].map(edge).join("\n"))
  const first = build()
  assert.equal(first.status, 0, first.output)
  const affected = []
  for (const [target, count] of [["item", 3], ["widgets/index", 7]]) {
    const file = "src/" + target + ".vibex"
    write(file, 'export const value: "replacement" = "replacement"')
    const replacement = build()
    assert.notEqual(replacement.status, 0)
    const errors = replacement.output.match(/error [A-Z]+[0-9]+/g) ?? []
    assert.deepEqual(errors, Array(count).fill("error TS2322"), replacement.output)
    affected.push(errors.length)
    write(file, 'export const value = "' + (target === "item" ? "item" : "widget") + '" as const')
  }
  assert.deepEqual(affected, oracle.affected)
})

test("#349 Vibex emit and source maps follow the TypeScript JSX mode", t => {
  const { root, write, build } = project(t)
  const source = [
    "declare global { namespace JSX { interface IntrinsicElements { div: {} } } }",
    "declare const React: any",
    "export const value = <div/>"
  ].join("\n")
  write("view.vibex", source)
  write("plain.vibex", "export const value = 1")
  const observed = []
  for (const [jsx, mode] of [["preserve", ts.JsxEmit.Preserve], ["react", ts.JsxEmit.React],
    ["react-native", ts.JsxEmit.ReactNative]]) {
    write("tsconfig.json", {
      compilerOptions: { ...options, jsx, sourceMap: true, declaration: true, declarationMap: true, outDir: jsx },
      files: ["plain.vibex", "view.vibex"]
    })
    const { status, output } = build()
    assert.equal(status, 0, output)
    const twin = ts.transpileModule(source, { fileName: "view.tsx",
      compilerOptions: { jsx: mode, sourceMap: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    const suffix = JSON.parse(twin.sourceMapText).file.slice(4)
    observed.push(suffix)
    for (const stem of ["view", "plain"]) {
      const dir = join(root, jsx)
      const file = stem + suffix
      const map = JSON.parse(readFileSync(join(dir, file + ".map"), "utf8"))
      assert.equal(map.file, file)
      assert.ok(map.sources.some(path => path.endsWith(stem + ".vibex")))
      assert.equal(existsSync(join(dir, stem + (suffix === ".jsx" ? ".js" : ".jsx"))), false)
      assert.ok(existsSync(join(dir, stem + ".d.ts")))
      assert.ok(existsSync(join(dir, stem + ".d.ts.map")))
      if (stem === "view") {
        const emitted = readFileSync(join(dir, file), "utf8")
        assert.equal(/<div\s*\/>/.test(emitted), /<div\s*\/>/.test(twin.outputText))
      }
    }
  }
  assert.deepEqual(observed, oracle.suffixes)
  const script = 'globalThis.React = { createElement: tag => tag }; console.log((await import("./react/view.js")).value)'
  assert.equal(execFileSync(process.execPath, ["--preserve-symlinks", "--input-type=module", "-e", script],
    { cwd: root, encoding: "utf8" }).trim(), "div")
})

test("#330 failed private loader emits preserve the previous declaration tree until success", t => {
  const { root, write, build } = project(t)
  // The native process checks containment against its canonical working directory.
  const load = () => build("--loader-root", realpathSync(root), "--project-emit", "--noEmit", "false",
    "--declaration", "false", "--noEmitOnError", "false")
  const source = "src/main.vibe"
  const sibling = "src/view.vibex"
  const config = { compilerOptions: options, files: [source, sibling] }
  write("tsconfig.json", config)
  write(source, "export const value: number = 1")
  write(sibling, "export const other: number = 2")
  const initial = load()
  assert.equal(initial.status, 0, initial.output)
  const paths = ["src/main.d.vibe.ts", "src/view.d.vibex.ts"]
  const read = file => readFileSync(join(root, file), "utf8")
  const baseline = paths.map(read)
  const observations = []
  write("tsconfig.json", { ...config, vibe: { sidecarDir: "types" } })
  write(source, "export const value: string = 'updated'")
  for (const [broken, diagnostic] of [['export const other: number = "bad"', /TS2322/],
    ['import { x } from "./absent"; export const other = x', /TS2307/]]) {
    write(sibling, broken)
    const failed = load()
    assert.notEqual(failed.status, 0)
    assert.match(failed.output, diagnostic)
    assert.deepEqual(paths.map(read), baseline)
    assert.equal(paths.some(file => existsSync(join(root, "types", file))), false)
    observations.push(paths.map(file => existsSync(join(root, file))))
  }
  write(sibling, "export const other: string = 'repaired'")
  const repaired = load()
  assert.equal(repaired.status, 0, repaired.output)
  for (const file of paths) assert.match(read(join("types", file)), /: string;/)
  observations.push(paths.map(file => existsSync(join(root, file))))
  assert.deepEqual(observations.at(-1), [false, false])
  assert.deepEqual(observations, oracle.previous)
})
