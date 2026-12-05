// Chapter 004 reference twin: stock TypeScript and Effect at the versions
// cases/reference-install/package.json locks, loaded from the stock install.
import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { assertReferenceTypes, referenceToolchain } from "./test/cov-ch004-twin.mjs"
import { referenceVersions } from "./test/vip7-reference.mjs"
import { loadTypeScript } from "../../scripts/api-identity.mjs"

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cov-ch004-reference-test-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root }
}

// A stand-in package: typescript exports its version like the real module;
// effect is read only through effect/package.json.
function stockPackage(modules, name, version) {
  const root = path.join(modules, name)
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, version, main: "index.js" }))
  fs.writeFileSync(path.join(root, "index.js"), `module.exports = { version: ${JSON.stringify(version)} }\n`)
}

test("reference toolchain loads only the locked stock install", t => {
  const { root } = fixture(t)

  // Genuine: both packages at the locked versions inside the install.
  const genuine = path.join(root, "genuine/node_modules")
  stockPackage(genuine, "typescript", referenceVersions.typescript)
  stockPackage(genuine, "effect", referenceVersions.effect)
  const { require, ts } = referenceToolchain(genuine)
  assert.equal(ts.version, referenceVersions.typescript)
  assert.equal(ts, require("typescript"))
  assert.equal(fs.realpathSync(require.resolve("typescript")),
    fs.realpathSync(path.join(genuine, "typescript/index.js")))
  assert.equal(fs.realpathSync(require.resolve("effect/package.json")),
    fs.realpathSync(path.join(genuine, "effect/package.json")))
  assert.equal(require("effect/package.json").version, referenceVersions.effect)

  // Old pin: Effect 4.1.0 was the previous lock.
  const oldEffect = "4.1.0"
  assert.notEqual(oldEffect, referenceVersions.effect)
  const oldPin = path.join(root, "old-pin/node_modules")
  stockPackage(oldPin, "typescript", referenceVersions.typescript)
  stockPackage(oldPin, "effect", oldEffect)
  assert.throws(() => referenceToolchain(oldPin), error =>
    /stock Effect version/.test(error.message) && error.actual === oldEffect &&
    error.expected === referenceVersions.effect)

  const oldTypeScript = path.join(root, "old-typescript/node_modules")
  stockPackage(oldTypeScript, "typescript", "5.9.2")
  stockPackage(oldTypeScript, "effect", referenceVersions.effect)
  assert.throws(() => referenceToolchain(oldTypeScript), error =>
    /stock TypeScript version/.test(error.message) && error.actual === "5.9.2")

  // Parent: an ancestor node_modules supplies the package the install lacks.
  const parent = path.join(root, "parent/node_modules")
  stockPackage(parent, "effect", referenceVersions.effect)
  stockPackage(parent, "typescript", referenceVersions.typescript)
  const missingEffect = path.join(root, "parent/install/node_modules")
  stockPackage(missingEffect, "typescript", referenceVersions.typescript)
  assert.throws(() => referenceToolchain(missingEffect),
    /effect\/package\.json resolved to .*parent\/node_modules\/effect\/package\.json, outside the stock reference/)
  const missingTypeScript = path.join(root, "parent/other/node_modules")
  stockPackage(missingTypeScript, "effect", referenceVersions.effect)
  assert.throws(() => referenceToolchain(missingTypeScript),
    /typescript resolved to .*parent\/node_modules\/typescript\/index\.js, outside the stock reference/)
})

// VIP-27: "Compare the ordinary stock-`tsc` twin without adding generated
// tags to it." Only generated never contracts may be added to the output.
function declarations(t, before, after) {
  const { root } = fixture(t)
  for (const [side, source] of [["typescript/out", before], ["out", after]]) {
    fs.mkdirSync(path.join(root, side), { recursive: true })
    fs.writeFileSync(path.join(root, side, "main.d.ts"), source)
  }
  return root
}
test("chapter 004 comparison follows the current declaration identity rule", () => {
  const spec = fs.readFileSync(new URL("../../docs/design/src/001-functions.md", import.meta.url), "utf8")
  assert.ok(spec.includes("Compare the ordinary stock-`tsc` twin without adding generated tags to it."))
  assert.ok(spec.includes("the emitted declaration may add VIP-27’s generated `@throws {never}` contract where the twin has no authored throw contract"))
})
test("collection reference accepts generated contracts and rejects changed types or authored docs", t => {
  const ts = loadTypeScript()
  const signature = "export declare function read(s: Map<string, number>): Map<string, number>;"
  const native = "/** Reads the map. */\n" + signature
  const generated = "/** Reads the map.\n * @throws {never} */\n" + signature
  assert.doesNotThrow(() => assertReferenceTypes(ts, declarations(t, native, generated)))
  for (const changed of [
    generated.replaceAll("Map<string, number>", "Map<unknown, unknown>"),
    generated.replace("Reads the map.", "Different documentation."),
    generated.replace("@throws {never}", "@throws {unknown}"),
    generated.replace("@throws {never}", "@throws {never}\n * @deprecated added"),
  ]) {
    assert.throws(() => assertReferenceTypes(ts, declarations(t, native, changed)), /differences/)
  }
  assert.throws(() => assertReferenceTypes(ts, declarations(t,
    "/** @throws {unknown} */\n" + signature, "/** @throws {never} */\n" + signature)), /Doc-comment differences/)
})
test("collection reference property retains specialization under generated throw metadata", t => {
  const ts = loadTypeScript()
  const require = createRequire(new URL("../../docs/tools/package.json", import.meta.url))
  const fc = require("fast-check")
  fc.assert(fc.property(
    fc.constantFrom("Map<string, number>", "Map<number, string>", "Set<boolean>", "Set<string>"),
    fc.boolean(),
    (type, documented) => {
      const prose = documented ? "Reads this collection." : ""
      const before = (prose ? "/** " + prose + " */\n" : "") +
        "export declare function read(s: " + type + "): " + type + ";"
      const after = "/** " + prose + "\n * @throws {never} */\n" +
        "export declare function read(s: " + type + "): " + type + ";"
      assertReferenceTypes(ts, declarations(t, before, after))
      const erased = after.replaceAll(type, type.startsWith("Map") ? "Map<unknown, unknown>" : "Set<unknown>")
      assert.throws(() => assertReferenceTypes(ts, declarations(t, before, erased)), /Type differences/)
    }
  ), { numRuns: 8, seed: 70427 })
})

test("reference declaration comparison uses one pinned dependency environment", t => {
  const ts = loadTypeScript()
  const source = 'import type { Value } from "collection-reference"; export declare function read(): Value;'
  const dir = declarations(t, source, source.replace("export declare function", "/** @throws {never} */\nexport declare function"))
  const modules = path.join(dir, "reference/node_modules")
  function dependency(parent, version, property) {
    const root = path.join(parent, "collection-reference")
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, "package.json"),
      JSON.stringify({ name: "collection-reference", version, types: "index.d.ts" }))
    fs.writeFileSync(path.join(root, "index.d.ts"),
      "export interface Value { value: string }\ndeclare global { interface ReferenceAmbient { " + property + ": string } }")
  }
  dependency(modules, "1.0.0", "stock")
  dependency(path.join(dir, "node_modules"), "1.1.0", "runtime")
  dependency(path.join(dir, "typescript/node_modules"), "1.0.0", "stock")
  assert.doesNotThrow(() => assertReferenceTypes(ts, dir, modules))
})


// VIP-27 permits only the generated never tag; negation keeps native union types.
test("negation union declarations preserve types and authored comments", t => {
  const ts = loadTypeScript()
  const require = createRequire(new URL("../../docs/tools/package.json", import.meta.url))
  const fc = require("fast-check")
  fc.assert(fc.property(
    fc.constantFrom("Date | { kind: string }", "string | number", '"a" | "b" | null | undefined'),
    fc.boolean(),
    (type, documented) => {
      const description = documented ? "Returns the narrowed value." : ""
      const signature = "export declare function narrow(value: " + type + "): " + type + ";"
      const before = (description ? "/** " + description + " */\n" : "") + signature
      const after = "/** " + description + "\n * @throws {never} */\n" + signature
      assertReferenceTypes(ts, declarations(t, before, after))
      for (const changed of [
        after.replace("@throws {never}", "@throws {unknown}"),
        after.replace(": " + type + ";", ": unknown;"),
        after.replace("@throws {never}", "@throws {never}\n * @deprecated changed"),
      ]) assert.throws(() => assertReferenceTypes(ts, declarations(t, before, changed)), /differences/)
    }
  ), { seed: 270007, numRuns: 12 })
})

test("generated nested callable contracts preserve callbacks, methods and constructor types", t => {
  const ts = loadTypeScript()
  const fc = createRequire(new URL("../../docs/tools/package.json", import.meta.url))("fast-check")
  const shapes = [
    ["export declare function each(f: () => number): Promise<void>;",
     "/** @throws {never} */\nexport declare function each(f: /** @throws {never} */ () => number): Promise<void>;"],
    ["export declare class Box { read(): number; }",
     "export declare class Box {\n/** @throws {never} */ read(): number; }"],
    ["export interface Handlers { onClick?: () => number; }",
     "export interface Handlers {\n/** @throws {never} */ onClick?: () => number; }"],
    ["export declare const Default: { new(): { value: number } };",
     "export declare const Default: {\n/** @throws {never} */ new(): { value: number } };"],
  ]
  fc.assert(fc.property(fc.constantFrom(...shapes), fc.boolean(), (shape, singleFile) => {
    const [before, after] = shape.map(text => text.replaceAll("\\n", "\n"))
    const root = declarations(t, before, after)
    const sources = singleFile ? { before: "typescript/out/main.d.ts", after: "out/main.d.ts" } : undefined
    assertReferenceTypes(ts, root, undefined, sources)
    fs.writeFileSync(path.join(root, "out/main.d.ts"), after.replaceAll("number", "string"))
    assert.throws(() => assertReferenceTypes(ts, root, undefined, sources), /Type differences/)
    fs.writeFileSync(path.join(root, "out/main.d.ts"), after.replaceAll("@throws {never}", "@throws {unknown}"))
    assert.throws(() => assertReferenceTypes(ts, root, undefined, sources), /Doc-comment differences/)
  }), { seed: 27192, numRuns: 12, examples: shapes.map(shape => [shape, true]) })
})
