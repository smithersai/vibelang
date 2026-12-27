import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { beforeFixRemoval, historical } from "../history/archive.mjs"
import { predictions, release } from "../native/release.mjs"

const oracle = predictions("Bridges")
const project = release(process.env.VIBELANG_FIX_COMPILER, "0.0.12", [
  ["vibelang-runtime", "0.0.12", process.env.VIBELANG_FIX_RUNTIME],
  ["effect", "4.1.1", process.env.VIBELANG_FIX_EFFECT]
])

function fixture(t) {
  const { root, write, build } = project(t)
  const compile = (...flags) => {
    const { status, output } = build(...flags)
    assert.equal(status, 0, output)
    return output
  }
  const read = file => readFileSync(join(root, file), "utf8")
  const run = code => JSON.parse(execFileSync(process.execPath,
    ["--preserve-symlinks", "--input-type=module", "-e", code],
    { cwd: root, encoding: "utf8" }))
  return { read, write, compile, run }
}

test("#331 the real --fix output compiles cleanly and preserves the foreign call", t => {
  const { read, write, compile, run } = fixture(t)
  const file = name => historical("typescript/vibelang/cases/ek0403-inline-catch-fixed/" + name, beforeFixRemoval)
  const fixed = file("main.vibe")
  const original = fixed.replace("try Effect.orDie(Effect.try({ try: () => log.info(x), catch: (e) => e }))", "log.info(x)")
  assert.notEqual(original, fixed)
  write("main.vibe", original)
  write("foreign.ts", file("foreign.ts"))
  const config = JSON.parse(file("tsconfig.json"))
  config.compilerOptions.preserveSymlinks = true
  write("tsconfig.json", config)
  compile("--fix")
  assert.equal(read("main.vibe"), fixed)
  assert.equal(compile(), "")
  compile("--fix")
  assert.equal(read("main.vibe"), fixed)
  const calls = run(`
    import { Effect } from "effect"
    import { log } from "./out/foreign.js"
    import { work } from "./out/main.js"
    const seen = []
    const info = log.info
    log.info = value => { seen.push(value); return info(value) }
    const values = [undefined, "", ...Array.from({length: 64}, (_, n) => "λ".repeat(n + 1))]
    console.log(JSON.stringify(values.map(value => {
      seen.length = 0
      const result = Effect.runSync(work(value))
      return [result, [...seen]]
    })))
  `)
  assert.deepEqual(calls, Array.from({ length: 66 }, (_, i) => [1, i < 2 ? [] : ["λ".repeat(i - 1)]]))
})

test("#334 --fix refuses each plain callback exactly once, including immediately invoked wrappers", t => {
  const { read, write, compile, run } = fixture(t)
  write("tsconfig.json", {
    compilerOptions: {
      target: "ES2022", module: "NodeNext", strict: true, types: [], declaration: true,
      skipLibCheck: true, preserveSymlinks: true, outDir: "out"
    }, files: ["main.vibe", "twin.ts"]
  })
  const archived = historical("packages/compiler/test/corpus/opencode-plain-effect-fn.ts", beforeFixRemoval)
  const wrappers = ["Effect.fn", 'Effect.fn("work")', 'Effect.fn("work", { attributes: { operation: "proof" } })']
  const direct = wrappers.map((name, i) =>
    "export const direct" + i + " = " + name + "((f: () => number) => Effect.succeed(f()))(() => " + i + ")")
  const source = [archived, ...direct, 'export const builder = Effect.fn("later")', ""].join("\n")
  write("main.vibe", source)
  write("twin.ts", source)
  const wrappersAt = [
    archived.slice(archived.indexOf("Effect.fn")).trimEnd(),
    ...direct.map(line => line.slice(line.indexOf("Effect.fn"), line.lastIndexOf("(() =>")))
  ]
  const scopes = [[], [], ["--fix-migration-only"], ["--fix-vip-only"]]
  for (const [pass, flags] of scopes.entries()) {
    const before = read("main.vibe")
    const output = compile("--fix", ...flags)
    const refused = output.split("\n").filter(line => line.includes("refused site:") && line.includes("not an inline generator"))
    const spans = refused.map(line => {
      const match = /\[(\d+),(\d+)\) EK1002/.exec(line)
      assert.ok(match, line)
      return before.slice(Number(match[1]), Number(match[2]))
    })
    assert.deepEqual(spans, oracle.sites[pass].map(site => wrappersAt[site]), output)
    // The first pass removes the redundant import. All callbacks, whitespace
    // and subsequent source bytes must remain unchanged.
    assert.equal(read("main.vibe"), source.slice(source.indexOf("\n") + 1))
  }
  assert.equal(read("out/main.d.ts"), read("out/twin.d.ts"))
  const observations = run(`
    import { Effect } from "effect"
    import * as actual from "./out/main.js"
    import * as twin from "./out/twin.js"
    function observe(module) {
      return Array.from({ length: 80 }, (_, i) => {
        module.trace.length = 0
        const operation = module.work(i - 40)
        const constructed = [...module.trace]
        const results = Array.from({ length: i % 5 }, () => Effect.runSync(operation))
        return [constructed, [...module.trace], results, Effect.runSync(module["direct" + i % 3])]
      })
    }
    console.log(JSON.stringify([observe(actual), observe(twin)]))
  `)
  assert.deepEqual(observations[0], observations[1])
  for (const [i, [constructed, trace, results, direct]] of observations[0].entries()) {
    assert.deepEqual(constructed, [])
    assert.deepEqual(trace, oracle.phases[i % 5].map(phase => (phase ? "run:" : "construct:") + (i - 40)))
    assert.deepEqual(results, Array(i % 5).fill(i - 39))
    assert.equal(direct, i % 3)
  }
})
