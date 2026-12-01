// A loader selects a module's diagnostics once per module it loads, against
// the same compile's files and diagnostics. Loading a project with warnings
// must not resolve every file the program lists on each load: a program
// lists thousands of library declarations, and each resolution is a series
// of filesystem calls.
import { strict as assert } from "node:assert"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { test } from "node:test"

test("diagnosticsForFile resolves each loaded module and each diagnostic, not every listed file", async () => {
  const files = Array.from({ length: 200 }, (_, index) => `/app/src/m${index}.vibe`)
  const warnings = files.slice(0, 50).map((file) => ({ file, code: 4832, category: "warning", line: 1, column: 1, text: "" }))
  const original = fs.realpathSync
  let calls = 0
  fs.realpathSync = (path, ...rest) => {
    calls++
    return original(path, ...rest)
  }
  syncBuiltinESMExports()
  try {
    const { diagnosticsForFile } = await import(`../diagnostics.mjs?cost=${Date.now()}`)
    for (const file of files) diagnosticsForFile(warnings, file, files)
    assert.deepEqual(diagnosticsForFile(warnings, files[3], files).map(({ file }) => file), [files[3]])
    assert.deepEqual(diagnosticsForFile(warnings, files[120], files), [])
    assert.ok(calls <= files.length + warnings.length + 4, `${calls} realpath calls for ${files.length} loads of a ${files.length}-file compile`)
  } finally {
    fs.realpathSync = original
    syncBuiltinESMExports()
  }
})
