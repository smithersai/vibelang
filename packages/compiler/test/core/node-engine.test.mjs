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

function checkProofSteps(workflow) {
  const steps = workflow.replaceAll("\r\n", "\n").split("\n      - ")
  const lean = steps.findIndex(step => step.includes("leanprover/lean-action@"))
  assert.ok(lean >= 0, "install Lean before comparing traces")
  assert.match(steps[lean], /if: runner\.os == 'Linux'/)
  assert.match(steps[lean], /lake-package-directory: verify\/lean/)
  const linux = "${{ runner.os == 'Linux' && '1' || '0' }}"
  for (const [name, flag] of [["compiler", "PROJECT"], ["create-vibelang", "STARTER"]]) {
    const run = steps.findIndex(step => step.startsWith(`run: npm test --prefix packages/${name}\n`))
    assert.ok(run > lean, name)
    assert.ok(steps[run].includes(`VIBELANG_CHECK_${flag}_PROOF: ${linux}`), name)
  }
}

test("Linux CI checks compiler and starter results against the Lean models", () => {
  const workflow = read(".github/workflows/core.yml")
  for (const newline of ["\n", "\r\n"]) {
    checkProofSteps(workflow.replaceAll(/\r?\n/g, newline))
  }
})
