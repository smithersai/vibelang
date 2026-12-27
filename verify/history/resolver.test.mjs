import assert from "node:assert/strict"
import { join, relative } from "node:path"
import test from "node:test"
import { archive, proofTraces, scratch } from "./archive.mjs"

const load = archive("packages/compiler", ["relative-imports", "paths-imports"])
const { extensionlessImport, namesExistingFile, pathSpecifier } = await load("relative-imports")
const { aliasImport, forgetPaths, jsxOf, rootDirsOf } = await load("paths-imports")

test("relative and aliased native modules agree on file preference, indexes and case-sensitive paths", t => {
  const { root, write } = scratch(t)
  const config = write("tsconfig.json", { compilerOptions: { paths: { "@/*": ["unused/*", "src/*"] } } })
  const candidates = ["widget", "widget/index"].flatMap(stem =>
    [".ts", ".tsx", ".vibe", ".vibex", ".d.ts", ".js", ".jsx"].map(ext => join(root, "src", stem + ext)))
  // Cover every possible presence vector for the fourteen candidates. The
  // resolver must stop at the first hit and never probe past a named suffix.
  const selections = []
  for (let mask = 0; mask < 1 << candidates.length; mask++) {
    const present = new Set(candidates.filter((_, i) => mask & (1 << i)))
    const [expected] = present
    const probes = []
    const fileExists = path => { probes.push(path); return present.has(path) }
    const actual = extensionlessImport(root, "./src/widget", fileExists)
    assert.equal(actual, expected)
    selections.push(actual ? candidates.indexOf(actual) : candidates.length)
    assert.equal(probes.length, expected ? candidates.indexOf(expected) + 1 : candidates.length)
    assert.equal(aliasImport(config, "@/widget", { fileExists }), expected)
  }
  assert.deepEqual(selections, proofTraces().selections)
  for (const suffix of [".ts", ".tsx", ".vibe", ".vibex", ".json", ".d.ts", ".mjs"]) {
    assert.equal(extensionlessImport(root, "./src/widget" + suffix, () => assert.fail("named import was probed")), undefined)
  }
  write("src/widget/index.vibex", "export const x = 1")
  assert.equal(aliasImport(config, "@/widget"), join(root, "src/widget/index.vibex"))
  write("src/widget/package.json", { type: "module" })
  assert.equal(aliasImport(config, "@/widget"), undefined)
  assert.equal(extensionlessImport(root, "./src/widget"), undefined)
  for (const path of ["./x", "../x", "/x", "C:\\x"]) assert.ok(pathSpecifier.test(path))
  for (const path of ["@/x", "library", "node:path"]) assert.ok(!pathSpecifier.test(path))
})

test("JSONC inheritance retains JSX mode and each consumer's own root directory", t => {
  const { root, write } = scratch(t)
  const configText = (jsx) => '\uFEFF{/*before*/"compilerOptions":{"jsx":"' + jsx +
    '","rootDirs":["${configDir}/src","generated"],"paths":{"@/*":["./src/*"],"@/feature/*":["./special/*"],},},// tail\n}'
  write("settings/base.json", configText("preserve"))
  const exact = write("settings/special/module.vibex", "export {}")
  write("settings/src/feature/module.ts", "export {}")
  const children = []
  for (let i = 0; i < 32; i++) {
    const folder = "app" + i
    const config = write(folder + "/tsconfig.json", { extends: "../settings/base" })
    children.push(config)
    assert.equal(jsxOf(config), "preserve")
    assert.deepEqual(rootDirsOf(config), [join(root, folder, "src"), join(root, "settings/generated")])
    assert.equal(aliasImport(config, "@/feature/module"), exact)
  }
  write("settings/base.json", configText("react-jsx"))
  forgetPaths()
  for (const child of children.reverse()) assert.equal(jsxOf(child), "react-jsx")
})

test("sidecar fallbacks respect the importer mode and asset queries", t => {
  const { root, write } = scratch(t)
  const config = write("tsconfig.json", { compilerOptions: { paths: {
    "written": ["./lib/x.vibe"], "migrated": ["./lib/x.ts"], "asset": ["./lib/asset.json"]
  } } })
  const sidecar = write("lib/x.d.ts", "export declare const x: number")
  assert.equal(aliasImport(config, "written"), sidecar)
  assert.equal(aliasImport(config, "migrated"), undefined)
  const native = write("lib/x.vibe", "export const x = 42")
  assert.equal(aliasImport(config, "written"), native)
  assert.equal(aliasImport(config, "migrated", { migratedTypeScript: true }), native)
  const asset = write("lib/asset.json", {})
  assert.equal(aliasImport(config, "asset"), asset)
  for (const query of ["?raw", "?url"]) {
    assert.equal(namesExistingFile(root, relative(root, asset), query), true)
    assert.equal(namesExistingFile(root, "lib", query), false)
  }
  assert.equal(namesExistingFile(root, "lib/asset.json", ""), false)
})
