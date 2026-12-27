import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { archive, historical, proofTraces, scratch, ts } from "./archive.mjs"

const folder = ".smithers/flows/migrate/lib"
const { excludePrivateModules } = await archive(folder, ["private-module-exports"])("private-module-exports")

// The top-level pack driver imports the entire migration workflow. Extract
// these self-contained declarations verbatim with only their Node imports.
async function packing() {
  const source = ts.createSourceFile("pack-policy.mjs", historical(folder + "/pack-policy.mjs"),
    ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const names = new Set([
    "receiptPath", "publicDir", "start", "end", "digest", "textAt", "routed", "syncPackPolicy",
    "withPackingScope", "isSidecar", "sidecarExclusions", "excludeSidecars", "exportConditionSurface",
    "comparePacks", "parseTarSize", "readTarEntries", "materializePackArchive"
  ])
  const selected = source.statements.filter(node => {
    if (ts.isImportDeclaration(node)) return node.moduleSpecifier.text.startsWith("node:")
    const id = ts.isVariableStatement(node) ? node.declarationList.declarations[0].name : node.name
    return id && names.delete(id.text)
  })
  assert.deepEqual([...names], [])
  const { write } = scratch()
  return import(pathToFileURL(write("packing.mjs", selected.map(node => node.getText(source)).join("\n"))))
}

const { syncPackPolicy, withPackingScope, excludeSidecars, exportConditionSurface,
  comparePacks, materializePackArchive } = await packing()
const traces = proofTraces()

test("the packed consumer gets the emitted runtime but no source sidecars or policy receipts", t => {
  const { root, write } = scratch(t)
  for (const files of [undefined, ["dist"]]) {
    const prefix = files ? "listed" : "ignored"
    const cwd = join(root, prefix)
    const pkg = { name: "archive-fixture", version: "1.0.0", type: "module", files,
      exports: { ".": { types: "./dist/index.d.ts", default: "./.vibelang/js/index.js" } } }
    write(prefix + "/.gitignore", ".vibelang/\nprivate.txt\n")
    write(prefix + "/private.txt", "local fixture")
    write(prefix + "/.vibelang/js/.gitignore", "*.js\n")
    write(prefix + "/.vibelang/js/index.js", "export const answer = 42")
    write(prefix + "/.vibelang/cache/item.json", {})
    const declaration = "export declare const answer: number"
    write(prefix + "/dist/index.d.ts", declaration)
    write(prefix + "/dist/view.d.vibe.ts", "obsolete")
    write(prefix + "/dist/view.d.vibex.ts", "obsolete")
    const long = "dist/" + "component".repeat(16) + ".js"
    write(prefix + "/" + long, "export default 7")
    assert.equal(syncPackPolicy(cwd, pkg).changed, true)
    assert.equal(syncPackPolicy(cwd, pkg).changed, false)
    assert.ok(excludeSidecars(cwd, pkg).length > 0)
    assert.deepEqual(excludeSidecars(cwd, pkg), [])
    write(prefix + "/package.json", pkg)
    const command = ["pack", "--silent", "--ignore-scripts", "--offline", "--pack-destination", root]
    const npm = process.env.npm_execpath
    const name = execFileSync(npm ? process.execPath : "npm", npm ? [npm, ...command] : command,
      { cwd, encoding: "utf8" }).trim()
    const packed = materializePackArchive(join(root, name), join(root, "consumer", prefix))
    // The archived reopen rule can also include nested ignore files in npm 11.
    // Record them separately from the code, declarations, and policy receipts.
    const nested = packed.files.filter(name => /^\.vibelang\/js\/\.(git|npm)ignore$/.test(name))
    if (nested.length) t.diagnostic("npm packed nested ignore files: " + nested.join(", "))
    assert.deepEqual(packed.files.filter(file => !nested.includes(file)),
      [".vibelang/js/index.js", long, "dist/index.d.ts", "package.json"].sort())
    assert.equal(readFileSync(join(packed.directory, long), "utf8"), "export default 7")
    assert.equal(readFileSync(join(packed.directory, "dist/index.d.ts"), "utf8"), declaration)
    const answer = execFileSync(process.execPath, ["--input-type=module", "-e",
      'import { answer } from "archive-fixture"; console.log(answer)'], { cwd: packed.directory, encoding: "utf8" })
    assert.equal(answer.trim(), "42")
    delete pkg.exports
    assert.equal(syncPackPolicy(cwd, pkg).changed, true)
    assert.equal(syncPackPolicy(cwd, pkg).changed, false)
    assert.equal(existsSync(join(cwd, ".vibelang/js/.npmignore")), false)
    assert.equal(pkg.files?.includes(".vibelang/js") ?? false, false)
    if (!files) assert.match(readFileSync(join(cwd, ".npmignore"), "utf8"), /private\.txt/)
  }
})

test("only recorded renames preserve a package when public conditions and types stay unchanged", () => {
  const observations = []
  const before = { files: ["src/view.tsx"], ...exportConditionSurface({
    exports: { ".": { types: "./dist/view.d.ts", default: "./dist/view.js" } }
  }) }
  const baseline = { packages: { root: before } }
  assert.equal(comparePacks(undefined, baseline).ok, false)
  assert.equal(comparePacks(baseline, { packages: {} }).ok, false)
  for (let mask = 0; mask < 128; mask++) {
    const target = mask & 1 ? "src/view.vibex" : "src/view.tsx"
    const files = [target]
    if (mask & 4) files.push("src/view.d.vibex.ts")
    const fallback = mask & 8 ? "./src/view.vibex" : "./dist/view.js"
    const conditions = mask & 16 ? { default: fallback, types: "./dist/view.d.ts" } :
      { types: "./dist/view.d.ts", default: fallback }
    if (mask & 32) conditions["vibelang-source"] = "./src/view.tsx"
    const after = { files, sidecarTargets: mask & 64 ? ["./src/view.d.vibe.ts"] : [],
      ...exportConditionSurface({ exports: "./hidden.js", publishConfig: { exports: { ".": conditions } } }) }
    const result = comparePacks(baseline, { packages: { root: after } },
      { root: mask & 2 ? ["src/view.vibex"] : [] })
    assert.equal(result.ok, mask === 0 || mask === 2 || mask === 3)
    observations.push(result.ok)
  }
  assert.deepEqual(observations, traces.pack)
  const skipped = { packages: {}, skipped: { root: { reason: "upstream-pack-failed" } } }
  assert.equal(comparePacks(skipped, baseline).ok, true)
})

test("private companions stay excluded across re-emits without hiding authored modules", t => {
  const { root, write } = scratch(t)
  const decisions = []
  for (let mask = 0; mask < 32; mask++) {
    const ext = mask & 1 ? "vibex" : "vibe"
    const stem = "./view" + mask + "." + ext
    const key = stem + ".helper"
    const wildcard = { "./*": "./.vibelang/js/*.js" }
    const pkg = { exports: { ...wildcard }, publishConfig: { exports: { ...wildcard } } }
    if (mask & 2) write(key + ".ts", "export const local = true")
    if (mask & 4) pkg.exports[key] = "./owned.js"
    const original = structuredClone(pkg)
    const source = mask & 8 ? "./other.vibe" : stem
    const output = (mask & 16 ? "./dist/" : "./.vibelang/js/") + key.slice(2) + ".js"
    const records = [{ source, output }]
    excludePrivateModules(root, pkg, records)
    assert.equal(excludePrivateModules(root, pkg, records).changed, false)
    const eligible = !(mask & (2 | 8 | 16))
    assert.equal(pkg.exports[key] === null, eligible && !(mask & 4))
    assert.equal(pkg.publishConfig.exports[key] === null, eligible)
    decisions.push([pkg.exports[key] === null, pkg.publishConfig.exports[key] === null])
    excludePrivateModules(root, pkg, [], { restore: true })
    assert.deepEqual(pkg, original)
  }
  assert.deepEqual(decisions, traces.privateOutputs)
})

test("the migration journal retains policy files and the latest proof for each emitted file", () => {
  let record = { emittedJs: [{ packingFiles: ["initial"], generatedFiles: [{ file: "main", id: 0 }] }] }
  for (let i = 1; i <= 256; i++) {
    const emit = [{ packingFiles: ["pkg" + i % 8, "shared"], generatedFiles: [{ file: "main", id: i }] }]
    record = withPackingScope(record, emit)
    assert.deepEqual(record.generatedFiles, [{ file: "main", id: i }])
    assert.equal(record.packingFiles.length, Math.min(i, 8) + 2)
    assert.deepEqual(withPackingScope(record, emit), record)
  }
  assert.ok(record.packingFiles.includes("initial"))
})
