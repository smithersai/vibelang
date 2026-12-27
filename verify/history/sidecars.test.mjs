import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { archive, proofTraces, scratch, ts } from "./archive.mjs"

const load = archive(".smithers/flows/migrate/lib", ["sidecar-config", "declaration-redirects", "util"])
const { sidecarSettings, sidecarPath, removeSupersededSidecars, sidecarConfigIn } = await load("sidecar-config")
const { redirectOption, enableSourceRedirect, wireDeclarationRedirects } = await load("declaration-redirects")
const { isDeclarationFile } = await load("util")
const traces = proofTraces()

test("sidecar inheritance distinguishes the declaring file and selected project", t => {
  const { root, write } = scratch(t)
  const config = write("app/tsconfig.json", { extends: ["../base/first", "../base/last"] })
  write("app/jsconfig.json", {})
  assert.equal(sidecarConfigIn(join(root, "app")), config)
  const preferred = write("app/vibe.config.json", {})
  assert.equal(sidecarConfigIn(join(root, "app")), preferred)
  write("base/first.json", { vibe: { sidecarDir: "fallback" } })
  for (const value of [undefined, "types", "${configDir}/types", "sub/${configDir}/types"]) {
    write("base/last.json", { vibe: { sidecarDir: value } })
    const settings = sidecarSettings(config, ts, undefined, { directoryOnly: true })
    assert.equal(settings.declaringFile, join(root, "base", value ? "last.json" : "first.json"))
    assert.equal(settings.directory, value?.startsWith("${configDir}") ?
      join(root, "app/types") : join(root, "base", value ?? "fallback"))
  }
  write("base/last.json", { extends: "../app/tsconfig" })
  assert.equal(sidecarSettings(config, ts, undefined, { directoryOnly: true }).value, "fallback")
  write("base/last.json", { vibe: { sidecarDir: false } })
  assert.throws(() => sidecarSettings(config, ts), /sidecarDir must be a path string/)
})

test("redirect overrides are local, lossless and idempotent in inherited JSONC", t => {
  const { root, write } = scratch(t)
  const observed = []
  for (let mask = 0; mask < 16; mask++) {
    const folder = "case" + mask + "/"
    const ownBase = !!(mask & 1)
    const baseValue = !!(mask & 2)
    const explicit = !!(mask & 4)
    const childValue = !!(mask & 8)
    const base = folder + "base.json"
    const child = folder + "app/tsconfig.json"
    const values = explicit ? '"' + redirectOption + '":' + childValue + ',' : ""
    const original = '{"extends":"../base.json", "compilerOptions":{ /*keep*/ ' + values + '"strict":true,}}'
    const baseFile = write(base, { compilerOptions: { [redirectOption]: baseValue } })
    const appFile = write(child, original)
    const configs = ownBase ? [child, base] : [child]
    const changed = () => wireDeclarationRedirects({ root, ts, configs }).changed
    const edits = changed()
    const rewritesBase = baseValue && ownBase
    const rewritesChild = explicit ? childValue : baseValue && !ownBase
    assert.equal(edits.includes(base), rewritesBase)
    assert.equal(edits.includes(child), rewritesChild)
    observed.push([edits.includes(base), edits.includes(child)])
    assert.deepEqual(changed(), [])
    assert.equal(ts.readConfigFile(baseFile, ts.sys.readFile).config.compilerOptions[redirectOption], baseValue && !ownBase)
    const parsed = ts.getParsedCommandLineOfConfigFile(appFile, {}, ts.sys)
    assert.equal(parsed.options[redirectOption], false)
    assert.equal(parsed.options.strict, true)
    assert.match(readFileSync(appFile, "utf8"), /\/\*keep\*\//)
    if (!rewritesChild) assert.equal(readFileSync(appFile, "utf8"), original)
  }
  for (const input of ['{"compilerOptions":false}', "{", "[]"]) {
    assert.equal(enableSourceRedirect(input, ts, { inherited: true }), input)
  }
  assert.deepEqual(observed, traces.redirects)
})

test("native declarations use the common source root, including imported Vibex indexes", t => {
  const { root, write } = scratch(t)
  const config = write("app/tsconfig.json", {
    files: ["src/task.vibe"], vibe: { sidecarDir: "types" },
    compilerOptions: { allowArbitraryExtensions: true, jsx: "preserve", module: "NodeNext" }
  })
  const entry = write("app/src/task.vibe", 'import "../../lib/widgets"; import "../../lib/name.vibe"')
  const widget = write("lib/widgets/index.vibex", "export const item = <div/>")
  const name = write("lib/name.vibe", "export const label = 1")
  write("lib/name.d.vibe.ts", "export declare const label: string")
  const settings = sidecarSettings(config, ts)
  assert.equal(settings.sourceRoot, root)
  assert.equal(settings.outside, true)
  assert.deepEqual(settings.sources.sort(), [entry, widget, name].sort())
  for (const [source, destination] of [[entry, "app/src/task.d.vibe.ts"],
    [widget, "lib/widgets/index.d.vibex.ts"], [name, "lib/name.d.vibe.ts"]]) {
    const declaration = sidecarPath(source, settings)
    assert.equal(declaration, join(root, "app/types", destination))
    assert.equal(isDeclarationFile(declaration), true)
    assert.equal(isDeclarationFile(source), false)
  }
  const outside = join(root, "src-other/foreign.vibex")
  assert.equal(sidecarPath(outside, { ...settings, sourceRoot: join(root, "src") }),
    join(root, "src-other/foreign.d.vibex.ts"))
})

test("cleanup protects selected outputs, untracked declarations and directories in either project order", t => {
  const { root, write } = scratch(t)
  const decisions = []
  for (let mask = 0; mask < 32; mask++) {
    const dir = "case" + mask
    const tracked = !!(mask & 1)
    const protectedOutput = !!(mask & 2)
    const directory = !!(mask & 4)
    const ext = mask & 8 ? "vibex" : "vibe"
    const stale = "src/entry.d." + ext + ".ts"
    const source = "src/entry." + ext
    write(dir + "/" + source, "export const x = 42")
    const retained = write(dir + "/" + stale + (directory ? "/keep" : ""), "preserve")
    const configs = ["tsconfig.json"]
    write(dir + "/tsconfig.json", {
      compilerOptions: { rootDir: "src" }, vibe: { sidecarDir: "types" }, files: [source]
    })
    if (protectedOutput) {
      configs.push("other.json")
      write(dir + "/other.json", {
        compilerOptions: { rootDir: "src" }, vibe: { sidecarDir: "src" }, files: [source]
      })
    }
    if (mask & 16) configs.reverse()
    const run = () => removeSupersededSidecars(join(root, dir), tracked ? [source, source] : [], configs, ts)
    const remove = tracked && !protectedOutput && !directory
    assert.deepEqual(run(), remove ? [stale] : [])
    decisions.push(!existsSync(retained))
    if (!remove) assert.equal(readFileSync(retained, "utf8"), "preserve")
    assert.deepEqual(run(), [])
  }
  assert.deepEqual(decisions, traces.removals)
})

test("explicit roots clean a large batch without constructing a TypeScript program", t => {
  const { root, write } = scratch(t)
  const tracked = [], expected = []
  for (let i = 0; i < 256; i++) {
    const ext = i % 2 ? "vibe" : "vibex"
    const base = "src/group" + (i % 7) + "/file" + i
    tracked.push(base + "." + ext)
    expected.push(base + ".d." + ext + ".ts")
    write(tracked.at(-1), "export const id = " + i)
    write(expected.at(-1), "stale")
  }
  const config = write("tsconfig.json", {
    compilerOptions: { rootDir: "src" }, files: tracked, vibe: { sidecarDir: "types" }
  })
  let programs = 0
  const measured = { ...ts, createProgram(...args) {
    programs++
    return ts.createProgram(...args)
  } }
  assert.deepEqual(removeSupersededSidecars(root, tracked, ["tsconfig.json"], measured), expected.sort())
  assert.equal(programs, 0)
  // Positive control for the counter. An inferred source boundary needs the graph.
  const inferred = sidecarSettings(config, measured, JSON.stringify({
    files: tracked.slice(0, 2), vibe: { sidecarDir: "types" }
  }), { sourceRootOnly: true })
  assert.equal(inferred.sourceRoot, join(root, "src"))
  assert.equal(programs, 1)
})
