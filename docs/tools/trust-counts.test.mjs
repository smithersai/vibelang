// Tests for trust-counts.mjs, the script behind the counts on docs/user/src/trust.md. Run: node --test docs/tools/trust-counts.test.mjs
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { caseKind, countCases, countConversions, countFork, importsEffect } from "./trust-counts.mjs"

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trust-counts-"))
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  return root
}

test("a case is counted once, under the first check the harness reaches", () => {
  const root = tree({
    "a.fail/tsconfig.json": "{}", "a.fail/main.vibe": "// expect: EK9201\n",
    "b/tsconfig.json": "{}", "b/main.vibe": "// expect-result: 1\n", "b/run.mjs": "",
    "c/tsconfig.json": "{}", "c/main.vibe": "// expect-result: 1\n",
    "d/tsconfig.json": "{}", "d/main.vibe": "", "d/expected/stdout.txt": "", "d/typescript/tsconfig.json": "{}",
    "e/tsconfig.json": "{}", "e/main.vibe": "// expect-clean\n", "e/typescript/tsconfig.json": "{}",
    "f/tsconfig.json": "{}", "f/main.vibe": "// expect-clean\n", "f/expected/out.js": "",
    "g.fail/tsconfig.json": "{}", "g.fail/main.vibe": "", "g.fail/run.mjs": "", "g.fail/expected/diagnostics.txt": "",
    "not-a-case/main.vibe": "// expect: EK1\n",
  })
  assert.deepEqual(["a.fail", "b", "c", "d", "e", "f", "g.fail"].map((name) => caseKind(path.join(root, name))),
    ["failing", "runner", "runnable", "output", "twin", "clean", "runner"])
  const counts = countCases(root)
  assert.equal(counts.cases, 7)
  assert.deepEqual(counts.kinds, { failing: 1, runner: 2, runnable: 1, output: 1, twin: 1, clean: 1, none: 0 })
  assert.equal(counts.runMjs, 2)
  assert.equal(counts.runnerWithExpectResult, 1)
  assert.equal(counts.emitted, 1)
  assert.equal(counts.diagnostics, 1)
  assert.equal(counts.twins, 2)
  assert.equal(counts.failNamed, 2)
  assert.deepEqual(counts.failNamedByKind, { failing: 1, runner: 1 })
})

test("an Effect import is a module specifier, not a substring", () => {
  assert.equal(importsEffect(`import x from "effective-config"\n`), false)
  assert.equal(importsEffect(`import { Effect }\n  from\n  "effect"\n`), true)
  assert.equal(importsEffect(`export * from "effect/Schema"\n`), true)
  assert.equal(importsEffect(`import { NodeRuntime } from '@effect/platform-node'\n`), true)
  assert.equal(importsEffect(`// import { Effect } from "effect"\nconst s = "from 'effect'"\n`), false)
  assert.equal(importsEffect(`const e = await import("effect")\n`), true)
})

test("only a TypeScript file with a Vibe file at its path counts as converted", () => {
  const base = ["src/a.ts", "src/b.tsx", "src/unused.ts", "src/kept.ts", "src/old.vibe", "src/types.d.ts"]
  const head = ["src/a.vibe", "src/b.vibex", "src/kept.ts", "src/new.vibe", "src/fresh.vibe"]
  assert.deepEqual(countConversions(base, head), { converted: 2, deletedWithoutVibe: 1, vibeWithoutBase: 2 })
})

test("a fork count skips dependencies and test files", () => {
  const root = tree({
    "src/a.vibe": "one\ntwo\n", "src/b.ts": `import { Effect } from "effect"\n`,
    "src/c.ts": `import x from "effective-config"\n`, "src/a.test.ts": `import { a } from "./a.vibe"\nimport "effect"\n`,
    "node_modules/effect/index.ts": `import "effect"\n`, "node_modules/x/y.vibe": "\n",
  })
  assert.deepEqual(countFork(root, ["src/a.ts", "src/b.ts", "node_modules/x/y.ts"]), {
    vibeFiles: 1, vibeLines: 2, converted: 1, deletedWithoutVibe: 0, vibeWithoutBase: 0,
    effectTypeScriptSources: 1, testFiles: 1, testFilesImportingVibe: 1,
  })
})
