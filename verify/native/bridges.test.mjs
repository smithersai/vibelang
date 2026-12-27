import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { predictions, project } from "./compiler.mjs"

const oracle = predictions("Bridges")
const options = {
  target: "ES2022", module: "NodeNext", strict: true, types: [], skipLibCheck: true,
  preserveSymlinks: true, declaration: true, outDir: "out"
}

function execute(root, body) {
  const code = 'import { Effect } from "effect"\nimport * as api from "./out/main.js"\n' + body
  return JSON.parse(execFileSync(process.execPath, ["--preserve-symlinks", "--input-type=module", "-e", code],
    { cwd: root, encoding: "utf8" }))
}

test("#331 an inline catch mapper preserves a foreign defect without introducing a new throw", t => {
  const { root, write, build } = project(t)
  write("tsconfig.json", { compilerOptions: options, files: ["main.vibe", "foreign.ts"] })
  write("foreign.ts", [
    "export const defect = new Error('negative')",
    "/** @throws {Error} */",
    "export function bad(e: unknown): unknown { if (e === undefined) throw defect; return e }",
    "export function evaluate(n: number) { if (n < 0) throw defect; return n }"
  ].join("\n"))
  const source = mapper => [
    'import { evaluate } from "./foreign.js"',
    'import { bad } from "./foreign.js"',
    "export effect function work(n: number) {",
    "  return try Effect.orDie(Effect.try({ try: () => evaluate(n), catch: " + mapper + " }))",
    "}"
  ].join("\n")
  write("main.vibe", source("bad"))
  const refused = build()
  assert.notEqual(refused.status, 0, refused.output)
  assert.match(refused.output, /EK0402/)
  write("main.vibe", source("(e) => e"))
  const accepted = build()
  assert.equal(accepted.status, 0, accepted.output)
  const observed = execute(root, [
    'import { defect } from "./out/foreign.js"',
    "const exits = []",
    "for (let n = -16; n <= 16; n++) {",
    "  const exit = Effect.runSyncExit(api.work(n))",
    '  exits.push(exit._tag === "Success" ? exit.value : exit.cause.reasons[0].defect === defect)',
    "}",
    "console.log(JSON.stringify(exits))"
  ].join("\n"))
  assert.deepEqual(observed, [...Array(16).fill(true), ...Array.from({ length: 17 }, (_, i) => i)])
  assert.deepEqual(observed.map(value => value === true ? -1 : value), oracle.exits)
})

test("#334 plain Effect.fn callback applications preserve construction and repeated execution", t => {
  const { root, write, build } = project(t)
  write("tsconfig.json", { compilerOptions: options, files: ["main.vibe", "twin.ts"] })
  const wrappers = ["Effect.fn", 'Effect.fn("work")', 'Effect.fn("work", { attributes: { operation: "proof" } })']
  const source = [
    'import { Effect } from "effect"',
    "export const trace: number[] = []",
    ...wrappers.map((wrapper, i) => "export const work" + i + " = " + wrapper +
      "((n: number) => { trace.push(0); return Effect.sync(() => { trace.push(1); return n }) })"),
    ...wrappers.map((wrapper, i) => "export const direct" + i + " = " + wrapper +
      "((f: () => number) => Effect.succeed(f()))(() => " + i + ")")
  ].join("\n")
  write("main.vibe", source)
  write("twin.ts", source)
  const result = build()
  assert.equal(result.status, 0, result.output)
  const declaration = name => readFileSync(join(root, "out", name + ".d.ts"), "utf8")
  assert.equal(declaration("main"), declaration("twin"))
  const observed = execute(root, [
    'import * as twin from "./out/twin.js"',
    "const observe = mod => Array.from({ length: 48 }, (_, n) => {",
    "  const i = n % 3",
    "  mod.trace.length = 0",
    '  const operation = mod["work" + i](n)',
    "  const constructed = [...mod.trace]",
    "  const runs = Array.from({ length: n % 5 }, () => Effect.runSync(operation))",
    '  return [constructed, [...mod.trace], runs, Effect.runSync(mod["direct" + i])]',
    "})",
    "console.log(JSON.stringify([observe(api), observe(twin)]))"
  ].join("\n"))
  assert.deepEqual(observed[0], observed[1])
  for (const [n, [constructed, trace, results, direct]] of observed[0].entries()) {
    assert.deepEqual(constructed, [])
    assert.deepEqual(trace, oracle.phases[n])
    assert.deepEqual(results, Array(n % 5).fill(n))
    assert.equal(direct, n % 3)
  }
})

test("#333 module-body imports preserve the project's extension policy", t => {
  const { root, write, build } = project(t)
  write("src/leaf.vibe", "export const value: number = 42")
  const observed = []
  for (const allow of [false, true]) {
    write("tsconfig.json", { compilerOptions: {
      ...options, module: "ESNext", moduleResolution: "Bundler", noEmit: true, allowImportingTsExtensions: allow
    }, include: ["src"] })
    for (const suffix of ["", ".js", ".vibe"]) {
      write("src/main.vibe", [
        "module host {",
        '  import { value } from "./leaf' + suffix + '"',
        "  export const result: number = value",
        "}",
        "export { result } from host"
      ].join("\n"))
      const { status, output } = build()
      const expected = suffix === ".vibe" && !allow
      if (expected) assert.match(output, /TS5097/)
      assert.equal(status === 0, !expected, output)
      observed.push(status === 0)
    }
  }
  assert.deepEqual(observed, oracle.allowed)
  const entry = join(root, "src/main.vibe")
  write("src/main.vibe", readFileSync(entry, "utf8").replace("leaf.vibe", "leaf.js"))
  write("tsconfig.json", { compilerOptions: { ...options, rootDir: "src" }, include: ["src"] })
  const fixed = build()
  assert.equal(fixed.status, 0, fixed.output)
  assert.equal(execute(root, "console.log(JSON.stringify(api.result))"), 42)
})
