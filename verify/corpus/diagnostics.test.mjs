import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { project } from "../native/compiler.mjs"
import { fixtures } from "./archive.mjs"

const projects = fixtures()

function diagnostics(text, messages = new Map()) {
  let current
  const files = new Map()
  for (const line of text.split("\n")) {
    if (!/^(?:.*\(\d+,\d+\): )?(?:error|warning) [A-Za-z]+\d+: /.test(line)) {
      current?.push(line)
      continue
    }
    const found = /^([^/]+)\/([a-zA-Z0-9_.-]+\.(?:vibex?|tsx?)|tsconfig\.json)\((\d+),(\d+)\): (error|warning) ([A-Za-z]+\d+): /.exec(line.replaceAll("\\", "/"))
    assert.ok(found, line)
    const [, name, file, row, column, level, code] = found
    if (!messages.has(name)) messages.set(name, [])
    current = messages.get(name)
    current.push(line.slice(name.length + 1))
    if (!files.has(name)) files.set(name, [])
    files.get(name).push({ file, row: Number(row), column: Number(column), level, code })
  }
  return files
}

function counts(codes) {
  const result = new Map()
  for (const code of codes) result.set(code, (result.get(code) ?? 0) + 1)
  return [...result]
}

function errorCodes(events) {
  return events.filter(e => e.level === "error").map(e => e.code)
}

function summary(codes) {
  return counts(codes).map(([code, n]) => code + "x" + n).sort().join(",")
}

test("a missing repeated error changes the count even with a warning of the same code", () => {
  const event = { level: "error", code: "EK0104" }
  const warning = { ...event, level: "warning" }
  const full = errorCodes([event, warning, event])
  const lost = errorCodes([event, warning])
  assert.deepEqual(new Set(full), new Set(lost))
  assert.equal(summary(full), "EK0104x2")
  assert.equal(summary(lost), "EK0104x1")
})

function location({ file, row, column, level, code }) {
  return file + "(" + row + "," + column + "): " + level + " " + code
}

test("a repeated error at the wrong column survives frequency checks", () => {
  const event = { file: "main.vibe", row: 14, column: 29, level: "error", code: "EK2117" }
  const original = [{ ...event, row: 13, column: 22 }, event]
  const moved = [original[0], { ...event, column: 35 }]
  assert.equal(summary(errorCodes(original)), summary(errorCodes(moved)))
  assert.notDeepEqual(original.map(location), moved.map(location))
})

// The historical messages pin both the primary diagnostic location and, in
// durable-keys.fail, the location of another declaration in the advice.
function shiftMessage(line, delta) {
  return line.replace(/\b(main\.vibe[:(])(\d+)/g, (_, prefix, row) => prefix + (Number(row) + delta))
}

test("source padding shifts primary and related locations, keeping options and numbers intact", () => {
  const line = "main.vibe(2,7) mentions main.vibe:14 and tsconfig.json(1,3): error EK0403"
  assert.equal(shiftMessage(line, 5), "main.vibe(7,7) mentions main.vibe:19 and tsconfig.json(1,3): error EK0403")
})

test("diagnostic parsing retains duplicate errors and file identity across platform separators", () => {
  const first = "a/main.vibe(2,7): error EK0104: first"
  const second = "b\\main.vibe(2,7): error EK0104: second"
  const warning = "a/tsconfig.json(1,3): warning EK3009: option"
  const messages = new Map()
  const parsed = diagnostics([first, second, "  advice", first, warning].join("\r\n"), messages)
  assert.ok(messages.get("b").join("\n").includes("  advice"))
  assert.ok(!messages.get("a").join("\n").includes("  advice"))
  const event = { file: "main.vibe", row: 2, column: 7, level: "error", code: "EK0104" }
  const option = { file: "tsconfig.json", row: 1, column: 3, level: "warning", code: "EK3009" }
  assert.deepEqual([...parsed], [["a", [event, event, option]], ["b", [event]]])
  assert.throws(() => diagnostics("error TS18003: No inputs"))
})

// Use independent projects. A syntax error can prevent the same program's
// semantic pass, so a single project containing all files masks diagnostics.
function compile(t, batch) {
  const { root, write } = project(t)
  const roots = new Map()
  for (const { name, source, siblings, options, pkg, delta, padding } of batch) {
    for (const [folder, text] of [[name, source], ["shift-" + name, source.replace("\n", "\n" + padding.repeat(delta))]]) {
      for (const [file, content] of siblings) write(folder + "/" + file, content)
      write(folder + "/main.vibe", text)
      write(folder + "/tsconfig.json", options)
      write(folder + "/package.json", pkg)
      roots.set(folder, ["main.vibe", ...siblings.map(([file]) => file)])
    }
  }
  const result = spawnSync(process.env.VIBELANG_ARCHIVED_COMPILER,
    ["--build", ...roots.keys(), "--pretty", "false", "--noEmit"],
    { cwd: root, encoding: "utf8", timeout: 120000, maxBuffer: 4 << 20 })
  assert.ifError(result.error)
  const text = result.stdout + result.stderr
  const messages = new Map()
  const events = diagnostics(text, messages)
  const hasErrors = [...events.values()].some(rows => rows.some(e => e.level === "error"))
  assert.ok(hasErrors ? [1, 2].includes(result.status) : result.status === 0, text)
  for (const name of events.keys()) assert.ok(roots.has(name), name)
  // The absence of errors alone does not establish that a clean input was
  // attempted. Each isolated build must record all of its source roots.
  for (const [name, files] of roots) {
    const emitted = join(root, name, "out", "tsconfig.tsbuildinfo")
    const path = existsSync(emitted) ? emitted : join(root, name, "tsconfig.tsbuildinfo")
    const info = JSON.parse(readFileSync(path, "utf8"))
    const observed = info.root.map(file => resolve(dirname(path), file)).sort()
    assert.deepEqual(observed, files.map(file => join(root, name, file)).sort(), name)
  }
  return { events, messages }
}

// TS5056 checks output collisions. A no-emit build cannot trigger it.
test("Vibe and Vibex siblings cannot overwrite the same output", t => {
  const collisions = projects.filter(item => item.expected.includes("TS5056"))
  assert.deepEqual(collisions.map(item => item.name), ["vibex-collision.fail"])
  const [{ source, options, pkg, siblings }] = collisions
  const { root, write, build } = project(t)
  write("package.json", pkg)
  write("tsconfig.json", options)
  write("main.vibe", source)
  for (const [file, text] of siblings) write(file, text)
  const result = build()
  assert.ok([1, 2].includes(result.status), result.output)
  assert.match(result.output.replaceAll("\\", "/"), /error TS5056: .*App\.js/)
  assert.equal(existsSync(join(root, "out", "App.js")), false)
})

test("independent release projects preserve the diagnostic codes and line-shifted locations", async t => {
  let seed = 0x1234abcd
  const cases = projects.filter(item => !item.expected.includes("TS5056")).map(item => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return { ...item, delta: (seed % 7) + 1, padding: seed & 256 ? "// λ\r\n" : "\n" }
  })
  const records = []
  const mismatches = []
  const countDifferences = []
  assert.equal(cases.length, 1929)
  assert.equal(cases.filter(item => item.siblings.length).length, 76)
  assert.equal(cases.reduce((n, item) => n + item.siblings.length, 0), 77)
  assert.equal(cases.filter(item => item.usesPackage).length, 385)
  assert.equal(cases.filter(item => item.snapshot).length, 350)
  assert.equal(cases.filter(item => !item.snapshot && item.expected.length).length, 969)
  assert.equal(cases.filter(item => item.messages.length).length, 192)
  assert.equal(cases.reduce((sum, item) => sum + item.messages.length, 0), 491)
  const start = performance.now()
  for (let i = 0; i < cases.length; i += 16) {
    const batch = cases.slice(i, i + 16)
    await t.test(batch[0].name + " through " + batch.at(-1).name, t => {
      const { events, messages } = compile(t, batch)
      for (const { name, expected, declared, delta, snapshot, messages: advice } of batch) {
        for (const line of advice) {
          const shiftedLine = shiftMessage(line, delta)
          assert.ok(messages.get(name)?.join("\n").includes(line), name + " missing " + line)
          assert.ok(messages.get("shift-" + name)?.join("\n").includes(shiftedLine), name + " missing shifted advice " + shiftedLine)
        }
        const original = events.get(name) ?? []
        const shifted = events.get("shift-" + name) ?? []
        const errors = errorCodes(original)
        const codes = [...new Set(errors)].sort()
        if (!snapshot && declared.length && summary(declared) !== summary(errors)) {
          countDifferences.push([name, summary(declared), summary(errors)].join("\t"))
        }
        if (codes.join(" ") !== expected.join(" ")) mismatches.push({ name, codes, expected })
        if (snapshot) {
          const reference = snapshot.trim().split(/\r?\n/).filter(Boolean)
          const observed = original.map(location)
          if (name === "vip79-defer-sync-throws.fail") {
            const missing = reference.filter(line => !observed.includes(line))
            assert.deepEqual(missing, ["main.vibe(5,3): error EK7903", "main.vibe(6,3): error EK7903"])
            assert.deepEqual(observed, reference.filter(line => !missing.includes(line)))
          } else assert.deepEqual(observed, reference, name)
        }
        records.push({ name, original, shifted, delta })
      }
    })
  }
  assert.equal(records.length, cases.length)
  // Independent 0.0.16 observations for nine projects lacking snapshots.
  // A consistent shift in both runs would pass the padding check alone.
  const locations = readFileSync(new URL("./locations.tsv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1)
  const anchored = new Set(locations.map(line => line.split("\t")[0]))
  assert.equal(anchored.size, 9)
  assert.equal(locations.length, 54)
  const actual = records.filter(record => anchored.has(record.name))
    .flatMap(({ name, original }) => original.map(event => name + "\t" + location(event)))
  assert.deepEqual(actual, locations)
  // Headers prescribe sets. Pin the release's actual multiplicities separately
  // when there is no archived snapshot to check the full ordered trace.
  const recorded = readFileSync(new URL("./multiplicities.tsv", import.meta.url), "utf8")
  assert.deepEqual(countDifferences.sort(), recorded.trimEnd().split(/\r?\n/).slice(1))
  const model = new URL("../lean/Corpus.lean", import.meta.url)
  const predicted = JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(model)], {
    cwd: new URL(".", model), encoding: "utf8", maxBuffer: 4 << 20,
    input: JSON.stringify(records.map(({ original, delta }) => ({ original, delta }))) + "\n"
  }))
  assert.equal(predicted.length, cases.length)
  for (const [i, record] of records.entries()) {
    const [events, expectedCounts] = predicted[i]
    assert.deepEqual(record.shifted, events, record.name)
    assert.deepEqual(counts(errorCodes(record.shifted)), expectedCounts, record.name)
  }
  // The release also omits EK7903 in a standalone -p project. Preserve the
  // historical expectation and surface this exact discrepancy on every run.
  t.diagnostic("Release differences from the archived headers: " + JSON.stringify(mismatches))
  assert.deepEqual(mismatches, [
    { name: "vip79-defer-sync-throws.fail", codes: ["EK0403"], expected: ["EK0403", "EK7903"] }
  ])
  const diagnosticsCount = records.reduce((total, record) => total + record.original.length, 0)
  t.diagnostic(cases.length + " source pairs, " + diagnosticsCount + " diagnostics per pass in " +
    Math.round(performance.now() - start) + " ms")
})
