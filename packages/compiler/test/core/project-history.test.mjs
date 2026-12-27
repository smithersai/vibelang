import assert from "node:assert/strict"
import { normalize, resolve } from "node:path"
import test from "node:test"
import ts from "typescript"
import { createProject, toVirtual } from "../../core/project.mjs"
import { checkProjectTrace } from "./project-oracle.mjs"

// Directly exercise the host boundary. Avoid using the real filesystem's case
// rules, modification times, watch scheduler or source ordering as an oracle.
function memory(files) {
  return {
    ...ts.sys, useCaseSensitiveFileNames: true,
    readFile: path => files.get(path),
    fileExists: path => files.has(path)
  }
}

function random(seed) {
  return n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
}

test("#728 identical errors deduplicate within a file, never across authored paths", () => {
  const pick = random(728)
  const counts = []
  for (let run = 0; run < 86; run++) {
    const count = run < 22 ? run : 2 + pick(20)
    const names = Array.from({ length: count }, (_, i) =>
      resolve("project" + i, pick(2) ? "index.vibe" : "index.ts"))
    const width = 1 + pick(8)
    const files = new Map(names.map(name => [name, "x".repeat(width)]))
    const problem = { start: 0, length: width, message: "same" }
    const plugin = { name: "repeat", transform: () => ({ edits: [], diagnostics: [problem, problem] }) }
    const project = createProject([{ plugin }], memory(files))
    const generated = names.map(fileName => ({ fileName: toVirtual(fileName) }))
    if (pick(2)) generated.reverse()
    for (const file of generated) project.host.readFile(file.fileName)
    const problems = project.pluginDiagnostics({ getSourceFiles: () => generated })
    assert.equal(problems.length, 2 * count)
    const unique = ts.sortAndDeduplicateDiagnostics(problems)
    // TypeScript renders paths with "/" even when the host uses "\".
    // Convert the separators while keeping case and every directory component.
    assert.deepEqual(unique.map(issue => normalize(issue.file.fileName)).sort(), names.sort())
    for (const issue of unique) assert.equal(issue.length, width)
    if (run < 22) counts.push(unique.length)
  }
  checkProjectTrace("counts", counts)
})

test("#731 failed transforms cannot supply project checks, successful reads reuse the transform", () => {
  const file = resolve("component.vibe")
  const path = toVirtual(file)
  const source = "TOKEN"
  const underlying = new Map([[file, source]])
  const program = { getSourceFiles: () => [{ fileName: path }] }
  let failures = 0, transforms = 0, checks = 0, blocked = true
  const plugin = {
    name: "state",
    transform() {
      transforms++
      if (blocked) throw new Error("missing input")
      return { edits: [{ start: 0, end: source.length, text: "42" }] }
    },
    checkProject() { checks++; return [] }
  }
  const project = createProject([{ plugin }], memory(underlying), {}, () => failures++)
  assert.equal(project.host.readFile(path), source)
  assert.equal(project.transformFailed(program), true)
  assert.match(project.pluginDiagnostics(program)[0].messageText, /missing input/)
  assert.deepEqual([failures, checks], [1, 0])

  // No source edit. A side input became available between observations.
  blocked = false
  for (let i = 0; i < 4096; i++) assert.equal(project.host.readFile(path), "42")
  assert.equal(project.transformFailed(program), false)
  const watched = []
  assert.deepEqual(project.pluginDiagnostics(program, file => watched.push(file)), [])
  assert.deepEqual(watched, [path], "watch the twin before it exists")
  assert.deepEqual([transforms, checks], [2, 1])
  underlying.set(path, "twin")
  assert.match(project.pluginDiagnostics(program)[0].messageText, /Conflicting source names/)
  underlying.delete(path)
  assert.deepEqual(project.pluginDiagnostics(program), [])
})

test("#737 owner changes, failed referenced transforms and deletions invalidate cached projections", () => {
  const pick = random(737)
  const file = resolve("library", "index.vibe")
  const path = toVirtual(file)
  const files = new Map()
  let owner, attempts = 0, blocked = false
  const owners = ["app", "lib-a", "lib-b"].map(name => ({
    plugins: [{ plugin: { name, transform({ source }) {
      attempts++
      if (blocked) throw new Error("not ready")
      return { edits: [{ start: 0, end: 0, text: name + ":" }] }
    } } }]
  }))
  const project = createProject(owners[0].plugins, memory(files), {}, undefined, () => owner)
  let previous, expectedAttempts = 0
  for (let i = 0; i < 1024; i++) {
    const selected = pick(3)
    const source = pick(5) === 0 ? undefined : String(pick(3))
    owner = selected ? owners[selected] : undefined
    blocked = selected !== 0 && pick(3) === 0
    if (source === undefined) {
      files.delete(file)
      previous = undefined
    } else {
      files.set(file, source)
      if (previous?.source !== source || previous.selected !== selected) {
        expectedAttempts++
        previous = blocked ? undefined : { source, selected }
      }
    }
    const expected = previous ? owners[selected].plugins[0].plugin.name + ":" + source : source
    assert.equal(project.host.readFile(path), expected, "read " + i)
    assert.equal(attempts, expectedAttempts, "transform count at read " + i)
  }
})
