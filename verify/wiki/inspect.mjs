import assert from "node:assert/strict"
import { dirname, resolve } from "node:path"
import * as Filegroup from "@smthrs/targets/Filegroup"
import * as Target from "@smthrs/targets/Target"
import { Package as Tools } from "./.smithers/PACKAGE.ts"
import { Package as Root } from "./PACKAGE.ts"
import { compileProjectSync } from "vibelang/project"

const root = process.cwd()
const suite = Tools["wiki-sources"]
for (const name of ["wiki-check", "wiki-test"]) {
  assert.ok(Target.metadata(Tools[name]).dependencies.includes(suite), name)
}
const group = Target.metadata(suite)
assert.ok(group.attrs.srcs.includes(Root["wiki-notes"]))
const declared = Filegroup.sources(group.attrs, {
  sourceFile: group.sourceFile, packageDirectory: dirname(group.sourceFile)
})
const notes = declared.filter(item => item.source._tag === "Glob")
assert.equal(notes.length, 1)
const [{ base, source }] = notes
assert.equal(resolve(base), root)
assert.equal(source.pattern, "docs/wiki/**/*.md")
const entries = await Filegroup.expand(root, [source])
assert.ok(entries.every(entry => entry.digest !== null))

// The build planner needs a synchronous result from its compiler peer.
const result = compileProjectSync({
  root, compiler: process.env.VIBELANG_ARCHIVED_COMPILER,
  project: resolve("tsconfig.json"), cache: false
})
assert.deepEqual(result.errors, [])
assert.match(result.outputs.get(resolve("main.vibe")).code, /answer\s*=\s*42/)
console.log(JSON.stringify(entries.map(item => item.path).sort()))
