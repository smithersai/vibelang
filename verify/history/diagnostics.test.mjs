import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import test from "node:test"
import { archive, beforeFixRemoval, compiler, proofTraces, scratch } from "./archive.mjs"

const folder = ".smithers/flows/migrate/lib"
const files = ["diagnostics", "util"]
const load = archive(folder, files)
const current = await load("diagnostics")
const former = await archive(folder, files, beforeFixRemoval)("diagnostics")
const traces = proofTraces()

test("warnings preserve provenance without refusing a migrated module", () => {
  const file = "src/owner.vibex"
  const codes = ["EK4805", "EK4814", "EK4830", "EK4831", "EK4832", "EK4833", "EK4837", "EK4402", "EK9204", "TS2322", "EF9999"]
  const outcomes = []
  for (const code of codes) {
    for (const category of ["error", "warning", "message", "suggestion"]) {
      for (const own of [false, true]) {
        const selected = own ? [file] : ["src/other.vibe"]
        const output = file + "(2,3): " + category + " " + code + ": example\r\n  No quick fix\r\n"
        const diagnostics = current.parseDiagnostics(output.repeat(2))
        const style = current.styleProblems(diagnostics, selected)
        const exceptions = current.warningExceptions(diagnostics, selected)
        const compiled = { diagnostics, style, newErrors: current.newErrors(diagnostics, diagnostics) }
        const refused = current.batchRefusals(compiled, selected)
        const blocking = own && category === "error"
        assert.equal(refused.batchErrors.length, blocking ? 2 : 0)
        assert.deepEqual(refused.newErrors, [])
        assert.equal(refused.style.length, blocking && code.startsWith("EK") ? 2 : 0)
        assert.equal(exceptions.length, own && category === "warning" ? 1 : 0)
        outcomes.push([refused.batchErrors.length, refused.style.length, exceptions.length])
        if (exceptions.length) {
          assert.equal(exceptions[0].code, code)
          assert.equal(exceptions[0].line, 2)
          assert.equal(exceptions[0].column, 3)
          const failure = { file, line: 2, code, error: "TS2322" }
          const [kept] = former.warningExceptions(diagnostics, selected, [
            failure, failure, { ...failure, line: 5, error: "OTHER" }, { ...failure, file: "other", error: "OTHER" }
          ])
          assert.equal(kept.name, "warning-fix-refused")
          assert.equal(kept.reason, "No quick fix\nThe fixed program would report TS2322")
        }
      }
    }
  }
  assert.deepEqual(outcomes, traces.severity)
})

test("normal diagnostics cannot conceal a crash, changed refusal, signal or timeout", () => {
  const observed = []
  const crashes = ["panic: example", "fatal error: example", "SIGSEGV: example", "goroutine 9 [running]:"]
  for (const crash of crashes) {
    for (let mask = 0; mask < 64; mask++) {
      const diagnostic = "main.vibe(1,2): error EK4833: example\r\n"
      const result = {
        code: mask & 1 ? 1 : 0,
        stdout: mask & 2 ? diagnostic : "",
        stderr: (mask & 4 ? crash + "\n" : "") + (mask & 8 ? "vibelang --fix: refused site changed: main.vibe\n" : ""),
        signal: mask & 16 ? "SIGTERM" : undefined, timedOut: !!(mask & 32)
      }
      let reason
      try { former.assertFinished(result, "check.log") } catch (error) { reason = error.message }
      const complete = !(mask & 60) && (!(mask & 1) || !!(mask & 2))
      assert.equal(reason === undefined, complete)
      if (reason) {
        assert.match(reason, /check\.log/)
        assert.match(reason, mask & 8 ? /changed a refused site/ :
          mask & 32 ? /timed out/ : mask & 16 ? /killed by SIGTERM/ : /did not finish/)
      }
      if (!(mask & 8)) {
        if (complete) assert.doesNotThrow(() => current.assertFinished(result))
        else assert.throws(() => current.assertFinished(result), /did not finish/)
      }
      observed.push(reason === undefined)
    }
  }
  assert.deepEqual(observed, traces.finished)
})

test("real compiler diagnostics keep their file and multiplicity across migration retries", t => {
  const { root, write } = scratch(t)
  const cwd = join(root, "pkg with spaces")
  write("pkg with spaces/tsconfig.json", {
    compilerOptions: { skipLibCheck: true, types: [], strict: true, noEmit: true }, include: ["src"]
  })
  for (const file of ["one", "two"]) write("pkg with spaces/src/" + file + ".ts", 'export const item: number = "bad"')
  const result = spawnSync(process.execPath, [compiler, "--pretty", "false"], { cwd, encoding: "utf8" })
  assert.notEqual(result.status, 0)
  const diagnostics = current.parseDiagnostics(result.stdout + result.stderr, { cwd, root })
  assert.deepEqual(diagnostics.map(d => d.code), ["TS2322", "TS2322"])
  const selected = ["pkg with spaces/src/one.ts"]
  const summary = current.summarize(diagnostics, selected)
  assert.equal(summary.batch.errors, 1)
  assert.equal(summary.other.errors, 1)
  const counts = []
  const original = diagnostics[0]
  const renamed = { ...original, line: 99, file: original.file.replace(/\.ts$/, ".vibe") }
  for (let before = 0; before < 16; before++) {
    for (let after = 0; after < 16; after++) {
      const baseline = Array(before).fill(original)
      const observed = [...Array(after).fill(renamed), diagnostics[1]]
      const added = current.newErrors(baseline, observed)
      assert.equal(added.at(-1), diagnostics[1])
      assert.equal(added.length, Math.max(after - before, 0) + 1)
      counts.push(added.length)
    }
  }
  assert.deepEqual(counts, traces.added)
})
