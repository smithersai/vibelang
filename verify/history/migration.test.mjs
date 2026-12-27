import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, posix, win32 } from "node:path"
import test from "node:test"
import { archive, compiler, proofTraces, scratch, ts } from "./archive.mjs"

const load = archive(".smithers/flows/migrate/lib", [
  "bun-check", "shell-commands", "platform", "import-meta-platform", "reference-outputs", "diagnostics", "util"
])
const { replaceBunCheck } = await load("bun-check")
const { shellCommands } = await load("shell-commands")
const { platformPath, splitBatchPlatform } = await load("platform")
const { containment, referenceRefreshPlan, refreshProjectReferences } = await load("reference-outputs")
const { newErrors, parseDiagnostics, assertFinished } = await load("diagnostics")

function permutations(words) {
  if (!words.length) return [[]]
  return words.flatMap((first, i) => permutations(words.filter((_, j) => i !== j)).map(rest => [first, ...rest]))
}

test("#332 forced Bun builds preserve projects and options in every flag order", t => {
  const { root, write } = scratch(t)
  write("my app/tsconfig.json", { compilerOptions: { types: [], skipLibCheck: true, outDir: "out" }, files: ["main.ts"] })
  write("my app/main.ts", "export const label: number = 1")
  for (const flag of ["-b", "--build"]) {
    for (const selector of ["-p", "--project"]) {
      for (const args of permutations([flag, "--no-script", selector + ' "my app"', "--noEmit"])) {
        const script = "bun run pre && bun check " + args.join(" ") + " && bun run post"
        const result = replaceBunCheck(script)
        assert.equal(replaceBunCheck(result), result)
        const [pre, build, post] = shellCommands(result)
        assert.equal(pre.raw, "bun run pre")
        assert.equal(post.raw, "bun run post")
        const remaining = args.filter(arg => arg !== flag && arg !== "--no-script")
        assert.deepEqual(build.words, ["vibelang", flag, ...remaining.map(arg => arg.startsWith(selector) ? "my app" : arg)])
      }
    }
  }
  for (const script of ["bun check -b", "bun check -b '--no-script'", "bun check --no-script -b --unknown"]) {
    assert.equal(replaceBunCheck(script), script)
  }
  const [command] = shellCommands(replaceBunCheck('bun check -p "my app" --no-script -b'))
  const result = spawnSync(process.execPath, [compiler, ...command.words.slice(1)], { cwd: root, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  assert.match(readFileSync(join(root, "my app/out/main.js"), "utf8"), /label = 1/)
})

test("#351 platform extraction moves Node code out of TSX and Vibex, excluding declarations", t => {
  const { root, write } = scratch(t)
  const files = []
  for (const ext of ["tsx", "vibex"]) {
    for (let i = 0; i < 16; i++) {
      const name = "components/" + ext + i
      const file = name + "." + ext
      assert.equal(platformPath(file), name + ".platform.tsx")
      write(file, 'import { basename } from "node:path"\nexport const leaf = basename("dir/f' + i + '")\nexport const view = <span/>\n')
      write(name + ".d." + ext, "export declare const leaf: string")
      files.push(file, name + ".d." + ext)
    }
  }
  const result = splitBatchPlatform(root, files, ts, { throwBodies: false })
  assert.deepEqual(result.refused, [])
  assert.equal(result.splits.length, 32)
  for (const { file, platform } of result.splits) {
    assert.equal(platform, platformPath(file))
    const source = readFileSync(join(root, file), "utf8")
    assert.match(source, /<span\/>/)
    assert.doesNotMatch(source, /node:path/)
    assert.match(readFileSync(join(root, platform), "utf8"), /node:path/)
  }
})

test("indexed containment honors roots, component boundaries and native case rules", () => {
  for (const [paths, platform, base] of [[posix, "linux", "/work"], [win32, "win32", "C:\\work"]]) {
    let resolutions = 0
    const helpers = containment({ ...paths, resolve(...args) { resolutions++; return paths.resolve(...args) } }, platform)
    const pathsInTree = Array.from({ length: 2048 }, (_, i) => paths.join(base, "lib" + i, "out", "main.js"))
    const includes = helpers.descendantIndex(pathsInTree)
    const queries = [base, base.toUpperCase(), paths.parse(base).root, paths.join(base, "li"), paths.join(base, "other")]
    for (let i = 0; i < pathsInTree.length; i += 17) {
      queries.push(paths.dirname(pathsInTree[i]), pathsInTree[i], pathsInTree[i] + ".old")
    }
    for (const query of queries) {
      const expected = pathsInTree.some(path => helpers.inside(query, path))
      assert.equal(includes(query), expected, query)
    }
    assert.equal(resolutions, pathsInTree.length + queries.length)
    assert.deepEqual(helpers.outermostOutputs([base, ...pathsInTree]), [base])
  }
})

function graph(t, edges) {
  const { root, write } = scratch(t)
  const configs = edges.map((refs, i) => {
    const folder = "p" + i
    write(folder + "/main.ts", "export const revision = " + i)
    write(folder + "/tsconfig.json", {
      compilerOptions: { composite: true, outDir: "out", rootDir: ".", types: [], skipLibCheck: true },
      files: ["main.ts"], references: refs.map(target => ({ path: "../p" + target }))
    })
    return folder
  })
  return { root, write, configs, ts, compiler, log: join(root, "build.log") }
}

test("#352 refresh follows reverse references without rebuilding independent configurations", t => {
  // All 64 DAGs on four ordered vertices, with each possible single changed
  // project. The oracle searches from each potential consumer back to its inputs.
  const closures = []
  for (let mask = 0; mask < 64; mask++) {
    let bit = 0
    const edges = [0, 1, 2, 3].map(i => Array.from({ length: i }, (_, j) => j)
      .filter(() => mask & (1 << bit++)))
    const fixture = graph(t, edges)
    for (const changed of [0, 1, 2, 3]) {
      const depends = i => i === changed || edges[i].some(depends)
      const members = [0, 1, 2, 3].filter(i => depends(i) &&
        (edges[i].length > 0 || edges.some(refs => refs.includes(i))))
      const roots = members.filter(i => !members.some(other => edges[other].includes(i)))
      const config = i => "p" + i + "/tsconfig.json"
      const plan = referenceRefreshPlan({ ...fixture, changed: ["p" + changed + "/main.ts"] })
      assert.deepEqual(plan.projects, members.map(config))
      closures.push(plan.projects.map(name => Number(name[1])))
      assert.deepEqual(plan.roots, roots.map(config))
      assert.deepEqual(plan.outputs, members.map(i => "p" + i + "/out"))
    }
  }
  assert.deepEqual(closures, proofTraces().closures)
})

test("#352 tracked inputs stop cleanup before the first write, then a real build replaces stale outputs", async t => {
  const fixture = graph(t, [[], [0], [0], [1, 2], []])
  const { write, root, configs, log } = fixture
  configs.push("other")
  write("other/tsconfig.json", { extends: "./missing.json", files: [] })
  const stale = [0, 1, 2, 3, 4].map(i => write("p" + i + "/out/main.js", "STALE"))
  const input = { ...fixture, changed: ["p0/main.ts"] }
  const receipt = () => JSON.parse(readFileSync(log + ".json", "utf8"))
  const read = path => readFileSync(path, "utf8")
  await assert.rejects(refreshProjectReferences({ ...input, tracked: ["p3/out/main.js"] }), /unsafe project output/)
  assert.equal(receipt().state, "planning-failed")
  assert.ok(stale.every(path => read(path) === "STALE"))
  await refreshProjectReferences(input)
  assert.equal(receipt().state, "complete")
  assert.deepEqual(receipt().roots, ["p3/tsconfig.json"])
  for (let i = 0; i < 4; i++) {
    assert.ok(read(stale[i]).includes("revision = " + i))
    assert.ok(existsSync(join(root, "p" + i, "out/main.d.ts")))
  }
  assert.equal(read(stale[4]), "STALE")
})

test("diagnostics count repeated errors across migrations and reject interrupted checks", () => {
  const line = (file, n) => file + "(" + n + ",7): error TS2322: incompatible\r\n  related\r\n"
  for (const [before, after] of [["ts", "vibe"], ["tsx", "vibex"], ["mts", "vibe"]]) {
    for (let n = 0; n < 32; n++) {
      const baseline = parseDiagnostics(line("dir/x." + before, 1).repeat(n))
      const current = parseDiagnostics(line("dir/x." + after, 4).repeat(n + 1) + line("dir/y." + after, 4))
      assert.deepEqual(newErrors(baseline, current), current.slice(n))
      assert.deepEqual(current[0].notes, ["related"])
    }
  }
  const diagnostic = line("index.ts", 5)
  const result = { stdout: diagnostic, stderr: "", code: 1 }
  assert.doesNotThrow(() => assertFinished(result))
  for (const change of [{ signal: "SIGINT" }, { timedOut: true }, { stdout: "" },
    { stderr: "panic: unexpected" }, { stderr: "fatal error: interrupted" }]) {
    assert.throws(() => assertFinished({ ...result, ...change }), /did not finish/)
  }
})
