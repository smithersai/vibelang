import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { transformSource } from "../../core/index.mjs"

const cli = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-core-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(join(dir, file), text)
  const run = (args, entry = cli) => spawnSync(process.execPath, [entry, ...args], { cwd: dir, encoding: "utf8" })
  write("package.json", '{"type":"module"}')
  write("tsconfig.json", JSON.stringify({ compilerOptions: {
    target: "ES2022", module: "NodeNext", strict: true, outDir: "dist", rootDir: ".",
    declaration: true, sourceMap: true, inlineSources: true, noEmitOnError: true
  }, include: ["src"] }))
  mkdirSync(join(dir, "src"))
  return { dir, write, run }
}

test("a project without configuration has upstream diagnostics, output and exit status", t => {
  const {dir, write, run} = fixture(t)
  write("src/app.ts", "export const amount: number = 42\n")
  assert.equal(run([]).status, 0)
  const emitted = readFileSync(join(dir, "dist/src/app.js"))
  assert.equal(run([], tsc).status, 0)
  assert.deepEqual(readFileSync(join(dir, "dist/src/app.js")), emitted)
  write("src/app.ts", 'export const amount: number = "wrong"\n')
  const actual = run(["--pretty", "false", "--noEmit"])
  const reference = run(["--pretty", "false", "--noEmit"], tsc)
  assert.notEqual(actual.status, 0)
  assert.equal(actual.status, reference.status)
  assert.equal(actual.stdout, reference.stdout)
})

function directive(name, before, after) {
  return `export default {
    name: ${JSON.stringify(name)}, forms: [${JSON.stringify(before)}],
    transform({source}) {
      const start = source.indexOf(${JSON.stringify(before)});
      return {edits: start < 0 ? [] : [{start, end: start + ${before.length}, text: ${JSON.stringify(after)}}]};
    }
  }`
}

test("plugins load from the project, compose, check, emit declarations and map authors' sources", t => {
  const {dir, write, run} = fixture(t)
  write("one.mjs", directive("one","first form","second form"))
  write("two.mjs", directive("two","second form","40 + 2"))
  write("vibe.config.json", '{"plugins":["./one.mjs","./two.mjs"]}')
  const source = "export const answer: number = first form\n"
  write("src/value.vibe", source)
  write("src/main.ts", 'import {answer} from "./value.vibe.js"; console.log(answer)\n')
  const out = run([])
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.equal(run([],join(dir,"dist/src/main.js")).stdout.trim(), "42")
  assert.match(readFileSync(join(dir,"dist/src/value.vibe.d.ts"),"utf8"), /answer: number/)
  const map = JSON.parse(readFileSync(join(dir,"dist/src/value.vibe.js.map"),"utf8"))
  assert.equal(map.sources[0], "../../src/value.vibe")
  assert.equal(map.sourcesContent[0], source)
  write("src/value.vibe", 'export const answer: number = first form; const bad: number = "x"\n')
  const bad = run([])
  assert.notEqual(bad.status, 0)
  assert.equal((bad.stdout.match(/error TS2322/g) ?? []).length, 1)
  assert.match(bad.stdout, /src\/value\.vibe\(1,49\): error TS2322/)
  write("two.mjs", directive("two","first form","40 + 2"))
  assert.match(run([]).stderr, /first form is claimed by both one and two/)
})

test("syntax plugin diagnostics prevent emission and point at the author's input", t => {
  const {dir, write, run} = fixture(t)
  write("one.mjs", directive("one","TOKEN","extra\nlines\nTOKEN"))
  write("guard.mjs", 'export default {name:"guard", forms:[], transform({source}) {return {edits:[],diagnostics:[{start:source.lastIndexOf("TOKEN"),length:5,message:"unknown symbol"}]}}}')
  write("vibe.config.json", '{"plugins":["./one.mjs","./guard.mjs"]}')
  write("src/value.ts","const v = TOKEN\n")
  const out = run([])
  assert.notEqual(out.status,0)
  assert.match(out.stdout, /value\.ts\(1,11\).*guard: unknown symbol/)
  assert.throws(() => readFileSync(join(dir,"dist/src/value.js")), /ENOENT/)
})

test("overlapping edits are attributed to the provider", () => {
  const plugin = {name:"broken", transform:()=>({edits:[{start:1,end:3,text:""},{start:2,end:4,text:""}]})}
  assert.throws(() => transformSource("input.ts","1234",[{plugin}]), /broken: invalid or overlapping/)
})

test("composed presets resolve relative to their own packages and share inherited configurations once", async t => {
  const {dir, write} = fixture(t)
  const {loadPlugins} = await import("../../core/index.mjs")
  mkdirSync(join(dir, "preset"))
  write("preset/form.mjs", directive("local", "first form", "40 + 2"))
  write("preset/base.json", '{"plugins":["./form.mjs"]}')
  write("preset/left.json", '{"extends":"./base.json"}')
  write("preset/right.json", '{"extends":"./base.json"}')
  write("vibe.config.json", '{"extends":["./preset/left.json","./preset/right.json"]}')
  const seen = []
  const plugins = await loadPlugins(join(dir, "vibe.config.json"), path => seen.push(path))
  assert.deepEqual(plugins.map(entry => entry.plugin.name), ["local"])
  assert.equal(seen.length, 4)
  assert.equal(transformSource("a.ts", "first form", plugins).source, "40 + 2")
  write("preset/base.json", '{"extends":"../vibe.config.json"}')
  await assert.rejects(loadPlugins(join(dir, "vibe.config.json")), /Cycle in language configuration/)
})

test("maps preserve URL source roots with authored filenames and content", t => {
  const {dir, write, run} = fixture(t)
  write("one.mjs", directive("one", "first form", "0"))
  write("vibe.config.json", '{"plugins":["./one.mjs"]}')
  const source = "export const value = first form\n"
  write("src/value.vibe", source)
  const result = run(["--sourceRoot", "https://sources.example/project/"])
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const map = JSON.parse(readFileSync(join(dir,"dist/src/value.vibe.js.map"), "utf8"))
  assert.equal(map.sourceRoot, "https://sources.example/project/")
  assert.deepEqual(map.sources, ["src/value.vibe"])
  assert.deepEqual(map.sourcesContent, [source])
})

test("a nested TypeScript project chooses whether to inherit its parent's plugins", t => {
  const {dir, write, run} = fixture(t)
  write("one.mjs", directive("one", "first form", "42"))
  write("vibe.config.json", '{"plugins":["./one.mjs"]}')
  mkdirSync(join(dir, "child"))
  write("child/tsconfig.json", '{"compilerOptions":{"noEmit":true},"files":["entry.ts"]}')
  write("child/entry.ts", "export const amount = first form")
  const args = ["-p", "child", "--pretty", "false"]
  assert.notEqual(run(args).status, 0)
  assert.equal(run(args).stdout, run(args, tsc).stdout)
  write("child/vibe.config.json", '{"extends":"../vibe.config.json"}')
  const inherited = run(args)
  assert.equal(inherited.status, 0, inherited.stdout + inherited.stderr)
})

test("a whole-project checker sees its own stage and maps errors past earlier edits", t => {
  const {dir, write, run} = fixture(t)
  write("before.mjs", directive("before", "short", "aMuchLongerName"))
  write("after.mjs", directive("after", "aMuchLongerName", "x"))
  write("check.mjs", `export default {name:"guard", forms:[],
    transform(input) {
      if (!input.projectCheck) throw Error("missing project context")
      return {edits:[]}
    },
    checkProject({program, sources, stageInput}) {
      const [path] = sources.keys()
      const stage = stageInput(path)
      const programPath = program.getSourceFiles().find(x => x.fileName.endsWith("app.vibe.ts")).fileName
      if (stageInput(programPath) !== stage || !stage.source.includes("aMuchLongerName")) throw Error("incorrect stage")
      const start = stage.originalPosition(stage.source.indexOf("bad"))
      return [{fileName:path, start, length:3, message:"project issue"}]
    }
  }`)
  write("vibe.config.json", '{"plugins":["./before.mjs","./check.mjs","./after.mjs"]}')
  write("src/app.vibe","const short = 0, bad = 1")
  const result = run([])
  assert.notEqual(result.status, 0)
  assert.match(result.stdout, /src\/app\.vibe\(1,18\): error TS95001: guard: project issue/)
})

test("validation plugins receive lowered syntax regardless of their configuration position", async t => {
  const {dir, write} = fixture(t)
  const {loadPlugins} = await import("../../core/index.mjs")
  write("guard.mjs", 'export default {name:"guard",phase:"validation",forms:[],transform(){return {edits:[]}}}')
  write("one.mjs", directive("one", "one form", "42"))
  write("vibe.config.json", '{"plugins":["./guard.mjs","./one.mjs"]}')
  const plugins = await loadPlugins(join(dir, "vibe.config.json"))
  assert.deepEqual(plugins.map(entry => entry.plugin.name), ["one", "guard"])
  write("conflict.mjs", 'export default {name:"conflict",phase:"validation",before:["one"],forms:[],transform(){return {edits:[]}}}')
  write("vibe.config.json", '{"plugins":["./conflict.mjs","./one.mjs"]}')
  await assert.rejects(loadPlugins(join(dir, "vibe.config.json")), /cyclic plugin ordering/)
})

test("position lookup preserves both boundary biases across adjacent edits and surrogate pairs", () => {
  const edits = [
    { start: 2, end: 3, text: "" },
    { start: 3, end: 3, text: "!" },
    { start: 3, end: 4, text: "XY" },
    { start: 4, end: 5, text: "" }
  ]
  const map = transformSource("a.ts", "😀abcd", [{ plugin: { transform: () => ({ edits }) } }])
  assert.equal(map.source, "😀!XYd")
  const positions = (fn, end) => Array.from({length: 7}, (_, i) => fn(i, end))
  assert.deepEqual(positions(map.originalPosition, false), [0, 1, 3, 3, 3, 5, 6])
  assert.deepEqual(positions(map.originalPosition, true), [0, 1, 2, 3, 4, 4, 6])
  assert.deepEqual(positions(map.generatedPosition, false), [0, 1, 2, 3, 5, 5, 6])
  assert.deepEqual(positions(map.generatedPosition, true), [0, 1, 2, 2, 5, 5, 6])
})
