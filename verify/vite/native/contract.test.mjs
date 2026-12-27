import assert from "node:assert/strict"
import { readFileSync, rmSync, symlinkSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { test } from "node:test"
import { predictions, project } from "../../native/compiler.mjs"
import { build, vibelang } from "../archive.mjs"

const oracle = predictions("Vite")

function setup(t, files) {
  const { root, write } = project(t)
  const release = process.env.VIBELANG_ARCHIVED_PACKAGE
  assert.ok(release && isAbsolute(release))
  const pkg = JSON.parse(readFileSync(join(release, "package.json"), "utf8"))
  assert.equal(pkg.name, "vibelang")
  assert.equal(pkg.version, "0.0.16")
  symlinkSync(release, join(root, "node_modules/vibelang"), "junction")
  const previous = process.env.VIBELANG_CACHE_DIR
  process.env.VIBELANG_CACHE_DIR = join(root, "cache")
  t.after(() => {
    if (previous === undefined) delete process.env.VIBELANG_CACHE_DIR
    else process.env.VIBELANG_CACHE_DIR = previous
  })
  write("tsconfig.json", {
    compilerOptions: {
      target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, types: [],
      allowJs: true, checkJs: true, skipLibCheck: true, preserveSymlinks: true, jsx: "preserve"
    }, files
  })
  const instance = vibelang({ compiler: process.env.VIBELANG_ARCHIVED_COMPILER })
  instance.configResolved({ root, command: "serve", logger: { warn() {} } })
  t.after(() => instance.closeBundle())
  const load = file => instance.load.call({
    addWatchFile() {},
    error(issue) { throw new Error(issue.message ?? String(issue)) }
  }, file)
  return { root, write, instance, load }
}

test("both dependency scanners see imports inserted by the native compiler", async t => {
  const features = {
    Schema: "export schema Item { value: string }",
    Option: "export const maybe = Option.some(1)",
    Predicate: "export const isText = Predicate.isString",
    Duration: "export const second = Duration.seconds(1)"
  }
  const files = Array.from({ length: 16 }, (_, i) => "entry" + i + ".vibe")
  const { root, write, instance, load } = setup(t, [...files, "names.vibex"])
  for (const [mask, name] of files.entries()) {
    const code = Object.values(features).filter((_, i) => mask & (1 << i))
    write(name, [...code, "export const index = " + mask].join("\n"))
  }
  write("names.vibex", [
    "module Text { export const second: number = 998 }",
    "import { second } from Text",
    "export const body = second"
  ].join("\n"))
  const options = instance.config.call({ meta: { rolldownVersion: "1" } }, { root }).optimizeDeps
  const scan8 = options.rolldownOptions.plugins[0].load
  const scan7 = instance.config({ root }).optimizeDeps.esbuildOptions.plugins[0]
  let read
  scan7.setup({ onLoad(options, handler) { read = handler } })
  async function compiled(file, format) {
    const path = join(root, file)
    assert.ok(scan8.filter.id.test(path))
    const modern = await scan8.handler(path)
    const legacy = await read({ path })
    const { code } = await load(path)
    assert.deepEqual(modern, { code, moduleType: format })
    assert.deepEqual(legacy, { contents: code, loader: format })
    return code
  }
  for (const [mask, file] of files.entries()) {
    const code = await compiled(file, "js")
    const found = Object.keys(features).flatMap((name, i) => code.includes("effect/" + name) ? [i] : [])
    assert.deepEqual(found, oracle.dependencies[mask], file)
  }
  const body = "names.vibex.-54-ext.jsx"
  assert.ok((await compiled("names.vibex", "jsx")).includes(body))
  assert.match(await compiled(body, "jsx"), /second\s*=\s*998/)
  assert.equal(await scan8.handler(join(root, "plain.js")), undefined)
})

test("hot updates recheck transitive JavaScript contracts and recover without promoting accepting parents", async t => {
  const { root, write, instance, load } = setup(t, ["main.vibe", "through.js", "leaf.js"])
  write("main.vibe", 'import { value } from "./through.js"\nexport const answer: number = value')
  write("through.js", 'export { value } from "./leaf.js"')
  write("leaf.js", "export const value = 1")
  const parent = { file: join(root, "entry.js"), importers: [] }
  const main = { file: join(root, "main.vibe"), importers: [parent] }
  const through = { file: join(root, "through.js"), importers: [main] }
  const leaf = { file: join(root, "leaf.js"), importers: [through] }
  const all = [leaf, through, main, parent]
  const messages = []
  const invalidated = []
  const graph = {
    idToModuleMap: new Map(all.map(item => [item.file, item])),
    invalidateModule(module) { invalidated.push(module) }
  }
  const server = { moduleGraph: graph, ws: { send: message => messages.push(message) }, config: { logger: { error() {} } } }
  const update = (file, modules) => instance.handleHotUpdate({ file, modules, server, type: "update" })
  assert.match((await load(main.file)).code, /answer\s*=\s*value/)
  assert.equal(await update(join(root, "unrelated.js"), []), undefined)
  assert.deepEqual(invalidated, [])
  // Exercise all sets of changed modules, including modules that are also
  // compiled outputs. Change the graph between a chain and a cycle.
  for (let i = 0; i < 32; i++) {
    const mask = i >> 1
    const bad = i % 2 === 0
    const modules = all.filter((_, index) => mask & (1 << index))
    parent.importers = mask & 2 ? [main] : []
    write("leaf.js", "export const value = " + (bad ? '"wrong"' : String(i + 1)))
    messages.length = invalidated.length = 0
    const changed = mask & 4
      ? await instance.hotUpdate.call({ environment: { moduleGraph: graph, hot: server.ws } },
          { file: leaf.file, modules, server, type: "update" })
      : await update(leaf.file, modules)
    assert.equal(new Set(invalidated).size, invalidated.length, "invalidated twice")
    assert.deepEqual(invalidated.map(item => all.indexOf(item)).sort(), mask & 1 ? [0, 1, 2, 3] :
      mask & 2 ? [1, 2, 3] : [2, 3])
    assert.deepEqual(changed.map(item => all.indexOf(item)), oracle.roots[mask][Number(bad)])
    if (bad) {
      assert.equal(messages.length, 1)
      assert.equal(messages[0].type, "error")
      assert.match(messages[0].err.message, /TS2322/)
      assert.equal(messages[0].err.id, main.file)
    } else {
      assert.deepEqual(messages, [])
      assert.match((await load(main.file)).code, /answer\s*=\s*value/)
    }
  }
  // A delete has no module in the new graph. Its absent dependency must
  // invalidate the loaded contract, then the create event must recover it.
  rmSync(leaf.file)
  assert.deepEqual(await instance.hotUpdate({ type: "delete", file: leaf.file, modules: [], server }), [])
  assert.equal(messages.length, 1)
  assert.match(messages[0].err.message, /TS2307|TS6053/)
  messages.length = 0
  write("leaf.js", "export const value = 99")
  assert.deepEqual(await instance.hotUpdate({ type: "create", file: leaf.file, modules: [], server }), [main])
  assert.deepEqual(messages, [])
})

test("the native plugin serves module declaration bodies to a Vite library build", async t => {
  const { root, write, instance } = setup(t, ["entry.vibex", "jsx.d.ts"])
  write("jsx.d.ts", "declare namespace JSX { interface IntrinsicElements { div: unknown } }")
  write("entry.vibex", [
    "module Text {",
    "  function h(tag: string, props: unknown, n: number) { return n * 2 }",
    "  export const view = <div>{21}</div>",
    "}",
    "import { view } from Text",
    "export const answer = view"
  ].join("\n"))
  const result = await build({
    root, configFile: false, logLevel: "silent", plugins: [instance],
    oxc: { jsx: { runtime: "classic", pragma: "h" } },
    build: { write: false, minify: false, lib: { entry: join(root, "entry.vibex"), formats: ["es"] } }
  })
  const chunks = [result].flat().flatMap(x => x.output).filter(item => item.type === "chunk")
  assert.equal(chunks.length, 1)
  const app = await import("data:text/javascript;base64," + Buffer.from(chunks[0].code).toString("base64"))
  assert.equal(app.answer, 42)
})
