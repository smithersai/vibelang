import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { project } from "../native/compiler.mjs"
import { fixtures } from "./archive.mjs"

function diagnostics(text) {
  const files = new Map()
  for (const line of text.split("\n")) {
    if (!/^(?:.*\(\d+,\d+\): )?error [A-Za-z]+\d+: /.test(line)) continue
    const found = /^([^/]+)\/(main\.vibe|tsconfig\.json)\((\d+),(\d+)\): error ([A-Za-z]+\d+): /.exec(line.replaceAll("\\", "/"))
    assert.ok(found, line)
    const [, name, file, row, column, code] = found
    if (!files.has(name)) files.set(name, [])
    files.get(name).push({ file, row: Number(row), column: Number(column), code })
  }
  return files
}

test("diagnostic parsing retains duplicate errors and file identity across platform separators", () => {
  const first = "a/main.vibe(2,7): error EK0104: first"
  const second = "b\\main.vibe(2,7): error EK0104: second"
  const parsed = diagnostics([first, second, first].join("\r\n"))
  const event = { file: "main.vibe", row: 2, column: 7, code: "EK0104" }
  assert.deepEqual([...parsed], [["a", [event, event]], ["b", [event]]])
  assert.throws(() => diagnostics("error TS18003: No inputs"))
})

// Use independent projects. A syntax error can prevent the same program's
// semantic pass, so a single project containing all files masks diagnostics.
function compile(t, batch) {
  const { root, write } = project(t)
  const files = []
  for (const { name, source, options, pkg, delta, padding } of batch) {
    for (const [folder, text] of [[name, source], ["shift-" + name, source.replace("\n", "\n" + padding.repeat(delta))]]) {
      write(folder + "/main.vibe", text)
      write(folder + "/tsconfig.json", options)
      write(folder + "/package.json", pkg)
      files.push(folder)
    }
  }
  const result = spawnSync(process.env.VIBELANG_ARCHIVED_COMPILER,
    ["--build", ...files, "--pretty", "false", "--noEmit"],
    { cwd: root, encoding: "utf8", timeout: 120000, maxBuffer: 4 << 20 })
  assert.ifError(result.error)
  const text = result.stdout + result.stderr
  const events = diagnostics(text)
  assert.ok(events.size ? [1, 2].includes(result.status) : result.status === 0, text)
  for (const name of events.keys()) assert.ok(files.includes(name), name)
  return events
}

test("independent release projects preserve the diagnostic codes and line-shifted locations", async t => {
  let seed = 0x1234abcd
  const cases = fixtures().map(item => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return { ...item, delta: (seed % 7) + 1, padding: seed & 256 ? "// λ\r\n" : "\n" }
  })
  const records = []
  const mismatches = []
  assert.equal(cases.length, 1386)
  const start = performance.now()
  for (let i = 0; i < cases.length; i += 16) {
    const batch = cases.slice(i, i + 16)
    await t.test(batch[0].name + " through " + batch.at(-1).name, t => {
      const events = compile(t, batch)
      for (const { name, expected, delta } of batch) {
        const original = events.get(name) ?? []
        const shifted = events.get("shift-" + name) ?? []
        const codes = [...new Set(original.map(e => e.code))].sort()
        if (codes.join(" ") !== expected.join(" ")) mismatches.push({ name, codes, expected })
        records.push({ name, original, shifted, delta })
      }
    })
  }
  assert.equal(records.length, cases.length)
  const model = new URL("../lean/Corpus.lean", import.meta.url)
  const predicted = JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(model)], {
    cwd: new URL(".", model), encoding: "utf8", maxBuffer: 4 << 20,
    input: JSON.stringify(records.map(({ original, delta }) => ({ original, delta }))) + "\n"
  }))
  assert.equal(predicted.length, cases.length)
  for (const [i, record] of records.entries()) assert.deepEqual(record.shifted, predicted[i], record.name)
  // The release also omits EK7903 in a standalone -p project. Preserve the
  // historical expectation and surface this exact discrepancy on every run.
  t.diagnostic("Release differences from the archived headers: " + JSON.stringify(mismatches))
  assert.deepEqual(mismatches, [
    { name: "vip79-defer-sync-throws.fail", codes: ["EK0403"], expected: ["EK0403", "EK7903"] }
  ])
  const errors = records.reduce((total, record) => total + record.original.length, 0)
  t.diagnostic(cases.length + " source pairs, " + errors + " errors per pass in " +
    Math.round(performance.now() - start) + " ms")
})
