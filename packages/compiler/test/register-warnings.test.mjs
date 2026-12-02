import { requireOrSkip } from "./prerequisites.mjs"
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { diagnosticsForFile, reportWarnings } from "../diagnostics.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const register = fileURLToPath(new URL("../register.mjs", import.meta.url))
const native = process.env.VIBELANG_BINARY || join(repo, "typescript/built/local/tsc")
const effect = join(process.env.EFFECT_NODE_MODULES || join(repo, "experiments/node_modules"), "effect")
const fallbackEffect = join(repo, "packages/runtime/node_modules/effect")
const effectDir = existsSync(effect) ? effect : fallbackEffect
const runtime = join(repo, "packages/runtime")
const missing = [native, effectDir, join(runtime, "dist/index.js")].find((path) => !existsSync(path))
const skip = requireOrSkip(missing !== undefined && `run sh scripts/build-vibelang.sh first; missing ${missing}`)

test("diagnosticsForFile never leaks warnings or errors from unrelated source files even when unlisted", () => {
  const a = "/workspace/apps/server/src/a.vibe"
  const b = "/workspace/apps/server/src/b.vibe"
  const unlistedSource = "/workspace/packages/contracts/src/unrelated.vibe"
  const config = "/workspace/apps/server/tsconfig.json"
  const diagnostics = [
    { file: a, line: 1, column: 1, category: "warning", code: "EK3889", text: "own warning" },
    { file: b, line: 2, column: 1, category: "warning", code: "EK3889", text: "sibling warning" },
    { file: unlistedSource, line: 3, column: 1, category: "warning", code: "EK38130", text: "other workspace package warning" },
    { file: config, line: 1, column: 1, category: "error", code: "TS5024", text: "config error" },
    { category: "warning", code: "TS5110", text: "global warning" }
  ]
  const selected = diagnosticsForFile(diagnostics, a, [a, b])
  assert.deepEqual(
    selected.map((d) => d.text),
    ["own warning", "config error", "global warning"],
    "only the imported file's diagnostics and genuine non-source global diagnostics are selected"
  )
})

test("reportWarnings respects mode (none, file, all) and caps per-file spam", () => {
  const a = "/project/src/a.vibe"
  const b = "/project/src/b.vibe"
  const unlisted = "/project/other/c.vibe"
  const manyA = Array.from({ length: 25 }, (_, i) => ({
    file: a, line: i + 1, column: 1, category: "warning", code: "EK3889", text: `warn-${i}`
  }))
  const warnB = { file: b, line: 1, column: 1, category: "warning", code: "EK38130", text: "warn-b" }
  const warnC = { file: unlisted, line: 1, column: 1, category: "warning", code: "EK38130", text: "warn-c" }
  const base = { files: [a, b], errors: [], warnings: [...manyA, warnB, warnC] }

  const noneOut = []
  reportWarnings({ ...base }, a, (t) => noneOut.push(t), { mode: "none", maxPerFile: 20 })
  assert.deepEqual(noneOut, [])

  const fileOut = []
  reportWarnings({ ...base }, a, (t) => fileOut.push(t), { mode: "file", maxPerFile: 20 })
  assert.equal(fileOut.length, 21, "20 warnings plus 1 truncation summary line")
  assert.ok(fileOut.every((line) => !line.includes("warn-b") && !line.includes("warn-c")), "unrelated files suppressed")
  assert.match(fileOut[20], /\.\.\. and 5 more warnings in .*a\.vibe \(set VIBELANG_REGISTER_WARNINGS=all to show all\)/)

  const allOut = []
  reportWarnings({ ...base }, a, (t) => allOut.push(t), { mode: "all", maxPerFile: 20 })
  assert.equal(allOut.length, 27, "mode=all prints every warning across the project uncapped")
  assert.ok(allOut.some((line) => line.includes("warn-b")))
  assert.ok(allOut.some((line) => line.includes("warn-c")))
})

test("vibelang/register suppresses unrelated-file advisory warnings by default and honors VIBELANG_REGISTER_WARNINGS", { skip, timeout: 60_000 }, (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-register-warnings-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "node_modules"))
  mkdirSync(join(root, "src"))
  symlinkSync(realpathSync(effectDir), join(root, "node_modules/effect"))
  symlinkSync(runtime, join(root, "node_modules/vibelang-runtime"))
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, skipLibCheck: true, types: [], noEmit: true,
      plugins: [{
        name: "@effect/language-service",
        diagnosticSeverity: { unstableApiUsage: "warning" },
        ignoreEffectWarningsInTscExitCode: true
      }]
    },
    include: ["src"]
  }))
  writeFileSync(join(root, "src/clean.vibe"), "export const clean = 42\n")
  writeFileSync(join(root, "src/warned.vibe"), "export const warned = FileSystem.FileSystem\n")
  writeFileSync(join(root, "src/other.vibe"), "export const other = FileSystem.FileSystem\n")
  writeFileSync(join(root, "load-clean.mjs"), 'import { clean } from "./src/clean.vibe"\nconsole.log(clean)\n')
  writeFileSync(join(root, "load-warned.mjs"), 'import { warned } from "./src/warned.vibe"\nconsole.log(typeof warned)\n')

  const run = (entry, extraEnv = {}) => spawnSync(process.execPath, ["--import", register, entry], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      VIBELANG_BINARY: native,
      VIBELANG_PROJECT: "",
      VIBELANG_CACHE_DIR: join(root, ".cache"),
      VIBELANG_REGISTER_WARNINGS: "",
      ...extraEnv
    }
  })

  // Default mode: importing clean.vibe prints zero warnings from warned.vibe or other.vibe.
  const cleanRes = run("load-clean.mjs")
  assert.equal(cleanRes.status, 0, cleanRes.stderr)
  assert.equal(cleanRes.stdout.trim(), "42")
  assert.equal(cleanRes.stderr, "", "unrelated files' warnings must not spam stderr")

  // Default mode: importing warned.vibe prints ONLY warned.vibe's warning, not other.vibe's.
  const warnedRes = run("load-warned.mjs")
  assert.equal(warnedRes.status, 0, warnedRes.stderr)
  assert.match(warnedRes.stderr, /warned\.vibe:.*warning EK38130/)
  assert.doesNotMatch(warnedRes.stderr, /other\.vibe/)

  // VIBELANG_REGISTER_WARNINGS=none suppresses even the imported file's own warnings.
  const noneRes = run("load-warned.mjs", { VIBELANG_REGISTER_WARNINGS: "none" })
  assert.equal(noneRes.status, 0, noneRes.stderr)
  assert.equal(noneRes.stderr, "")

  // VIBELANG_REGISTER_WARNINGS=all prints warnings across the project.
  const allRes = run("load-clean.mjs", { VIBELANG_REGISTER_WARNINGS: "all" })
  assert.equal(allRes.status, 0, allRes.stderr)
  assert.match(allRes.stderr, /warned\.vibe:.*warning EK38130/)
  assert.match(allRes.stderr, /other\.vibe:.*warning EK38130/)
})
