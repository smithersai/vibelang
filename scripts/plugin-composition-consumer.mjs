#!/usr/bin/env node
// node plugin-composition-consumer.mjs <installed composition project>   (Z3 on PATH)
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"

if (!process.argv[2]) throw Error("Expected the installed project directory")
const project = resolve(process.argv[2])
const vibe = join(project, "node_modules/vibelang/bin/vibelang")
const tsc = createRequire(vibe).resolve("typescript/bin/tsc")
const fixture = mkdtempSync(join(project, ".consumer-probe-"))
console.log("Fixture", fixture)
for (const name of ["producer", "consumer"]) mkdirSync(join(fixture, name))
const write = (name, value) => writeFileSync(join(fixture, name),
  typeof value === "string" ? value : JSON.stringify(value, null, 2))
function run(dir, ...args) {
  const p = spawnSync(process.execPath, args, { cwd: join(fixture, dir), encoding: "utf8" })
  if (p.error) throw p.error
  assert.equal(p.status, 0, p.stdout + p.stderr)
  return p.stdout.trim()
}

const base = { target: "ES2022", module: "NodeNext", strict: true, skipLibCheck: true, noEmitOnError: true }
write("package.json", { name: "consumer-probe", private: true, type: "module" })
write("producer/vibe.config.json", { plugins: ["vibelang-effect", "vibelang-proofs", "vibelang-smithers"] })
write("producer/tsconfig.json", {
  compilerOptions: { ...base, declaration: true, rootDir: ".", outDir: "../consumer/lib" },
  files: ["api.ts"]
})
write("producer/api.ts", `import { Effect, Layer } from "effect"
import { Durable } from "vibelang-smithers/runtime"
export function doubleValue(n: number): number { return n * 2 }
theorem doubleBound(x: number) { assume(x >= 0); assert(doubleValue(x) >= x); }
export effect function twice(n: number) { const v = try Effect.succeed(n); return doubleValue(v) }
export task Double { effect call(n: number): number { return try twice(n) } }
export workflow Twice { effect call(n: number): number { return try Double(n) } }
export const runTwice = (n: number) => Effect.runPromise(
  Twice.execute({ n }, { executionId: "consumer" }).pipe(
    Effect.provide(Layer.provideMerge(Twice.layer, Durable.memory))))
`)
run("producer", vibe)
for (const ext of ["js", "d.ts"]) {
  const output = readFileSync(join(fixture, "consumer/lib/api." + ext), "utf8")
  assert.doesNotMatch(output, /\bdoubleBound\b|vibelang-proofs/)
  console.log("PASS api." + ext, Buffer.byteLength(output), "bytes, theorem erased")
}

// Stock tsc sees only the emitted library. An unused @ts-expect-error fails the check.
write("consumer/tsconfig.json", { compilerOptions: base, files: ["main.ts"] })
write("consumer/main.ts", `import { Effect } from "effect"
import { doubleValue, twice, Double, Twice, runTwice } from "./lib/api.js"
const plain = doubleValue(21)
const computed = Effect.runSync(twice(21))
const payload: { n: number } = Twice.args(21)
const workflow = await runTwice(payload.n)
const results: number[] = [plain, computed, workflow]
if (results.some(value => value !== 42) || Double.args(21).n !== 21) throw Error("Unexpected results")
console.log(results.join())

function typeChecks() {
  // @ts-expect-error Effect input must be numeric
  twice("21")
  // @ts-expect-error Task input must be numeric
  Double.args("21")
  Twice.execute({ n: 21 })
  // @ts-expect-error Workflow payload must be numeric
  Twice.execute({ n: "21" })
  // @ts-expect-error The inferred Effect success must reject a string assignment
  const badEffect: string = computed
  // @ts-expect-error The inferred workflow result must reject a string assignment
  const badWorkflow: string = workflow
}
`)
const files = run("consumer", tsc, "--pretty", "false", "--listFiles")
assert.match(files.replaceAll("\\", "/"), /\/consumer\/lib\/api\.d\.ts$/m)
assert.doesNotMatch(files.replaceAll("\\", "/"), /\/producer\/api\.ts$/m)
console.log("PASS stock tsc, emitted declarations, five rejected type errors")
const result = run("consumer", "main.js")
assert.equal(result, "42,42,42")
console.log("PASS Node", result)
