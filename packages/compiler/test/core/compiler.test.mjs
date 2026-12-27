import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, normalize } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { checkProjectTrace } from "./project-oracle.mjs"
import { definePlugin, transformSource } from "../../core/index.mjs"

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

function consumerFixture(t) {
  const project = fixture(t)
  const {dir} = project
  mkdirSync(join(dir, "node_modules"))
  symlinkSync(fileURLToPath(new URL("../..", import.meta.url)), join(dir, "node_modules/vibelang"), "junction")
  return project
}

test("strict NodeNext consumers see vibelang/register as a module with no exports", t => {
  const {write, run} = consumerFixture(t)
  write("src/register.mts", `
    import "vibelang/register"
    type NoExports<T extends never> = T
    type RegisterExports = NoExports<keyof typeof import("vibelang/register")>
  `)
  const checked = run(["--noEmit"], tsc)
  assert.equal(checked.status, 0, checked.stdout + checked.stderr)
})

test("CommonJS and ES module consumers can load the API that TypeScript accepts", t => {
  const {dir, write, run} = consumerFixture(t)
  const source = 'import {definePlugin} from "vibelang"; console.log(typeof definePlugin)\n'
  for (const extension of ["cts", "mts"]) write("src/consumer." + extension, source)
  const checked = run([], tsc)
  assert.equal(checked.status, 0, checked.stdout + checked.stderr)
  for (const extension of ["mjs", "cjs"]) {
    const loaded = run([], join(dir, "dist/src/consumer." + extension))
    assert.equal(loaded.status, 0, loaded.stderr)
    assert.equal(loaded.stdout.trim(), "function")
  }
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

test("a repeated error is reported in every file, in upstream order", t => {
  const {dir, write, run} = fixture(t)
  const args = ["--pretty", "false", "--noEmit"]
  // The first file has the latest error, so ordering by position alone would show it last.
  const sources = {a: '\n\nexport const amount: number = "wrong"\n', b: 'export const amount: number = "wrong"\n',
    c: 'export const amount: number = "wrong"\n'}
  for (const [name, text] of Object.entries(sources)) write("src/" + name + ".ts", text)
  const reference = run(args, tsc)
  assert.equal(reference.stdout.match(/error TS2322/g)?.length, 3, reference.stdout)
  write("unused.mjs", directive("unused", "unused form", ""))
  write("vibe.config.json", '{"plugins":["./unused.mjs"]}')
  const plain = run(args)
  assert.notEqual(plain.status, 0)
  assert.equal(plain.stdout, reference.stdout)
  for (const [name, text] of Object.entries(sources)) {
    rmSync(join(dir, "src", name + ".ts"))
    write("src/" + name + ".vibe", text)
  }
  assert.equal(run(args).stdout, reference.stdout.replaceAll(".ts(", ".vibe("))
})

test("errors that map to the same authored range are still reported once", t => {
  const {write, run} = fixture(t)
  write("pair.mjs", directive("pair", "pair form", 'const one: number = "x"; const two: number = "x"'))
  write("vibe.config.json", '{"plugins":["./pair.mjs"]}')
  for (const name of ["a", "b"]) write("src/" + name + ".vibe", "pair form\nexport {}\n")
  assert.deepEqual(run(["--pretty", "false", "--noEmit"]).stdout.match(/^.*error TS2322/gm),
    ["src/a.vibe(1,1): error TS2322", "src/b.vibe(1,1): error TS2322"])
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

test("definePlugin validates checkProject, phase, and whitespace-only ordering constraints", () => {
  const valid = definePlugin({
    name: "valid",
    forms: ["KW"],
    phase: "syntax",
    before: ["other"],
    after: ["base"],
    checkProject: () => [],
    transform: () => ({ edits: [] })
  })
  assert.equal(valid.name, "valid")
  assert.throws(
    () => definePlugin({ name: "bad-check", forms: [], checkProject: "nope", transform: () => ({ edits: [] }) }),
    /bad-check: checkProject must be a function/
  )
  assert.throws(
    () => definePlugin({ name: "bad-before", forms: [], before: ["   "], transform: () => ({ edits: [] }) }),
    /bad-before: before must list plugin names/
  )
  assert.throws(
    () => definePlugin({ name: "bad-after", forms: [], after: [""], transform: () => ({ edits: [] }) }),
    /bad-after: after must list plugin names/
  )
  assert.throws(
    () => definePlugin({ name: "bad-phase", forms: [], phase: "emit", transform: () => ({ edits: [] }) }),
    /bad-phase: phase must be syntax or validation/
  )
})

test("transformSource attributes null edits, non-array diagnostics, and handles unsorted and co-located edits", () => {
  const nullEdit = { name: "bad-null", transform: () => ({ edits: [null, { start: 0, end: 1, text: "x" }] }) }
  assert.throws(() => transformSource("input.ts", "abcd", [{ plugin: nullEdit }]), /bad-null: invalid or overlapping/)

  const badDiag = { name: "bad-diag", transform: () => ({ edits: [], diagnostics: "not-an-array" }) }
  assert.throws(() => transformSource("input.ts", "abcd", [{ plugin: badDiag }]), /bad-diag: expected an array of diagnostics/)

  const unsorted = {
    name: "reorder",
    transform: () => ({
      edits: [
        { start: 3, end: 4, text: "D" },
        { start: 1, end: 1, text: "1" },
        { start: 1, end: 1, text: "2" },
        { start: 0, end: 1, text: "A" }
      ]
    })
  }
  const out = transformSource("input.ts", "abcd", [{ plugin: unsorted }])
  assert.equal(out.source, "A12bcD")
  assert.equal(out.hasEdits, true)
  const unchanged = transformSource("input.ts", "abcd", [{ plugin: { name: "noop", transform: () => ({ edits: [] }) } }])
  assert.equal(unchanged.hasEdits, false)
  assert.equal(unchanged.originalPosition(3), 3)
})

test("position and editable-span lookups match a linear oracle across randomized multi-stage edits", () => {
  // Deterministic PRNG (mulberry32) so failures are 100% reproducible.
  let seed = 0x517cc1b7
  const nextInt = (max) => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return (((x ^ (x >>> 14)) >>> 0) % max)
  }
  const replacements = ["", "!", "XY", "a\nb", "😀", "long_replacement"]

  function referenceStages(original, stageEdits) {
    let source = original
    const stages = []
    for (const edits of stageEdits) {
      if (!edits.length) continue
      const chunks = []
      const spans = []
      let from = 0, to = 0
      const push = (text, s, e, unchanged) => {
        chunks.push(text)
        spans.push({ start: to, end: to + text.length, original: s, originalEnd: e, unchanged })
        to += text.length
      }
      for (const { start, end, text } of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
        if (start > from) push(source.slice(from, start), from, start, true)
        push(text, start, end, false)
        from = end
      }
      if (from < source.length) push(source.slice(from), from, source.length, true)
      stages.push(spans)
      source = chunks.join("")
    }
    return {
      source,
      project(offset, atEnd, reverse) {
        const size = reverse ? source.length : original.length
        let p = Math.min(size, Math.max(0, offset))
        const [lo, hi, out, limit] = reverse
          ? ["start", "end", "original", "originalEnd"]
          : ["original", "originalEnd", "start", "end"]
        for (const spans of reverse ? stages.toReversed() : stages) {
          const span = spans.find(part => atEnd ? p <= part[hi] : p < part[hi])
          if (!span) p = spans.at(-1)[limit]
          else if (span.unchanged) p += span[out] - span[lo]
          else p = atEnd ? span[limit] : span[out]
        }
        return p
      },
      isEditableSpan(start, length) {
        if (start < 0 || length < 0 || start + length > source.length) return false
        for (let i = stages.length - 1; i >= 0; i--) {
          const copied = stages[i].find((part) => part.unchanged && part.start <= start && start + length <= part.end)
          if (!copied) return false
          start = copied.original + start - copied.start
        }
        return true
      }
    }
  }

  for (let trial = 0; trial < 80; trial++) {
    const original = "😀a0b1c2d3e4f5g6h7".slice(0, 4 + nextInt(14))
    let currentLen = original.length
    const stageEdits = []
    const stageCount = 1 + nextInt(3)
    for (let s = 0; s < stageCount; s++) {
      const edits = []
      let cursor = 0
      const editCount = nextInt(5)
      for (let e = 0; e < editCount && cursor <= currentLen; e++) {
        const start = cursor + nextInt(Math.max(1, currentLen - cursor + 1))
        if (start > currentLen) break
        const end = start + nextInt(Math.min(4, currentLen - start + 1))
        const text = replacements[nextInt(replacements.length)]
        edits.push({ start, end, text })
        cursor = end
      }
      stageEdits.push(edits)
      const applied = transformSource("fuzz.ts", "x".repeat(currentLen), [{ plugin: { name: "s", transform: () => ({ edits }) } }])
      currentLen = applied.source.length
    }
    const plugins = stageEdits.map((edits, idx) => ({ plugin: { name: "p" + idx, transform: () => ({ edits }) } }))
    const actual = transformSource("fuzz.ts", original, plugins)
    const oracle = referenceStages(original, stageEdits)
    assert.equal(actual.source, oracle.source)
    for (const atEnd of [false, true]) {
      for (const reverse of [false, true]) {
        const size = reverse ? actual.source.length : original.length
        const map = reverse ? actual.originalPosition : actual.generatedPosition
        let previous = 0
        for (let offset = -1; offset <= size + 1; offset++) {
          const current = map(offset, atEnd)
          const label = `trial=${trial} reverse=${reverse} atEnd=${atEnd} offset=${offset}`
          assert.equal(current, oracle.project(offset, atEnd, reverse), label)
          assert.ok(previous <= current, label)
          previous = current
        }
      }
    }
    for (let start = -1; start <= actual.source.length + 1; start++) {
      for (let length = -1; length <= Math.min(6, actual.source.length - Math.max(0, start) + 1); length++) {
        const label = `trial=${trial} start=${start} length=${length}`
        const editable = oracle.isEditableSpan(start, length)
        assert.equal(actual.isEditableSpan(start, length), editable, label)
        // A nonempty copied span has unambiguous inward-facing boundaries.
        if (editable && length > 0) {
          const left = actual.originalPosition(start)
          const right = actual.originalPosition(start + length, true)
          assert.equal(right - left, length, label)
          assert.equal(original.slice(left, right), actual.source.slice(start, start + length), label)
          assert.equal(actual.generatedPosition(left), start, label)
          assert.equal(actual.generatedPosition(right, true), start + length, label)
        }
      }
    }
  }
})

test("checkProject rejects non-array return values and diagnostics without fileName", (t) => {
  const { write, run } = fixture(t)
  write("src/app.ts", "export const x = 1\n")
  write("vibe.config.json", '{"plugins":["./bad.mjs"]}')
  write("bad.mjs", 'export default { name: "bad", forms: [], transform: () => ({ edits: [] }), checkProject: () => undefined }')
  const nonArray = run(["--noEmit"])
  assert.notEqual(nonArray.status, 0)
  assert.match(nonArray.stderr, /bad: checkProject must return an array of diagnostics/)

  write("bad.mjs", 'export default { name: "bad", forms: [], transform: () => ({ edits: [] }), checkProject: () => [{ start: 0, length: 1, message: "missing file" }] }')
  const missingFile = run(["--noEmit"])
  assert.notEqual(missingFile.status, 0)
  assert.match(missingFile.stderr, /bad: invalid diagnostic/)
})

test("core/index.d.mts declarations typecheck cleanly under strict mode", (t) => {
  const { dir, write } = fixture(t)
  const entryPath = fileURLToPath(new URL("../../core/index.mjs", import.meta.url))
  const consumer = join(dir, "check-types.mts")
  write("check-types.mts", `
    import { definePlugin, hasConfiguredPlugins, loadPlugins, transformSource, type TransformResult } from ${JSON.stringify(entryPath)}
    const plugin = definePlugin({
      name: "typed",
      phase: "syntax",
      forms: ["KW"],
      before: ["validator"],
      checkProject({ program, sources, sourcePath, stageInput }) {
        void program; void sources; void sourcePath("a.ts"); void stageInput("a.ts")
        return []
      },
      transform({ source }) {
        return { edits: [{ start: 0, end: 0, text: "" }], diagnostics: [{ start: 0, length: source.length, message: "ok" }] }
      }
    })
    const configured: boolean = hasConfiguredPlugins("vibe.config.json", (p: string) => void p)
    void configured
    const loaded = loadPlugins("vibe.config.json", (p: string) => void p)
    void loaded
    const res: TransformResult = transformSource("a.ts", "const x = 1", [{ plugin }])
    const flag: boolean = res.hasEdits
    void flag
  `)
  const program = ts.createProgram([consumer], {
    strict: true,
    noEmit: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.deepEqual(
    diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    []
  )
})

test("loadPlugins reports missing default exports and position mappers clamp out-of-range offsets", async (t) => {
  const { dir, write } = fixture(t)
  const { loadPlugins } = await import("../../core/index.mjs")
  write("no-default.mjs", "export const plugin = { name: 'named', forms: [], transform: () => ({ edits: [] }) }\n")
  write("vibe.config.json", '{"plugins":["./no-default.mjs"]}')
  await assert.rejects(loadPlugins(join(dir, "vibe.config.json")), /\.\/no-default\.mjs must export a default language plugin/)

  const unchanged = transformSource("a.ts", "hello", [])
  assert.equal(unchanged.originalPosition(-5), 0)
  assert.equal(unchanged.originalPosition(99), 5)
  assert.equal(unchanged.generatedPosition(-5), 0)
  assert.equal(unchanged.generatedPosition(99), 5)

  const edited = transformSource("a.ts", "hello", [{ plugin: { name: "e", transform: () => ({ edits: [{ start: 1, end: 2, text: "EE" }] }) } }])
  assert.equal(edited.originalPosition(-10), 0)
  assert.equal(edited.originalPosition(999), 5)
  assert.equal(edited.generatedPosition(-10), 0)
  assert.equal(edited.generatedPosition(999), 6)
})

test("compile honors --pretty and remaps relatedInformation even when primary diagnostic is untracked", async (t) => {
  const { dir, write, run } = fixture(t)
  write("shift.mjs", directive("shift", "SHIFT", "/* pad1\npad2\npad3 */\nexport const pad = 1;\n"))
  write("vibe.config.json", '{"plugins":["./shift.mjs"]}')
  write("src/types.vibe", "SHIFT\nexport interface Person { required: string }\n")
  write("src/app.vibe", 'SHIFT\nimport type { Person } from "./types.vibe.js";\nexport const p: Person = {};\n')
  const prettyOut = run(["--noEmit", "--pretty", "true"])
  assert.notEqual(prettyOut.status, 0)
  const plain = prettyOut.stdout.replace(/\x1b\[[0-9;]*m/g, "")
  assert.match(plain, /src\/app\.vibe:3:14 - error TS2741/)
  assert.match(plain, /src\/types\.vibe:2:27/)

  // Verify remap() still remaps relatedInformation when the parent diagnostic has no tracked file.
  const { createProject } = await import("../../core/project.mjs")
  const proj = createProject([{ plugin: { name: "shift", transform: ({ source }) => {
    const i = source.indexOf("SHIFT")
    return { edits: i < 0 ? [] : [{ start: i, end: i + 5, text: "/* 1\n2\n3 */" }] }
  } } }])
  const virtualTypes = join(dir, "src/types.vibe.ts")
  const text = proj.host.readFile(virtualTypes)
  const generatedFile = ts.createSourceFile(virtualTypes, text, ts.ScriptTarget.Latest)
  const reqIdx = text.indexOf("required")
  const remapped = proj.remap({
    category: ts.DiagnosticCategory.Error,
    code: 9999,
    file: undefined,
    start: undefined,
    length: undefined,
    messageText: "global issue",
    relatedInformation: [{
      category: ts.DiagnosticCategory.Message,
      code: 9998,
      file: generatedFile,
      start: reqIdx,
      length: 8,
      messageText: "declared here"
    }]
  })
  assert.equal(normalize(remapped.relatedInformation[0].file.fileName), join(dir, "src/types.vibe"))
  assert.equal(remapped.relatedInformation[0].start, "SHIFT\nexport interface Person { ".length)
})

test("plugins without a TypeScript project or source files fail with upstream's usage", t => {
  const {dir, write, run} = fixture(t)
  rmSync(join(dir, "tsconfig.json"))
  write("one.mjs", directive("one", "TOKEN", "42"))
  write("vibe.config.json", '{"plugins":["./one.mjs"]}')
  write("app.ts", "export const amount: string = TOKEN\n")
  const actual = run(["--noEmit"]), reference = run(["--noEmit"], tsc)
  assert.equal(actual.status, 1, "an unchecked project must not look like a passing check")
  assert.equal(actual.status, reference.status)
  assert.equal(actual.stdout, reference.stdout)
  assert.match(run(["app.ts", "--noEmit"]).stdout, /app\.ts\(1,14\): error TS2322/)
})

test("projects with authored sources keep upstream's exit statuses", t => {
  const {dir, write, run} = fixture(t)
  for (const options of [{}, {noEmitOnError: true}, {noEmit: true}]) {
    write("tsconfig.json", JSON.stringify({compilerOptions: {module: "NodeNext", strict: true, rootDir: ".", outDir: "dist", ...options}, include: ["src"]}))
    write("src/app.ts", 'export const amount: number = "wrong"\n')
    const reference = run([], tsc)
    rmSync(join(dir, "src/app.ts"))
    write("src/app.vibe", 'export const amount: number = "wrong"\n')
    const actual = run([])
    rmSync(join(dir, "src/app.vibe"))
    assert.match(actual.stdout, /app\.vibe\(1,14\): error TS2322/)
    assert.equal(actual.status, reference.status, JSON.stringify(options))
  }
})

// d39284c44 and 91bfad783. Exercise both runtime export conditions and both
// boundary biases. Prefix and suffix lengths are UTF-16 code units.
test("CommonJS and ESM plugin consumers agree on replacement boundaries", async () => {
  const { createRequire } = await import("node:module")
  const common = createRequire(import.meta.url)("vibelang")
  const esm = await import("vibelang")
  for (const name of ["definePlugin", "loadPlugins", "hasConfiguredPlugins", "transformSource"]) {
    assert.equal(typeof common[name], "function")
    assert.equal(common[name], esm[name])
  }
  const positions = []
  for (let removed = 0; removed <= 8; removed++) {
    for (let inserted = 0; inserted <= 8; inserted++) {
      const input = "😀" + "a".repeat(removed) + "xyz"
      const text = "b".repeat(inserted)
      const plugin = common.definePlugin({
        name: "hole", forms: [],
        transform: () => ({ edits: [{ start: 2, end: 2 + removed, text }] })
      })
      const projection = esm.transformSource("file.ts", input, [{ plugin }])
      assert.equal(projection.source, "😀" + text + "xyz")
      for (const end of [false, true]) {
        for (const [map, from, to] of [
          [projection.generatedPosition, removed, inserted],
          [projection.originalPosition, inserted, removed]
        ]) {
          const actual = Array.from({ length: from + 6 }, (_, i) => map(i, end))
          // Range ends attach to the preceding span, starts to the following
          // one. Within a replacement each bias collapses to one boundary.
          const expected = end
            ? [0, 1, 2, ...Array(from).fill(to + 2), to + 3, to + 4, to + 5]
            : [0, 1, ...Array(from).fill(2), to + 2, to + 3, to + 4, to + 5]
          assert.deepEqual(actual, expected)
          positions.push(actual)
        }
      }
    }
  }
  checkProjectTrace("positions", positions, "SourceMap")
})

test("source positions compose in plugin order and unwind in reverse for every pair of short edits", () => {
  function* replacements(size) {
    for (let start = 0; start <= size; start++) {
      for (let end = start; end <= size; end++) {
        for (const text of ["", "x", "😀"]) yield { start, end, text }
      }
    }
  }
  const stage = (name, edit) => ({ plugin: definePlugin({
    name, forms: [], transform: () => ({ edits: [edit] })
  }) })
  const input = "😀a"
  const pairs = []
  for (const first of replacements(input.length)) {
    const a = stage("first", first)
    const one = transformSource("file.ts", input, [a])
    for (const second of replacements(one.source.length)) {
      const b = stage("second", second)
      const two = transformSource("file.ts", one.source, [b])
      const both = transformSource("file.ts", input, [a, b])
      assert.equal(both.source, two.source)
      for (const end of [false, true]) {
        const label = JSON.stringify({first, second, end})
        const forward = Array.from({length: input.length + 1}, (_, i) => both.generatedPosition(i, end))
        const backward = Array.from({length: both.source.length + 1}, (_, i) => both.originalPosition(i, end))
        assert.deepEqual(forward, forward.map((_, i) => two.generatedPosition(one.generatedPosition(i, end), end)), label)
        assert.deepEqual(backward, backward.map((_, i) => one.originalPosition(two.originalPosition(i, end), end)), label)
        pairs.push(forward, backward)
      }
    }
  }
  assert.equal(pairs.length, 975 * 4)
  checkProjectTrace("pairs", pairs, "SourceMap")
})
