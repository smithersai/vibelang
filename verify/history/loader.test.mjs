import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { basename, join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { archive, proofTraces, scratch } from "./archive.mjs"

const load = archive("packages/compiler", [
  "package.json", "project", "diagnostics", "source", "loader-scope", "loader-refresh", "cache",
  "compiler-override", "binary", "temporary", "vibe-directive", "relative-imports", "paths-imports",
  "emitted-js", "inline-source-map", "emit"
])
const { hasVibeDirective, fileHasVibeDirective, isVibeLangFile, listSources, resolveSource } = await load("source")
const { diagnosticsForFile, reportWarnings } = await load("diagnostics")
const { parseOutput } = await load("project")
const { sourceOfEmitted, reexportOf } = await load("emitted-js")
const { inlineSourceMap } = await load("inline-source-map")
const { sourcePosition, remapLocations } = await load("emit")

test("directive probes finish long lines, reject virtual IDs and agree with on-disk reads", t => {
  const { write } = scratch(t)
  for (const suffix of ["ts", "tsx", "mts", "cts", "d.ts", "d.vibex.ts", "js"]) {
    const eligible = ["ts", "tsx", "mts", "cts"].includes(suffix)
    for (const prefix of ["", "\uFEFF", "#!/usr/bin/env node\r\n", "\uFEFF#!" + "x".repeat(4200) + "\n"]) {
      for (const width of [0, 4088, 4096, 4100]) {
        for (const tail of ["", "\r\nexport {}", "not-a-directive"]) {
          const text = prefix + "// @vibe" + " ".repeat(width) + tail
          const path = write("test." + suffix, text)
          const expected = eligible && tail !== "not-a-directive"
          assert.equal(hasVibeDirective(path, text), expected)
          assert.equal(fileHasVibeDirective(path), expected)
          assert.equal(isVibeLangFile(path), expected)
          assert.equal(isVibeLangFile("\0" + path), false)
        }
      }
    }
  }
})

test("source lookup prefers exact files, excludes declaration sidecars and retains JSX", t => {
  const { root, write } = scratch(t)
  const source = write("view.vibex", "export {}")
  write("view.d.vibex.ts", "export {}")
  write("index.d.ts", "export {}")
  write("child.ts/nested.ts", "export {}")
  assert.equal(resolveSource(join(root, "view.tsx")), source)
  assert.equal(resolveSource(join(root, "view.ts")), undefined)
  assert.equal(resolveSource(join(root, "child.ts")), undefined)
  const exact = write("view.tsx", "export {}")
  assert.equal(resolveSource(exact), exact)
  assert.deepEqual(listSources(root), [source, exact].sort())
})

test("warnings follow the containing module, deduplicate per compilation and leave unrelated sources alone", t => {
  const { root, write } = scratch(t)
  const a = realpathSync(write("first.vibex", ""))
  const b = realpathSync(write("second.vibe", ""))
  const config = realpathSync(write("tsconfig.json", {}))
  const warning = (file, code) => ({ file, line: 1, column: 2, category: "warning", code, text: "warning" })
  const files = [a, b]
  const diagnostic = warning(a.replaceAll("/", "\\"), "EK001")
  const global = warning(config, "TS002")
  const other = warning(b, "EK003")
  const unknown = warning(join(root, "unlisted.d.ts"), "TS004")
  const module = a + ".text.jsx"
  for (let count = 1; count <= 12; count++) {
    const own = Array.from({ length: count }, (_, i) => warning(a, "EK1" + i))
    const warnings = [diagnostic, other, global, unknown, ...own]
    assert.deepEqual(diagnosticsForFile(warnings, module, files), [diagnostic, global, ...own])
    assert.deepEqual(diagnosticsForFile(warnings, module, files, false), [diagnostic, ...own])
    const result = { warnings: [...warnings, ...warnings.map(w => ({ ...w }))], files }
    const emitted = []
    for (const file of [a, module, b, a]) reportWarnings(result, file, text => emitted.push(text))
    assert.equal(emitted.length, count + 3)
    assert.equal(new Set(emitted).size, emitted.length)
    const limited = []
    reportWarnings({ files, warnings: own }, a, line => limited.push(line), { maxPerFile: 2 })
    assert.equal(limited.length, Math.min(3, count))
    if (count > 2) assert.match(limited.at(-1), new RegExp("and " + (count - 2) + " more"))
  }
})

// df9b3327c. A scan of the input listing per load would visit 524,288 entries.
test("a compile's input listing is indexed at most twice across repeated loads", t => {
  const { root } = scratch(t)
  let visits = 0
  const files = new Proxy(Array.from({ length: 2048 }, (_, i) => join(root, i + ".ts")), {
    get(target, name, receiver) {
      if (typeof name === "string" && /^\d+$/.test(name)) visits++
      return Reflect.get(target, name, receiver)
    }
  })
  const warnings = [{ file: join(root, "tsconfig.json") }]
  for (let i = 0; i < 256; i++) assert.deepEqual(diagnosticsForFile(warnings, join(root, i + ".ts"), files), warnings)
  assert.ok(visits > 0 && visits <= 2 * files.length, String(visits))
})

test("compiler output keeps quoted library paths inside messages and removes actual listings", t => {
  const { root, write } = scratch(t)
  const source = write("file.vibe", "")
  const lib = "bundled:///libs/lib.esnext.d.ts"
  for (const eol of ["\n", "\r\n"]) {
    const lines = ["file.vibe(3,7): warning EK3801: detail", lib, "  more", lib, source, "VIBELANG-EXIT-IGNORED: warning EK3801"]
    const result = parseOutput(lines.join(eol), root)
    assert.deepEqual(result.files, [source])
    assert.deepEqual(result.diagnostics.map(item => item.text), ["detail\n" + lib + "\n  more"])
    assert.deepEqual([...result.exitIgnored], ["warning EK3801"])
    assert.equal(result.text, lines.slice(0, 3).join("\n"))
  }
})

test("JSX-preserving outputs, inline maps and explicit migration receipts resolve the original source", t => {
  const { write } = scratch(t)
  for (const jsx of ["preserve", "react-jsx"]) {
    write(jsx + "/tsconfig.json", { compilerOptions: { jsx } })
    const source = write(jsx + "/src/View.vibex", "")
    const base = jsx + "/.vibelang/js/src/View"
    const output = jsx === "preserve" ? ".jsx" : ".js"
    assert.equal(sourceOfEmitted(write(base + output, "")), source)
    assert.equal(sourceOfEmitted(write(base + (output === ".jsx" ? ".js" : ".jsx"), "")), undefined)
    write(jsx + "/src/View.tsx", "")
    assert.equal(sourceOfEmitted(write(base + output, "")), undefined, "ambiguous stem")
    assert.equal(sourceOfEmitted(write(base + output, "// Generated by vibelang from src/View.vibex.")), source)
    for (const name of ["space here", "literal#hash", "literal%percent", "雪"]) {
      const original = write(jsx + "/src/" + name + ".vibex", "")
      for (const spelling of [basename(original), encodeURIComponent(basename(original))]) {
        const map = { version: 3, sourceRoot: "../../../src", sources: [spelling], names: [], mappings: "AAAA" }
        assert.equal(sourceOfEmitted(write(base + output, inlineSourceMap(map))), original)
        write(base + output + ".map", map)
        assert.equal(sourceOfEmitted(write(base + output, "//# sourceMappingURL=View" + output + ".map")), original)
      }
    }
    const declaration = base + ".vibex.text.jsx"
    assert.equal(sourceOfEmitted(write(declaration, "// Generated by vibelang from src/View.vibex.")), undefined)
  }
})

test("emitted package reexports preserve live bindings with and without a default", t => {
  const { write } = scratch(t)
  for (const hasDefault of [false, true]) {
    const source = write("source.mjs", "export let value = 1; export function update(){value++}" +
      (hasDefault ? "; export { value as default }" : ""))
    const entry = write("consumer.mjs", 'import * as api from "./bridge.mjs"; api.update(); console.log(api.value, api.default)')
    write("bridge.mjs", reexportOf(pathToFileURL(source).href, hasDefault))
    const result = spawnSync(process.execPath, [entry], { encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), hasDefault ? "2 2" : "2 undefined")
  }
})

test("shared locations in cyclic and deeply nested trees move only once", () => {
  const map = { version: 3, sources: ["file.vibe"], names: [], mappings: "AACA;AACA" }
  const move = sourcePosition(map)
  const shared = { line: 1, column: 8 }
  const ast = { loc: { start: shared, end: shared } }
  let tail = ast
  for (let i = 0; i < 20000; i++) tail = tail.child = { loc: { start: shared, end: shared } }
  tail.parent = ast
  assert.deepEqual(move(1, 8), { line: 2, column: 8 })
  assert.equal(remapLocations(ast, map), ast)
  assert.deepEqual(shared, { line: 2, column: 8 })
})

test("diagnostic visibility and emitted path inference match the Lean decisions", t => {
  const { root, write } = scratch(t)
  const model = proofTraces()
  const visibility = Array.from({ length: 16 }, (_, n) => {
    const file = join(root, n & 2 ? "library.vibe" : "settings.json")
    const current = n & 1 ? file : join(root, "app.ts")
    return diagnosticsForFile([{ file }], current, n & 4 ? [file] : [], Boolean(n & 8)).length === 1
  })
  assert.deepEqual(visibility, model.visibility)

  const inference = Array.from({ length: 12 }, (_, n) => {
    const dir = "case" + n
    write(dir + "/tsconfig.json", { compilerOptions: { jsx: "react-jsx" } })
    const explicit = Math.floor(n / 3)
    // Explicit inputs sit outside the mirrored directory, so increasing the
    // sibling count cannot change the result of a successful map lookup.
    const names = ["value.ts", "value.vibe"].map((name, i) => {
      if (i < n % 3) write(dir + "/src/" + name, "")
      if (explicit > 1) write(dir + "/other/" + name, "")
      return name
    })
    const text = explicit === 0 ? "" : inlineSourceMap({
      version: 3, sourceRoot: "../../../other",
      sources: [names[explicit - 2] ?? "missing.ts"], names: [], mappings: "AAAA"
    })
    const source = sourceOfEmitted(write(dir + "/.vibelang/js/src/value.js", text))
    if (!source) return null
    if (explicit > 1) assert.equal(source, join(root, dir, "other", names[explicit - 2]))
    return names.indexOf(basename(source))
  })
  assert.deepEqual(inference, model.inference)
})
