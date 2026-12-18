import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const root = new URL("../../../../", import.meta.url)
const read = path => readFileSync(new URL(path, root), "utf8")

test("the compiler and starter use patched Node releases covered by CI", () => {
  const workflow = read(".github/workflows/core.yml")
  const versions = ["22.24.0", "24.24.0", "26.15.1"]
  for (const version of versions) assert.ok(workflow.includes(`node: ${version} }`), version)
  const range = `^${versions[0]} || ^${versions[1]} || >=${versions[2]}`
  for (const name of ["compiler", "create-vibelang"]) {
    const manifest = JSON.parse(read(`packages/${name}/package.json`))
    assert.equal(manifest.engines.node, range, name)
  }
})
