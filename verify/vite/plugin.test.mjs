import assert from "node:assert/strict"
import { mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, isAbsolute, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { predictions } from "../native/release.mjs"
import { historical, scratch } from "../history/archive.mjs"

const oracle = predictions("Vite")
const plugin = scratch()
plugin.write("package.json", { type: "module" })
const require = createRequire(join(plugin.root, "package.json"))
for (const [pkg, expected, path] of [
  ["magic-string", "1.4.3", process.env.VIBELANG_MAGIC_STRING],
  ["@jridgewell/remapping", "2.3.5", process.env.VIBELANG_REMAPPING],
  ["vite", /^8\./, process.env.VIBELANG_VITE]
]) {
  assert.ok(path && isAbsolute(path), "supply the " + pkg + " package directory")
  const metadata = JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
  assert.equal(metadata.name, pkg)
  if (typeof expected === "string") assert.equal(metadata.version, expected)
  else assert.match(metadata.version, expected)
  const location = join(plugin.root, "node_modules", pkg)
  mkdirSync(dirname(location), { recursive: true })
  symlinkSync(path, location, "junction")
}
for (const file of ["index", "url-output", "relative-output", "worker-output", "paths-imports", "relative-imports", "vibe-directive"]) {
  plugin.write(file + ".js", historical("packages/vite/src/" + file + ".js"))
}
const url = name => pathToFileURL(join(plugin.root, name + ".js")).href
const { default: vibelang } = await import(url("index"))
const { build } = await import(pathToFileURL(require.resolve("vite")).href)

test("query imports reach the named asset before a same-stem Vibe module in a real Vite build", async t => {
  const { root, write } = scratch(t)
  write("package.json", { type: "module" })
  const expected = []
  const imports = []
  const instance = vibelang()
  const { namesExistingFile } = await import(url("relative-imports"))
  assert.equal(readFileSync(join(plugin.root, "relative-imports.js"), "utf8"), historical("packages/compiler/relative-imports.mjs"))
  for (const suffix of ["", ".onto", ".txt", ".md", ".graphql", ".v2", ".onto.bak"]) {
    for (const stem of ["t3code", "λ", "sample_12"]) for (const exact of [false, true]) {
      const i = expected.length
      const name = "./case-" + i + "/" + stem + suffix
      write(name + ".vibe", "module " + i)
      if (exact) write(name, "asset " + i)
      assert.equal(namesExistingFile(root, name, "?raw"), exact)
      assert.equal(namesExistingFile(root, name, ""), false)
      const target = instance.resolveId(name + "?raw", join(root, "entry.js"))
      assert.equal(target, exact ? undefined : join(root, name + ".vibe").replaceAll("\\", "/") + "?raw")
      imports.push("import v" + i + " from " + JSON.stringify(name + "?raw"))
      expected.push((exact ? "asset " : "module ") + i)
    }
  }
  assert.deepEqual(expected.map(item => Number(item.startsWith("asset "))), oracle.targets)
  const entry = write("entry.js", imports.join("\n") + "\nexport default [" + expected.map((_, i) => "v" + i).join(",") + "]")
  const result = await build({
    root, configFile: false, plugins: [instance], logLevel: "silent",
    build: { write: false, minify: false, lib: { entry, formats: ["es"] } }
  })
  const chunks = (result.output ?? result[0].output).filter(item => item.type === "chunk")
  assert.equal(chunks.length, 1)
  const emitted = write("bundle.mjs", chunks[0].code)
  assert.deepEqual((await import(pathToFileURL(emitted).href)).default, expected)
})

test("the Vite hook preserves resource queries, delegated resolver options and Vitest conditions", async t => {
  const { root, write } = scratch(t)
  const file = write("pkg/component.vibex", "export {}")
  const instance = vibelang()
  const importer = file + ".jsx?v=42"
  const options = { ssr: true, custom: { target: "test" }, attributes: { type: "module" } }
  for (const target of [file, "\0virtual.vibex"]) {
    const context = {
      async resolve(specifier, from, observed) {
        assert.equal(specifier, "ui")
        assert.equal(from, file + "?v=42")
        assert.deepEqual(observed, { ...options, skipSelf: true })
        return { id: target, moduleSideEffects: false }
      }
    }
    assert.deepEqual(await instance.resolveId.call(context, "ui", importer, options), {
      id: target === file ? file + ".jsx" : target, moduleSideEffects: false
    })
  }
  for (const query of ["?raw", "?url", "?highlighted", "?v=1&worker", "?import&t=42&raw"]) {
    assert.equal(await instance.load(file + query), undefined)
  }
  const config = write("pkg/tsconfig.json", { compilerOptions: { paths: { "@/*": ["one/*"] } } })
  for (const prefix of ["one", "two", "three"]) {
    const leaf = write("pkg/" + prefix + "/leaf/index.vibe", "export {}")
    write("pkg/tsconfig.json", { compilerOptions: { paths: { "@/*": [prefix + "/*"] } } })
    instance.watchChange(config)
    assert.equal(instance.resolveId("@/leaf", file), leaf.replaceAll("\\", "/"))
  }
  const old = process.env.VITEST
  t.after(() => {
    if (old === undefined) delete process.env.VITEST
    else process.env.VITEST = old
  })
  for (const vitest of [false, true]) for (const browser of [false, true]) {
    process.env.VITEST = String(vitest)
    const automatic = instance.config({ root, test: { browser: { enabled: browser } } })
    for (const conditions of [automatic.resolve.conditions, automatic.ssr.resolve.conditions]) {
      assert.equal(conditions.includes("module"), !vitest || browser)
      assert.equal(conditions.filter(item => item === "vibelang-source").length, 1)
    }
    const manual = instance.config({ root, resolve: { conditions: ["custom", "vibelang-source"] } })
    assert.equal(manual.resolve.conditions, undefined)
  }
})

// Isolate Vite's warning and invalidation policy from the native compiler by
// exposing the backend contract with known diagnostics and shared map objects.
function backend(write) {
  write("node_modules/vibelang/package.json", { name: "vibelang", type: "module", exports: { "./project": "./project.mjs" } })
  const file = write("node_modules/vibelang/project.mjs", `
    export const state = { starts: 0, invalidations: 0, closes: 0, formatted: 0, warnings: [] }
    export const formatDiagnostic = message => { state.formatted++; return message }
    export const findCompiler = () => "unused"
    export function projects({project}) {
      state.starts++
      const map = { version: 3, sources: ["original.vibe"], names: [], mappings: "" }
      return {
        load(file) {
          return { code: "export const value = 1", project, inputs: [file], map, errors: [], warnings: state.warnings }
        },
        invalidate() { state.invalidations++ },
        close() { state.closes++ }
      }
    }
  `)
  return import(pathToFileURL(file).href)
}

test("the warning cap accounts for fresh diagnostics, bounds output and skips replays", async t => {
  const old = process.env.VIBELANG_VITE_WARNINGS
  t.after(() => {
    if (old === undefined) delete process.env.VIBELANG_VITE_WARNINGS
    else process.env.VIBELANG_VITE_WARNINGS = old
  })
  const { root, write } = scratch(t)
  const { state } = await backend(write)
  const instance = vibelang()
  const messages = []
  instance.configResolved({ root, command: "build", logger: { warn: line => messages.push(line) } })
  const context = { addWatchFile() {} }
  delete process.env.VIBELANG_VITE_WARNINGS
  for (const [n, [shown, suppressed]] of oracle.warnings.entries()) {
    const file = write("src/item" + n + ".vibe", "export {}")
    const warning = i => "item" + n + "/diagnostic" + i
    state.warnings = Array.from({ length: n }, (_, i) => Array(3).fill(warning(i))).flat()
    messages.length = 0
    await instance.load.call(context, file)
    assert.deepEqual(messages.slice(0, shown.length), shown.map(warning))
    assert.equal(messages.length, shown.length + Number(suppressed > 0))
    if (suppressed) assert.ok(messages.at(-1).startsWith(file + ": " + suppressed + " more warning(s) suppressed"))
    messages.length = 0
    await instance.load.call(context, file + "?t=2")
    assert.deepEqual(messages, [])
  }
  const file = write("large.vibe", "export {}")
  state.warnings = Array.from({ length: 10000 }, (_, i) => "fresh-" + i % 100)
  state.formatted = 0
  process.env.VIBELANG_VITE_WARNINGS = "none"
  await instance.load.call(context, file)
  assert.equal(state.formatted, 0)
  assert.deepEqual(messages, [])
  process.env.VIBELANG_VITE_WARNINGS = "all"
  await instance.load.call(context, file)
  assert.equal(state.formatted, 10000)
  assert.deepEqual(messages, Array.from({ length: 100 }, (_, i) => "fresh-" + i))
  await instance.closeBundle()
})

test("map copies, generated declarations and repeated close hooks preserve the active project", async t => {
  const { root, write } = scratch(t)
  const old = process.env.VIBELANG_CACHE_DIR
  process.env.VIBELANG_CACHE_DIR = join(root, "cache")
  t.after(() => {
    if (old === undefined) delete process.env.VIBELANG_CACHE_DIR
    else process.env.VIBELANG_CACHE_DIR = old
  })
  const { state } = await backend(write)
  const file = write("module.vibe", "export {}")
  const instance = vibelang()
  instance.configResolved({ root, command: "build", logger: { warn: assert.fail } })
  const watched = new Set()
  const context = { meta: { watchMode: true }, addWatchFile(file) { watched.add(file) } }
  const load = () => instance.load.call(context, file)
  const results = await Promise.all(Array.from({ length: 24 }, load))
  assert.equal(state.starts, 1)
  assert.ok(watched.has(join(root, "tsconfig.json")))
  assert.ok(watched.has(file))
  for (const item of results) {
    assert.deepEqual(item.map.sources, ["original.vibe"])
    item.map.sources[0] = "consumer-mutated"
  }
  assert.deepEqual((await load()).map.sources, ["original.vibe"])
  instance.watchChange(write("module.d.vibe.ts", "export {}"))
  instance.watchChange(write("module.d.ts", 'export * from "./module.vibe";\n'))
  instance.watchChange(write("cache/" + "a".repeat(32) + ".json", {}))
  assert.equal(state.invalidations, 0)
  instance.watchChange(write("module.d.ts", "export type X = number"))
  instance.watchChange(write("cache/" + "a".repeat(31) + ".json", {}))
  instance.watchChange(write("module.js", "export {}"))
  assert.equal(state.invalidations, 3)
  await Promise.all([instance.closeBundle(), instance.closeWatcher()])
  assert.equal(state.closes, 1)
  await load()
  assert.equal(state.starts, 2)
  await instance.closeWatcher()
  assert.equal(state.closes, 2)
})
