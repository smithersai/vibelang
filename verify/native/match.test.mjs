import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { before, test } from "node:test"
import { fileURLToPath } from "node:url"

const compiler = process.env.VIBELANG_ARCHIVED_COMPILER
const packages = [
  ["vibelang-runtime", "0.0.16", process.env.VIBELANG_ARCHIVED_RUNTIME],
  ["effect", "4.1.6", process.env.VIBELANG_ARCHIVED_EFFECT]
]

let oracle
before(() => {
  assert.ok(compiler && isAbsolute(compiler), "set VIBELANG_ARCHIVED_COMPILER as described in verify/README.md")
  for (const [name, version, path] of packages) {
    assert.ok(path && isAbsolute(path), "supply the archived " + name + " directory")
    const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
  }
  const version = execFileSync(compiler, ["--version"], { encoding: "utf8" })
  assert.match(version, /^VibeLang 0\.0\.16\s/)
  const proof = new URL("../lean/Match.lean", import.meta.url)
  oracle = JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(proof)], {
    cwd: new URL(".", proof), encoding: "utf8"
  }))
})

function compile(t, source, status) {
  const root = mkdtempSync(join(tmpdir(), "native-match-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "node_modules"))
  for (const [name, , path] of packages) symlinkSync(path, join(root, "node_modules", name), "junction")
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  writeFileSync(join(root, "main.vibe"), source)
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "es2022", lib: ["esnext", "dom"], module: "nodenext", moduleResolution: "nodenext",
      strict: true, preserveSymlinks: true, skipLibCheck: true, types: [], outDir: "out"
    },
    include: ["*.vibe"]
  }))
  const result = spawnSync(compiler, ["-p", ".", "--pretty", "false"], { cwd: root, encoding: "utf8" })
  const output = result.stdout + result.stderr
  assert.equal(result.status, status, output)
  const diagnostics = [...output.matchAll(/^main\.vibe\((\d+),(\d+)\): error (\w+): (.*)$/gm)]
    .map(([, line, column, code, message]) => ({ line: Number(line), column: Number(column), code, message }))
  assert.equal(diagnostics.length, (output.match(/\berror [A-Z]+\d+:/g) ?? []).length, output)
  const js = readFileSync(join(root, "out/main.js"), "utf8")
  execFileSync(process.execPath, ["--check", "out/main.js"], { cwd: root })
  function run(code) {
    const command = 'import * as api from "./out/main.js"\n' + code
    return JSON.parse(execFileSync(process.execPath, ["--preserve-symlinks", "--input-type=module", "-e", command],
      { cwd: root, encoding: "utf8" }))
  }
  return { diagnostics, js, run }
}

test("#689 required nested keys cover their case under both discriminants", t => {
  const lines = [], probes = [], expected = []
  for (const field of ["_tag", "kind"]) {
    for (let depth = 1; depth <= 4; depth++) {
      const id = "test" + probes.length
      let type = "{ readonly x: number } | { readonly x: string }"
      let pattern = "{ let x }"
      let inner = { x: depth }
      for (let i = 1; i < depth; i++) {
        type = "{ readonly child: " + type + " }"
        pattern = "{ child: " + pattern + " }"
        inner = { child: inner }
      }
      for (const optional of [false, true]) {
        for (const guard of [false, true]) {
          const key = id + (optional ? "o" : "r") + (guard ? "g" : "a")
          const nested = optional ? type.replace("x: string", "x?: string") : type
          const subject = '{readonly ' + field + ': "A"; readonly inside: ' + nested + '} | {readonly ' + field + ': "B"}'
          lines.push('export const ' + key + ' = (v: ' + subject + ') => match (v) { when {' + field +
            ': "A", inside: ' + pattern + '}' + (guard ? ' and if (x !== "skip")' : "") +
            ': x; when {' + field + ': "B"}: 0; }')
          if (optional || guard) expected.push(lines.length)
          else probes.push("api." + key + "(" + JSON.stringify({ [field]: "A", inside: inner }) + ")")
        }
      }
    }
  }
  const { diagnostics, run } = compile(t, lines.join("\n"), 2)
  assert.deepEqual(diagnostics.map(d => d.code), expected.map(() => "EK4701"))
  assert.deepEqual(diagnostics.map(d => d.line), expected)
  assert.deepEqual(diagnostics.map(d => d.line), oracle.uncovered)
  assert.deepEqual(run("console.log(JSON.stringify([" + probes.join(",") + "]))"), [1, 2, 3, 4, 1, 2, 3, 4])
})

test("#690 missing separators point to the end of the arm and leave parseable emit", t => {
  const lines = [], expected = []
  for (const separator of ["", ",", ";"]) {
    for (const gap of [" ", "   ", " /* note */ "]) {
      for (const last of [false, true]) {
        const index = lines.length
        const head = 'export const case' + index + ' = (v: "a" | "b") => match (v) { ' +
          (last ? 'when "a": 1; when "b": 2' : 'when "a": 1')
        lines.push(head + separator + gap + (last ? "" : 'when "b": 2; ') + '}')
        if (separator !== ";") expected.push([index + 1, head.length + 1])
      }
    }
  }
  const newline = 'export const case18 = (v: "a" | "b") => match (v) { when "a": 1'
  expected.push([lines.length + 1, newline.length + 1])
  lines.push(newline + '\nwhen "b": 2; }')
  const { diagnostics, js } = compile(t, lines.join("\n"), 2)
  assert.deepEqual(diagnostics.map(d => d.code), expected.map(() => "EK0701"))
  assert.deepEqual(diagnostics.map(d => [d.line, d.column]), expected)
  assert.deepEqual(diagnostics.map(d => d.line), oracle.separators)
  assert.doesNotMatch(js, /^\s*\(\);/m)
  assert.equal((js.match(/export const case\d+ =/g) ?? []).length, lines.length)
})

test("#691 missing cases name the discriminant and impossible literals report only TS2367", t => {
  const lines = [], expected = []
  for (const field of ["_tag", "status", "kind", "mode"]) {
    for (const typo of [false, true]) {
      const name = "State" + lines.length
      lines.push('type ' + name + ' = { readonly ' + field + ': "A"; readonly x: string } | { readonly ' +
        field + ': "B"; readonly y: number }')
      lines.push('export const use' + name + ' = (v: ' + name + ') => match (v) { when {' +
        field + ': "A"}: 1; ' + (typo ? 'when {' + field + ': "BB"}: 2; ' : "") + '}')
      expected.push({ line: lines.length, typo, name, field })
    }
  }
  const { diagnostics } = compile(t, lines.join("\n"), 2)
  assert.equal(diagnostics.length, expected.length)
  for (const [i, { line, typo, name, field }] of expected.entries()) {
    const error = diagnostics[i]
    assert.equal(error.line, line)
    assert.equal(error.code, typo ? "TS2367" : "EK4701")
    if (typo) assert.match(error.message, /"B".*"BB".*no overlap/)
    else assert.equal(error.message, 'This match does not handle every case of ' + name + ': ' + field + ': "B" is left.')
  }
  assert.deepEqual(diagnostics.map(d => d.code), oracle.missing)

  const repaired = lines.map(line => {
    if (!line.startsWith("export")) return line
    if (line.includes('"BB"')) return line.replace('"BB"', '"B"')
    const field = line.match(/when \{(\w+):/)[1]
    return line.slice(0, -1) + 'when {' + field + ': "B"}: 2; }'
  })
  const valid = compile(t, repaired.join("\n"), 0)
  assert.deepEqual(valid.diagnostics, [])
  const calls = expected.map(({ name, field }) => 'api.use' + name + '({' + field + ':"B",y:2})')
  assert.deepEqual(valid.run('console.log(JSON.stringify([' + calls.join(",") + ']))'), calls.map(() => 2))
})
