import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import test from "node:test"
import { archive, compiler, proofTraces, scratch, ts } from "./archive.mjs"

const load = archive(".smithers/flows/migrate/lib", ["imports", "test-mock-loaders"])
const { applyEdits, editableImports, parseImports, resolveAlias, resolveAliased, resolveFile,
  resolveRelative, splitSpecifier } = await load("imports")
const traces = proofTraces()

test("a source migration rewrites executable imports without editing prose or rendered text", t => {
  const { root, write } = scratch(t)
  const parts = [
    '/** {@link import("./old.ts").Widget} */',
    '// import("./old.ts")',
    'const info = `import("./old.ts")`',
    'const value = await import("./old.ts")',
    'const msg = `v=${(await import("./old.ts")).value}`',
    'console.log(info, value.value, msg)'
  ]
  const expected = parts.map((part, i) => [3, 4].includes(i) ? part.replace("old.ts", "new.vibe.js") : part)
  const jsx = '<div title=\'import("./old.ts")\'>import("./old.ts")</div>'
  for (const extension of ["ts", "mts", "tsx", "vibe", "vibex"]) {
    for (const eol of ["\n", "\r\n"]) {
      const prefix = extension.endsWith("x") ? "const label = " + jsx + eol : ""
      const source = prefix + parts.join(eol)
      const imports = editableImports(() => ts, "app." + extension, source)
      assert.equal(imports.length, 2)
      const edits = imports.map(({ start, end }) => {
        assert.equal(source.slice(start, end), "./old.ts")
        return { start, end, text: "./new.vibe.js" }
      })
      const rewritten = applyEdits(source, edits)
      assert.equal(rewritten, prefix + expected.join(eol))
      assert.equal(applyEdits(source, edits.reverse()), rewritten)
      if (extension === "mts" && eol === "\n") write("app.mts", rewritten)
    }
  }
  write("new.vibe", "export const value: number = 42")
  write("tsconfig.json", { compilerOptions: { module: "NodeNext", target: "ES2022", types: [], skipLibCheck: true } })
  write("package.json", { type: "module" })
  const result = spawnSync(process.execPath, [compiler, "run", "app.mts"], { cwd: root, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'import("./old.ts") 42 v=42')
})

test("only proven test runner bindings contribute mock specifiers", () => {
  const methods = ["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock", "requireActual", "requireMock"]
  const observations = []
  for (const [name, module] of [["vi", "vitest"], ["vitest", "vite-plus/test"], ["jest", "@jest/globals"]]) {
    for (let mask = 0; mask < 16; mask++) {
      const target = mask & 1 ? module : module + "-lookalike"
      const statement = "import " + (mask & 2 ? "type " : "") + "{ " + name + ' as runner } from "' + target + '"'
      const prelude = mask & 4 ? statement + "\n" + statement : statement
      const suffix = mask & 8 ? ".other" : ""
      const calls = methods.map((method, i) => "runner." + method + suffix + '("./x' + i + '.ts")')
      const original = prelude + "\n" + calls.join("\n")
      const mocks = parseImports(original).filter(item => item.kind === "test-mock")
      const proven = mask === 1
      const edited = applyEdits(original, mocks.map(({ start, end, specifier }) =>
        ({ start, end, text: specifier.replace(".ts", ".vibe") })))
      assert.equal(edited, proven ? original.replaceAll(".ts", ".vibe") : original)
      observations.push(mocks.length)
    }
  }
  for (const source of [
    'import vi from "vitest"', 'import * as vi from "vitest"', 'import { type vi } from "vitest"'
  ]) assert.deepEqual(parseImports(source + '\nvi.mock("./x")').filter(i => i.kind === "test-mock"), [])
  assert.deepEqual(observations, traces.mocks)
})

test("loader suffixes survive exact and wildcard migration through .vibe and .vibex", () => {
  for (const extension of ["vibe", "vibex"]) {
    const files = new Set(["src/main." + extension, "src/view/index." + extension, "src/view." + extension])
    for (const suffix of ["", "?raw", "#fragment", "?url#leaf", "#group?raw"]) {
      for (const key of ["#app/main", "#app/main.js", "#app/view/"]) {
        const target = key.endsWith("/") ? "src/view/index." + extension : "src/main." + extension
        assert.deepEqual(splitSpecifier(key + suffix), { path: key, suffix })
        const exact = { pattern: key, targets: ["absent", key.replace("#app/", "src/")] }
        const wildcard = { pattern: "#app/*", targets: ["absent/*", "src/*"] }
        const aliases = [wildcard, exact]
        const paths = Object.fromEntries(aliases.map(rule => [rule.pattern, rule.targets]))
        assert.equal(resolveAlias(key + suffix, paths, files), target)
        for (const rule of aliases) {
          const hit = resolveAliased("src/page.ts", key + suffix, files, () => [rule])
          assert.equal(hit.target, target)
          assert.equal(hit.exact, rule === exact)
        }
        assert.equal(resolveRelative("src/page.ts", key.replace("#app", ".") + suffix, files), target)
      }
    }
    const aliases = { "*": ["src/main"], "#app/*": ["src/view"], "#app/main": ["absent", "src/view/index"] }
    assert.equal(resolveAlias("#app/main", aliases, files), "src/view/index." + extension)
    assert.equal(resolveAlias("#app/else", aliases, files), "src/view." + extension)
  }
})

test("extensionless source resolution respects priority with bounded probes and lazy parsing", () => {
  const suffixes = ["ts", "tsx", "mts", "cts", "vibe", "vibex"]
  const paths = ["src/x.", "src/x/index."].flatMap(prefix => suffixes.map(extension => prefix + extension))
  const winners = []
  for (let mask = 0; mask < 1 << paths.length; mask++) {
    const present = new Set(paths.filter((_, i) => mask & (1 << i)))
    let probes = 0
    const hit = resolveFile("src/x", { has(path) { probes++; return present.has(path) } })
    const index = hit === undefined ? paths.length : paths.indexOf(hit)
    assert.equal(hit, [...present][0])
    assert.equal(probes, index + 1)
    winners.push(index)
  }
  assert.deepEqual(winners, traces.sourceChoices)
  let loads = 0
  const typescript = () => { loads++; return ts }
  const source = Array.from({ length: 1024 }, (_, i) => 'import "./x' + i + '.js"').join("\n")
  assert.equal(editableImports(typescript, "project.mts", source).length, 1024)
  assert.equal(loads, 0)
  assert.equal(editableImports(typescript, "project.vibex", source).length, 1024)
  assert.equal(loads, 1)
  assert.equal(resolveFile("src/x.mjs", new Set(["src/x.mts", "src/x.vibe"])), "src/x.mts")
})

test("inline module imports, exports and Bun mocks keep offsets next to regexes and comments", () => {
  for (const clause of ["import ", "import { value } from ", "export { value } from ", "mock.module("]) {
    for (const quote of ["'", '"']) {
      for (const gap of ["", " ", "\n"]) {
        const path = quote + "./old.ts" + quote
        const use = clause + path + (clause === "mock.module(" ? ", () => ({}))" : "")
        const code = "module Example {" + gap + use + ";}"
        const parts = ["const trailing = /\\/*$/", "/* " + code + " */", code, "// " + code.replaceAll("\n", " ")]
        const original = parts.join("\n")
        const imports = parseImports(original)
        assert.deepEqual(imports.map(({ specifier }) => specifier), ["./old.ts"])
        const updates = imports.map(({ start, end }) => ({ start, end, text: "./new.vibe" }))
        const rewritten = applyEdits(original, updates)
        parts[2] = code.replace("old.ts", "new.vibe")
        assert.equal(rewritten, parts.join("\n"))
        assert.equal(imports[0].start, original.indexOf("./old.ts", original.indexOf("*/\nmodule") + 3))
      }
    }
  }
})
