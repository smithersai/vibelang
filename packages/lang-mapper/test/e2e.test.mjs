// End to end on stock TypeScript 7 + patches/tsgo-contentmappers-ext.patch (packages/tsgo) with
// vibelang-lang-mapper as the content mapper and the probe stub pack: transform (.probe and // @probe .ts),
// diagnostic directives, checkFile with queryType and rule overrides, transformEmit.
//
//   sh scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test packages/lang-mapper/test/e2e.test.mjs
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const skip = tsgo ? false : "no patched tsgo; run sh scripts/tsgo/build.sh"
let work, run

before(() => {
  if (skip) return
  work = mkdtempSync(join(tmpdir(), "lang-mapper-e2e-"))
  mkdirSync(join(work, "src"))
  mkdirSync(join(work, "node_modules"))
  symlinkSync(join(here, ".."), join(work, "node_modules/vibelang-lang-mapper"))
  for (const file of ["probe.lang", "lower.ts", "check.ts", "emit.ts"]) cpSync(join(here, "packs/probe", file), join(work, file))
  writeFileSync(join(work, "package.json"), `{ "name": "e2e", "private": true }`)
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, module: "nodenext", target: "es2024", skipLibCheck: true, declaration: true,
      emitDeclarationOnly: true, rootDir: "src", outDir: "out" },
    contentMappers: [
      { package: "vibelang-lang-mapper", extensions: [".probe"], options: { composition: "./probe.lang" } },
      { package: "vibelang-lang-mapper", extensions: [".ts"], directive: "@probe", options: { composition: "./probe.lang", rules: { TwiceType: "error" } } },
    ],
    include: ["src"],
  }))
  writeFileSync(join(work, "src/a.probe"), "twice pair = 1 + 2\nexport const y: number = pair[0]\nexport const bad: number = \"s\"\n")
  writeFileSync(join(work, "src/d.ts"), "// @probe\ntwice two = \"x\"\nexport const z: string = two[1]\n")
  writeFileSync(join(work, "src/plain.ts"), "import { y } from \"./a.probe\"\nexport const total: number = y\n")
  const result = spawnSync(tsgo, ["-p", ".", "--pretty", "false", "--runExternalCode"], { cwd: work, encoding: "utf8" })
  run = { status: result.status, out: result.stdout + result.stderr }
})
after(() => { if (work && process.env.KEEP !== "1") rmSync(work, { recursive: true, force: true }) })

test("tsgo checks .probe and // @probe .ts through lang-mapper", { skip }, () => {
  assert.equal(run.status, 2, run.out)
  assert.doesNotMatch(run.out, /TS1\d{3}/, run.out)
  assert.doesNotMatch(run.out, /plain\.ts/, run.out)
  assert.doesNotMatch(run.out, /verify:false/, "the verify:false span's TS2322 is suppressed by its directive")
})

test("checkFile: queryType warning, rule override to error, replaced TS2322", { skip }, () => {
  const lines = run.out.split("\n").filter(Boolean)
  assert.ok(lines.some(l => /^src\/a\.probe\(1,7\): warning EK9001: twice: type readonly \[number, number\] \(\d+ project files\)$/.test(l)), run.out)
  assert.ok(lines.some(l => /^src\/d\.ts\(2,7\): error EK9001: twice: type readonly \["x", "x"\]/.test(l)), run.out)
  assert.ok(lines.some(l => l.startsWith("src/a.probe(3,14): error EK9002: checkFile replaced TS2322")), run.out)
  assert.doesNotMatch(run.out, /error TS2322/, run.out)
})

test("transformEmit stamps mapped declarations only", { skip }, () => {
  assert.match(readFileSync(join(work, "out/a.d.probe.ts"), "utf8"), /^\/\/ transformEmit: a\.d\.probe\.ts\n[\s\S]*export declare const y: number;/)
  assert.match(readFileSync(join(work, "out/d.d.ts"), "utf8"), /^\/\/ transformEmit: d\.d\.ts\n/)
  assert.doesNotMatch(readFileSync(join(work, "out/plain.d.ts"), "utf8"), /transformEmit/)
})
