import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { defaultVSCodeVersion } from "./vscode-version.mjs"

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8")

test("the editor tests default to the minimum VS Code version both extensions support", () => {
  for (const file of ["../package.json", "./harness/package.json"]) {
    assert.equal(JSON.parse(read(file)).engines.vscode, `^${defaultVSCodeVersion}`, file)
  }
  assert.match(read("./run.mjs"), /version: process\.env\.VSCODE_VERSION \?\? defaultVSCodeVersion,/,
    "run.mjs must not pin a separate default version")
})
