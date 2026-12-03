// End-to-end executable JavaScript rendering: compiles real .vibe programs (and a // @vibe .ts file) through
// stock TypeScript 7 + patches/tsgo-contentmappers-ext.patch + vibelang-lang-mapper (packs/vibelang/vibelang.lang),
// emits .js, .js.map and .d.ts, executes the emitted JavaScript in Node against vibelang-runtime + effect, and
// checks that source map positions map back to the original .vibe source lines and columns.
//
//   sh scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test packages/lang-mapper/test/exec.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")
const runtimeDir = join(repo, "packages/runtime")
const effectDir = join(runtimeDir, "node_modules/effect")
const tsMapperDir = join(repo, "packages/ts-mapper")
const langMapperDir = join(repo, "packages/lang-mapper")

let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const ready = Boolean(tsgo && existsSync(join(runtimeDir, "dist/core.js")) && existsSync(effectDir))
const skip = ready ? false : "no patched tsgo or built vibelang-runtime; run sh scripts/tsgo/build.sh"

let work, run

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
function decodeVlq(segment) {
  const out = []
  let value = 0, shift = 0
  for (const c of segment) {
    const digit = B64.indexOf(c)
    value += (digit & 31) << shift
    if (digit & 32) { shift += 5; continue }
    out.push(value & 1 ? -(value >>> 1) : value >>> 1)
    value = 0; shift = 0
  }
  return out
}

/** Decodes a v3 source map into `{ genLine, genCol, origLine, origCol }` entries (all 0-based). */
function decodeMappings(map) {
  const entries = []
  let origLine = 0, origCol = 0
  const lines = map.mappings.split(";")
  for (let genLine = 0; genLine < lines.length; genLine++) {
    let genCol = 0
    for (const seg of lines[genLine] ? lines[genLine].split(",") : []) {
      const v = decodeVlq(seg)
      genCol += v[0]
      if (v.length < 4) continue
      origLine += v[2]
      origCol += v[3]
      entries.push({ genLine, genCol, origLine, origCol })
    }
  }
  return entries
}

/** 0-based line and column of `needle` in `text`. */
function lineColOf(text, needle) {
  const idx = text.indexOf(needle)
  assert.ok(idx >= 0, `expected ${JSON.stringify(needle)} in text`)
  const before = text.slice(0, idx)
  const lines = before.split("\n")
  return { line: lines.length - 1, col: lines[lines.length - 1].length }
}

before(() => {
  if (skip) return
  work = mkdtempSync(join(tmpdir(), "lang-mapper-exec-"))
  mkdirSync(join(work, "src"))
  mkdirSync(join(work, "node_modules"))
  symlinkSync(langMapperDir, join(work, "node_modules/vibelang-lang-mapper"))
  mkdirSync(join(work, "node_modules/vibelang-ts-mapper"))
  for (const f of ["package.json", "prelude.d.ts"]) {
    writeFileSync(join(work, "node_modules/vibelang-ts-mapper", f), readFileSync(join(tsMapperDir, f)))
  }
  symlinkSync(runtimeDir, join(work, "node_modules/vibelang-runtime"))
  symlinkSync(effectDir, join(work, "node_modules/effect"))

  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "exec-e2e", private: true, type: "module" }))
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "esnext",
      moduleResolution: "bundler",
      target: "es2022",
      skipLibCheck: true,
      declaration: true,
      sourceMap: true,
      rewriteRelativeImportExtensions: true,
      rootDir: "src",
      outDir: "dist",
    },
    contentMappers: [
      {
        package: "vibelang-lang-mapper",
        extensions: [".vibe"],
        outputExtensions: { ".vibe": ".js" },
      },
      {
        package: "vibelang-lang-mapper",
        extensions: [".ts"],
        directive: "@vibe",
      },
    ],
    include: ["src"],
  }))

  // 1. Helper library: pure effect function, effectful function, error classes, data ADT, brand, schema, service
  writeFileSync(join(work, "src/lib.vibe"), `
export error NotFound { id: string }
export error BadInput { reason: string }

export data Shape {
  Circle { r: number }
  Rect { w: number; h: number }
}

export brand Positive = number where (n) => n > 0
export function isPositive(n: number): boolean {
  return n is Positive
}

export schema User {
  name: string
  age: number
}

export service Counter {
  next(): number!never
}

export effect function double(n: number): number!never {
  return n * 2
}

export effect function lookup(id: string): string!NotFound {
  if (id === "missing") throw new NotFound({ id })
  const d = try double(id.length)
  return \`\${id}:\${d}\`
}

export effect function nextTwice(): number!never!Counter {
  const counter = try Counter
  const a = try counter.next()
  const b = try counter.next()
  return a + b
}
`.trimStart())

  // 2. Main program: imports from ./lib.vibe, tests try/catch/throw, catch expressions, effect blocks, fork/join,
  //    for concurrent, producers + for try, interruption blocks, match/is, provide, durable task/workflow.
  writeFileSync(join(work, "src/app.vibe"), `
import * as Durable from "vibelang-runtime/experimental/Durable"
import { BadInput, Counter, NotFound, Positive, Shape, User, double, isPositive, lookup, nextTwice } from "./lib.vibe"

export effect function basicAndErrors(id: string): string!never {
  return lookup(id) catch (e) => match (e) {
    when NotFound: \`not-found:\${e.id}\`;
  }
}

export effect function catchEffectHandler(fail: boolean): string!never {
  const work = effect {
    if (fail) throw new BadInput({ reason: "boom" })
    return try lookup("ok")
  }
  return work catch effect (e) => {
    const tag = match (e) {
      when BadInput: \`bad:\${e.reason}\`;
      when NotFound: \`nf:\${e.id}\`;
    }
    return try Effect.succeed(\`caught:\${tag}\`)
  }
}

export effect function fallbackCatch(): string!never {
  return lookup("missing") catch (e) => \`fb:\${e.id}\`
}

export effect function concurrencyDemo(xs: readonly number[]): number!never {
  const f1 = fork double(xs[0] ?? 0)
  const f2 = fork {
    const v = try double(xs[1] ?? 0)
    return v + 1
  }
  const a = join f1
  const b = join f2
  const out: number[] = []
  for concurrent(2) (const x of xs) {
    out.push(try double(x))
  }
  return a + b + out.reduce((acc, n) => acc + n, 0)
}

export effect function* countUp(n: number) {
  for (let i = 1; i <= n; i++) {
    yield i * 10
  }
}

export effect function sumStream(n: number): number!never {
  let total = 0
  for try (const v of countUp(n)) {
    total += v
  }
  return total
}

export effect function uninterruptibleDemo(): number!never {
  let x = 0
  uninterruptible {
    x = try double(21)
  }
  return x
}

export effect function serviceDemo(): number!never {
  let count = 10
  let total = 0
  provide Layer.succeed(Counter, { next: effect () => ++count }) {
    total = try nextTwice()
  }
  return total
}

export effect function dataBrandSchemaMatch(shape: Shape): { area: number; posOk: boolean; posBad: boolean; decoded: string; matched: string }!never {
  const posOk = isPositive(5) && Positive.is(5)
  const posBad = isPositive(-1) || Positive.is(-1)
  const user = Schema.decodeUnknownEffect(User)({ name: "Ada", age: 36 }) catch () => ({ name: "", age: 0 })
  const matched = match (shape) {
    when { _tag: "Rect", w: 3, let h }: \`three:\${h}\`;
    when { _tag: "Rect", let w, let h }: \`rect:\${w}x\${h}\`;
    when { _tag: "Circle", let r }: \`circle:\${r}\`;
  }
  const area = shape is { _tag: "Rect" } ? shape.w * shape.h : 0
  return { area, posOk, posBad, decoded: \`\${user.name}:\${user.age}\`, matched }
}

export const sampleShape: Shape = Shape.Rect({ w: 3, h: 4 })

export task Greet {
  effect call(name: string): string!never {
    return \`hello \${name}\`
  }
}

export workflow GreetFlow {
  effect call(name: string): string!never {
    return try Greet(name)
  }
}

export effect function runWorkflowDemo(): string!never {
  let out = ""
  provide Layer.provideMerge(GreetFlow.layer, Durable.memory) {
    out = try GreetFlow("world")
  }
  return out
}
`.trimStart())

  // 3. Directive-gated // @vibe .ts file
  writeFileSync(join(work, "src/directive.ts"), `// @vibe
import { double } from "./lib.vibe"

export effect function fromDirective(n: number): number!never {
  const doubled = try double(n)
  return doubled + 1
}
`)

  const result = spawnSync(tsgo, ["-p", ".", "--pretty", "false", "--runExternalCode"], { cwd: work, encoding: "utf8" })
  run = { status: result.status, out: result.stdout + result.stderr }
})

after(() => { if (work && process.env.KEEP !== "1") rmSync(work, { recursive: true, force: true }) })

test("patched tsgo compiles .vibe and // @vibe .ts with zero errors and emits .js, .js.map and .d.ts", { skip }, () => {
  assert.equal(run.status, 0, run.out)
  for (const file of ["lib.js", "lib.js.map", "lib.d.ts", "app.js", "app.js.map", "app.d.ts", "directive.js", "directive.js.map"]) {
    assert.ok(existsSync(join(work, "dist", file)), `missing emitted ${file}`)
  }
  assert.ok(!existsSync(join(work, "dist/lib.vibe.js")), "should emit lib.js, not lib.vibe.js")
  assert.match(readFileSync(join(work, "dist/app.js"), "utf8"), /from "\.\/lib\.js"/)
  assert.match(readFileSync(join(work, "dist/directive.js"), "utf8"), /from "\.\/lib\.js"/)
  assert.doesNotMatch(readFileSync(join(work, "dist/app.js"), "utf8"), /vibelang-ts-mapper\/prelude/)
})

test("emitted JS executes end-to-end in Node against vibelang-runtime + effect", { skip }, async () => {
  assert.equal(run.status, 0, run.out)
  const { Effect } = await import(pathToFileURL(join(effectDir, "dist/index.js")).href)
  const app = await import(pathToFileURL(join(work, "dist/app.js")).href)
  const dir = await import(pathToFileURL(join(work, "dist/directive.js")).href)

  assert.equal(await Effect.runPromise(app.basicAndErrors("abc")), "abc:6")
  assert.equal(await Effect.runPromise(app.basicAndErrors("missing")), "not-found:missing")
  assert.equal(await Effect.runPromise(app.catchEffectHandler(false)), "ok:4")
  assert.equal(await Effect.runPromise(app.catchEffectHandler(true)), "caught:bad:boom")
  assert.equal(await Effect.runPromise(app.fallbackCatch()), "fb:missing")
  assert.equal(await Effect.runPromise(app.concurrencyDemo([3, 5, 2])), 6 + 11 + (6 + 10 + 4))
  assert.equal(await Effect.runPromise(app.sumStream(4)), 10 + 20 + 30 + 40)
  assert.equal(await Effect.runPromise(app.uninterruptibleDemo()), 42)
  assert.equal(await Effect.runPromise(app.serviceDemo()), 11 + 12)
  assert.deepEqual(await Effect.runPromise(app.dataBrandSchemaMatch(app.sampleShape)), {
    area: 12,
    posOk: true,
    posBad: false,
    decoded: "Ada:36",
    matched: "three:4",
  })
  assert.equal(app.Greet.key, "Greet")
  assert.equal(app.Greet.tier, "sealed")
  assert.equal(app.GreetFlow.key, "GreetFlow")
  assert.equal(await Effect.runPromise(app.runWorkflowDemo()), "hello world")
  assert.equal(await Effect.runPromise(dir.fromDirective(10)), 21)
})

test("emitted .js.map maps generated positions back to original .vibe source coordinates", { skip }, () => {
  assert.equal(run.status, 0, run.out)
  const orig = readFileSync(join(work, "src/lib.vibe"), "utf8")
  const js = readFileSync(join(work, "dist/lib.js"), "utf8")
  const map = JSON.parse(readFileSync(join(work, "dist/lib.js.map"), "utf8"))
  assert.equal(map.version, 3)
  assert.deepEqual(map.sourcesContent, [orig])
  assert.match(js, /\/\/# sourceMappingURL=lib\.js\.map\s*$/)

  const entries = decodeMappings(map)
  for (const needle of ["n * 2", `"missing"`, "counter.next()"]) {
    const genPos = lineColOf(js, needle)
    const origPos = lineColOf(orig, needle)
    const onLine = entries.filter(e => e.genLine === genPos.line && e.genCol <= genPos.col)
    const nearest = onLine.at(-1)
    assert.ok(nearest, `no source map entry on generated line ${genPos.line} before col ${genPos.col} for ${needle}`)
    assert.equal(nearest.origLine, origPos.line, `wrong original line for ${needle}: got ${nearest.origLine}, want ${origPos.line}`)
  }
})
