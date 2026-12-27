import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { once } from "node:events"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { TextDocument } from "vscode-languageserver-textdocument"
import { EditorWorkspace } from "../../core/editor.mjs"
import { checkProjectTrace } from "./project-oracle.mjs"

const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
const read = (path) => readFileSync(path, "utf8")
const json = (path, value) => writeFileSync(path, JSON.stringify(value))
function fixture(t, stop) {
  const root = mkdtempSync(join(tmpdir(), "vibe-build-"))
  t.after(async () => {
    await stop?.()
    rmSync(root, { recursive: true, force: true })
  })
  return root
}
function check(cwd, args) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" })
  return { status: result.status, output: result.stdout + result.stderr }
}
function member(root, name, form, replacement, refs = []) {
  const dir = join(root, name)
  mkdirSync(dir)
  json(join(dir, "tsconfig.json"), {
    compilerOptions: {
      strict: true,
      lib: ["es2022"],
      types: [],
      skipLibCheck: true,
      composite: true,
      module: "NodeNext",
      target: "ES2022",
      outDir: "out",
      rootDir: ".",
      declarationMap: true,
      sourceMap: true,
      inlineSources: true
    },
    files: ["input.vibe"],
    references: refs.map((path) => ({ path }))
  })
  json(join(dir, "vibe.config.json"), { plugins: ["./plugin.mjs"] })
  writeFileSync(
    join(dir, "plugin.mjs"),
    `export default {
    name:"local", forms:[${JSON.stringify(form)}],
    transform({source}) {
      const keywords = [...source.matchAll(/\\b${form}\\b/g)].map(m => ({start:m.index,end:m.index+m[0].length,text:${JSON.stringify(replacement)}}));
      const markers = [...source.matchAll(/\\/\\/ (?:OK|FAULT)/g)].map(m => ({start:m.index,end:m.index+m[0].length,text:""}));
      return {edits: [...keywords, ...markers]};
    },
    checkProject({sources}) {
      return [...sources].flatMap(([fileName, source]) => source.includes("FAULT") ? [{fileName, start:source.indexOf("FAULT"), length:5, message:"blocked by project verification"}] : []);
    }
  }`
  )
  return dir
}

test("solution builds select plugins per reference, preserve maps, fail closed, and clean", (t) => {
  const root = fixture(t)
  const lib = member(root, "lib", "LIB", "export const"),
    app = member(root, "app", "APP", "export const", ["../lib"])
  json(join(root, "tsconfig.json"), { files: [], references: [{ path: "./app" }] })
  const source = 'LIB status = "ready"\n'
  writeFileSync(join(lib, "input.vibe"), source)
  writeFileSync(join(app, "input.vibe"), 'import {status} from "../lib/input.vibe.js"; APP result = status;')
  const one = check(root, ["-b", "--pretty", "false"])
  assert.equal(one.status, 0, one.output)
  assert.match(read(join(app, "out/input.vibe.d.ts")), /result = "ready"/)
  for (const extension of ["js.map", "d.ts.map"]) {
    const map = JSON.parse(read(join(lib, "out/input.vibe." + extension)))
    assert.deepEqual(map.sources, ["../input.vibe"])
    if (extension === "js.map") assert.deepEqual(map.sourcesContent, [source])
  }
  const out = join(lib, "out/input.vibe.js"),
    before = read(out)
  writeFileSync(join(lib, "input.vibe"), 'LIB status = "bad" // FAULT')
  const bad = check(root, ["--build"])
  assert.notEqual(bad.status, 0, bad.output)
  assert.match(bad.output, /lib\/input\.vibe\(1,23\).*blocked by project verification/)
  assert.equal(read(out), before)
  writeFileSync(join(lib, "input.vibe"), 'LIB status = "updated"')
  const fixed = check(root, ["-b"])
  assert.equal(fixed.status, 0, fixed.output)
  assert.match(read(join(app, "out/input.vibe.d.ts")), /result = "updated"/)
  const clean = check(root, ["-b", "--clean"])
  assert.equal(clean.status, 0, clean.output)
  assert.equal(existsSync(out), false)
})

for (const build of [false, true]) {
  test(
    (build ? "solution" : "project") + " watch rebuilds edits and recovers from failed project verification",
    { timeout: 90000 },
    async (t) => {
      let child
      const root = fixture(t, async () => {
        if (!child || child.exitCode !== null || child.signalCode !== null) return
        const exit = once(child, "exit")
        child.kill()
        await exit
      })
      const dir = member(root, "watched", "LOCAL", "export const")
      const file = join(dir, "input.vibe"),
        output = join(dir, "out/input.vibe.js")
      const config = JSON.parse(read(join(dir, "tsconfig.json")))
      delete config.files
      config.include = ["*.vibe"]
      json(join(dir, "tsconfig.json"), config)
      const plugin = join(dir, "plugin.mjs")
      writeFileSync(file, "LOCAL value = 1 // OK")
      let downstream
      if (build) {
        const app = member(root, "consumer", "APP", "export const", ["../watched"])
        json(join(root, "tsconfig.json"), { files: [], references: [{ path: "./consumer" }] })
        writeFileSync(
          join(app, "input.vibe"),
          'import {value} from "../watched/input.vibe.js"; APP result = value;'
        )
        downstream = join(app, "out/input.vibe.d.ts")
      }
      child = spawn(process.execPath, [bin, ...(build ? ["-b"] : []), "--watch", "--pretty", "false"], {
        cwd: build ? root : dir,
        env: { ...process.env, VIBELANG_WATCH_TRACE: "1" },
        stdio: ["ignore", "pipe", "pipe"]
      })
      let log = ""
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => {
          log += chunk
        })
      async function until(check) {
        for (let i = 0; i < 300; i++) {
          if (check()) return
          if (child.exitCode !== null) break
          await delay(60)
        }
        assert.fail("watch did not observe the change: " + log)
      }
      await until(
        () =>
          log.includes("Watching for file changes.") && existsSync(output) && read(output).includes("value = 1")
      )
      writeFileSync(join(dir, "added.vibe"), "LOCAL later = 5")
      await until(() => existsSync(join(dir, "out/added.vibe.js")))
      writeFileSync(file, "LOCAL value = 1 // FAULT")
      await until(() => log.includes("blocked by project verification"))
      assert.match(read(output), /value = 1/)
      writeFileSync(file, "LOCAL value = 3")
      await until(() => read(output).includes("value = 3"))
      assert.deepEqual(JSON.parse(read(output + ".map")).sourcesContent, ["LOCAL value = 3"])
      if (downstream) await until(() => existsSync(downstream) && read(downstream).includes("result = 3"))
      writeFileSync(plugin, read(plugin).replace('"export const"', '"export let"'))
      await until(
        () => log.includes("Restarting watch.") && read(join(dir, "out/input.vibe.d.ts")).includes("let value")
      )
    }
  )
}

test("solution and watch builds report a repeated plugin error in every file", { timeout: 40000 }, async (t) => {
  let child
  const root = fixture(t, async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, "exit")
    child.kill()
    await exit
  })
  const dir = member(root, "repeated", "LOCAL", "export const")
  const config = join(dir, "tsconfig.json")
  const names = ["a.vibe", "b.vibe", "c.vibe"]
  json(config, { ...JSON.parse(read(config)), files: names })
  for (const name of names) writeFileSync(join(dir, name), "LOCAL value = 1 // FAULT")
  const expected = names.map((name) => name + "(1,20): error TS95001: local: blocked by project verification")
  const errors = (output) => output.split(/\r?\n/).filter((line) => line.includes("error TS"))
  assert.deepEqual(errors(check(dir, ["-b", "--pretty", "false"]).output), expected)
  child = spawn(process.execPath, [bin, "--watch", "--pretty", "false"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"]
  })
  let log = ""
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      log += chunk
    })
  for (let i = 0; i < 300 && !log.includes("Watching for file changes.") && child.exitCode === null; i++)
    await delay(60)
  assert.deepEqual(errors(log), expected)
  assert.match(log, /Found 3 errors\./)
})

test("plain solution builds report the upstream status and diagnostics", (t) => {
  const root = fixture(t)
  json(join(root, "tsconfig.json"), { compilerOptions: { composite: true }, files: ["index.ts"] })
  writeFileSync(join(root, "index.ts"), 'const bad: number = "text"')
  const args = ["--build", "--force", "--pretty", "false"]
  const actual = check(root, args)
  const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url))
  const native = spawnSync(process.execPath, [tsc, ...args], { cwd: root, encoding: "utf8" })
  assert.notEqual(actual.status, 0)
  assert.deepEqual(actual, { status: native.status, output: native.stdout + native.stderr })
})

test(
  "solution watch reconciles a dependency saved before its first watcher is installed",
  { timeout: 40000 },
  async (t) => {
    let child
    const root = fixture(t, async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return
      const exit = once(child, "exit")
      child.kill()
      await exit
    })
    const lib = member(root, "lib", "LIB", "export const")
    const app = member(root, "app", "APP", "export const", ["../lib"])
    json(join(root, "tsconfig.json"), { files: [], references: [{ path: "./app" }] })
    const input = join(lib, "input.vibe"),
      output = join(lib, "out/input.vibe.js")
    writeFileSync(input, "LIB value = 1 // OK")
    writeFileSync(join(app, "input.vibe"), 'import {value} from "../lib/input.vibe.js"; APP result = value')
    // Save the dependency synchronously while TS is building its consumer.
    // Both versions lower to identical JS, and no source watcher exists yet.
    const plugin = join(app, "plugin.mjs")
    writeFileSync(
      plugin,
      'import {readFileSync,writeFileSync} from "node:fs";\n' +
        read(plugin).replace(
          "checkProject({sources}) {",
          `checkProject({sources}) {
      const path = new URL("../lib/input.vibe", import.meta.url);
      const previous = readFileSync(path, "utf8");
      if (previous.endsWith("// OK")) writeFileSync(path, previous.replace("// OK","// FAULT"));
    `
        )
    )
    child = spawn(process.execPath, [bin, "-b", "--watch", "--pretty", "false"], {
      cwd: root,
      env: { ...process.env, VIBELANG_WATCH_TRACE: "1" },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let log = ""
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk))
    for (let attempt = 0; attempt < 300 && !log.includes("blocked by project verification"); attempt++)
      await delay(60)
    assert.match(log, /reconciling input changed before watcher registration/, log)
    assert.match(log, /blocked by project verification/, log)
    assert.match(read(output), /value = 1/)
  }
)

test("a lost directory notification still discovers a new authored wildcard input", async t => {
  const {watchSourceSet} = await import("../../core/build.mjs")
  const {createProject} = await import("../../core/project.mjs")
  const {default: ts} = await import("typescript")
  const dir = fixture(t)
  const config = join(dir, "tsconfig.json")
  json(config, { include: ["*.vibe"] })
  writeFileSync(join(dir, "first.vibe"), "export {}")
  const settings = ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...createProject([]).host, onUnRecoverableConfigFileDiagnostic: assert.fail
  })
  let discovered = false
  const stop = watchSourceSet(config, settings, () => { discovered = true }, () => ({close() {}}))
  t.after(stop)
  writeFileSync(join(dir, "second.vibe"), "export {}")
  for (let attempt = 0; attempt < 50 && !discovered; attempt++) await delay(100)
  assert.equal(discovered, true)
})

test("removing the last plugin invalidates build info, even when the config disappears", (t) => {
  const dir = member(fixture(t), "plain", "21", "42")
  const config = join(dir, "tsconfig.json")
  json(config, { ...JSON.parse(read(config)), files: ["input.ts"] })
  writeFileSync(join(dir, "input.ts"), "export const n = 21")
  for (const remove of [false, true]) {
    const language = join(dir, "vibe.config.json")
    json(language, { plugins: ["./plugin.mjs"] })
    const first = check(dir, ["-b"])
    assert.equal(first.status, 0, first.output)
    assert.match(read(join(dir, "out/input.js")), /n = 42/)
    if (remove) rmSync(language)
    else json(language, { plugins: [] })
    const second = check(dir, ["-b"])
    assert.equal(second.status, 0, second.output)
    assert.match(read(join(dir, "out/input.js")), /n = 21/)
  }
})

// Each marker fails one step. The empty one makes two files claim one name.
const failures = {
  REJECT: "input.vibe(1,16): error TS95001: local: rejected by plugin",
  THROW: "input.vibe(1,1): error TS95001: local: plugin exploded",
  EDITS: "input.vibe(1,1): error TS95001: local: expected an array of edits",
  CHECK: "error TS95001: local: check exploded",
  RESULT: "error TS95001: local: checkProject must return an array",
  "": "input.vibe(1,1): error TS95001: vibe: Conflicting source names: "
}
function failing(root) {
  const dir = member(root, "failing", "LOCAL", "export const"),
    file = join(dir, "input.vibe")
  writeFileSync(
    join(dir, "plugin.mjs"),
    `export default {
    name:"local", forms:["LOCAL"],
    transform({source}) {
      if (source.includes("THROW")) throw new Error("plugin exploded");
      if (source.includes("EDITS")) return {edits:"nope"};
      const start = source.indexOf("REJECT");
      return {
        edits: [{start:0, end:5, text:"export const"}],
        diagnostics: start < 0 ? [] : [{start, length:6, message:"rejected by plugin"}]
      };
    },
    checkProject({sources}) {
      const text = [...sources.values()].join();
      if (/CHECK|THROW|EDITS/.test(text)) throw new Error("check exploded");
      return text.includes("RESULT") ? "nope" : [];
    }
  }`
  )
  return {
    dir,
    output: join(dir, "out/input.vibe.js"),
    good(value) {
      rmSync(file + ".ts", { force: true })
      writeFileSync(file, "LOCAL value = " + value)
    },
    bad(marker) {
      if (!marker) writeFileSync(file + ".ts", "")
      writeFileSync(file, `LOCAL value = "${marker}"`)
    }
  }
}
function assertReported(marker, log) {
  assert.ok(log.includes(failures[marker]), log)
  // Text a plugin never lowered must not add TypeScript errors of its own.
  assert.equal(new Set(log.match(/error TS.*|Cannot set.*/g)).size, 1, log)
}

for (const marker of Object.keys(failures)) {
  test("solution builds keep output when a plugin fails: " + (marker || "name conflict"), (t) => {
    const { dir, output, good, bad } = failing(fixture(t))
    function rejected() {
      bad(marker)
      for (const args of [["-b"], ["-b", "--force"]]) {
        const result = check(dir, args)
        assert.equal(result.status, 1, result.output)
        assertReported(marker, result.output)
      }
    }
    rejected()
    assert.equal(existsSync(output), false)
    good(1)
    assert.equal(check(dir, ["-b"]).status, 0)
    const before = read(output)
    rejected()
    assert.equal(read(output), before)
    good(2)
    assert.equal(check(dir, ["-b"]).status, 0)
    assert.match(read(output), /value = 2/)
  })
}

test("watch sessions survive a plugin failure", { concurrency: 4 }, (t) => {
  async function session(t, mode, marker) {
    let child,
      log = ""
    const { dir, output, good, bad } = failing(
      fixture(t, async () => {
        if (child?.exitCode === null && child.kill()) await once(child, "exit")
      })
    )
    async function until(done) {
      for (let i = 0; i < 400 && !done(); i++) await delay(50)
      assert.ok(done(), log)
    }
    const reported = () => log.includes(failures[marker]) && log.includes("Watching for file changes.")
    bad(marker)
    child = spawn(process.execPath, [bin, ...mode, "--pretty", "false"], { cwd: dir })
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk))
    await until(reported)
    assert.equal(existsSync(output), false)
    good(1)
    await until(() => log.includes("Found 0 errors") && read(output).includes("value = 1"))
    const before = read(output)
    log = ""
    bad(marker)
    await until(reported)
    assertReported(marker, log)
    assert.equal(read(output), before)
    good(2)
    await until(() => read(output).includes("value = 2"))
  }
  return Promise.all(
    [["-w"], ["-b", "-w"]].flatMap((mode) =>
      Object.keys(failures).map((marker) =>
        t.test(mode.join(" ") + " " + (marker || "name conflict"), (t) => session(t, mode, marker))
      )
    )
  )
})

test("transitive imports of non-root authored files activate the virtual host", (t) => {
  const dir = fixture(t)
  json(join(dir, "tsconfig.json"), { compilerOptions: { outDir: "out", skipLibCheck: true }, files: ["index.ts"] })
  writeFileSync(join(dir, "index.ts"), 'export * from "./helper.js"')
  writeFileSync(join(dir, "helper.ts"), 'export * from "./lib.vibe.js"')
  writeFileSync(join(dir, "lib.vibe"), "export const n = 42")
  for (const args of [["--noEmit"], ["-b"]]) {
    const result = check(dir, args)
    assert.equal(result.status, 0, result.output)
  }
  assert.match(read(join(dir, "out/lib.vibe.js")), /n = 42/)
})

test("explicit input files require the TypeScript config opt-out", (t) => {
  const dir = member(fixture(t), "plain", "LOCAL", "export const")
  writeFileSync(join(dir, "input.vibe"), "LOCAL n = 1")
  for (const args of [["input.vibe"], ["--watch", "input.vibe"]]) {
    const result = check(dir, args)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /TS5112/)
    assert.equal(existsSync(join(dir, "input.vibe.js")), false)
  }
  const result = check(dir, ["--ignoreConfig", "input.vibe"])
  assert.equal(result.status, 0, result.output)
  assert.equal(existsSync(join(dir, "input.vibe.js")), true)
})

for (const build of [false, true]) {
  test((build ? "solution" : "project") + " watch discovers the first plugin and survives invalid JSON", async (t) => {
    let child
    const dir = member(fixture(t, async () => {
      if (child && child.exitCode === null && !child.signalCode) {
        const exit = once(child, "exit")
        child.kill()
        await exit
      }
    }), "plain", "LOCAL", "export const")
    const config = join(dir, "tsconfig.json")
    const language = join(dir, "vibe.config.json")
    json(config, { ...JSON.parse(read(config)), files: ["input.ts"] })
    rmSync(language)
    writeFileSync(join(dir, "input.ts"), "export const n = 1 // FAULT")
    child = spawn(process.execPath, [bin, ...(build ? ["-b"] : []), "--watch", "--pretty", "false"], { cwd: dir })
    let log = ""
    for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { log += data })
    async function until(message) {
      for (let i = 0; i < 300 && child.exitCode === null; i++) {
        if (log.includes(message)) { log = ""; return }
        await delay(60)
      }
      assert.fail("Missing " + message + " in " + log)
    }
    await until("Watching for file changes.")
    json(language, { plugins: ["./plugin.mjs"] })
    await until("blocked by project verification")
    writeFileSync(language, '{"plugins":')
    await until("Expression expected")
    json(language, { plugins: ["./plugin.mjs"] })
    await until("blocked by project verification")
    json(language, { plugins: [] })
    await until("Found 0 errors")
  })
}

test("dry solution builds detect stale managed build info after plugins are removed", (t) => {
  const dir = member(fixture(t), "stale-dry", "21", "42")
  const config = join(dir, "tsconfig.json")
  json(config, { ...JSON.parse(read(config)), files: ["input.ts"] })
  writeFileSync(join(dir, "input.ts"), "export const n = 21")
  const first = check(dir, ["-b"])
  assert.equal(first.status, 0, first.output)
  assert.match(read(join(dir, "out/input.js")), /n = 42/)
  rmSync(join(dir, "vibe.config.json"))
  const dry = check(dir, ["-b", "--dry", "--verbose", "--pretty", "false"])
  assert.equal(dry.status, 0, dry.output)
  assert.match(dry.output, /A non-dry build would build project/)
  // Dry run must not rewrite emitted output on disk.
  assert.match(read(join(dir, "out/input.js")), /n = 42/)
})

test("solution builds remap multi-file related diagnostics to their owning authored files", (t) => {
  const root = fixture(t)
  const lib = member(root, "lib", "SHIFT", "/* pad1\npad2\npad3 */\nexport const pad = 1;\n")
  const other = member(root, "other", "OTHER", "export const")
  const libConfig = JSON.parse(read(join(lib, "tsconfig.json")))
  libConfig.files = ["types.vibe", "input.vibe"]
  json(join(lib, "tsconfig.json"), libConfig)
  json(join(root, "tsconfig.json"), { files: [], references: [{ path: "./other" }, { path: "./lib" }] })
  writeFileSync(join(other, "input.vibe"), "OTHER ok = 1\n")
  writeFileSync(join(lib, "types.vibe"), "SHIFT\nexport interface Person { required: string }\n")
  writeFileSync(join(lib, "input.vibe"), 'SHIFT\nimport type { Person } from "./types.vibe.js";\nexport const p: Person = {};\n')
  const result = check(root, ["-b", "--pretty", "true"])
  assert.notEqual(result.status, 0)
  const plain = result.output.replace(/\x1b\[[0-9;]*m/g, "")
  // Both primary diagnostic and relatedInformation must map to authored lines (3 and 2), not shifted lines.
  assert.match(plain, /lib\/input\.vibe:3:14 - error TS2741/)
  assert.match(plain, /lib\/types\.vibe:2:27/)
})

test("watchSourceSet reacts to Windows backslash paths in dotted ancestor directories", async (t) => {
  const { watchSourceSet } = await import("../../core/build.mjs")
  const { createProject } = await import("../../core/project.mjs")
  const { default: ts } = await import("typescript")
  const dir = fixture(t)
  const config = join(dir, "tsconfig.json")
  json(config, { include: ["*.vibe"] })
  writeFileSync(join(dir, "first.vibe"), "export {}")
  const settings = ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...createProject([]).host, onUnRecoverableConfigFileDiagnostic: assert.fail
  })
  let callback
  let discovered = false
  const stop = watchSourceSet(
    config,
    settings,
    () => { discovered = true },
    (_dir, cb) => {
      callback = cb
      return { close() {} }
    }
  )
  t.after(stop)
  writeFileSync(join(dir, "second.vibe"), "export {}")
  // Simulate a Windows directory notification whose ancestor directory contains a dot.
  callback("C:\\repo\\v1.0\\subdir")
  await delay(150)
  assert.equal(discovered, true)
})

test("a reference that lists authored files by name is consumed through its declarations", async (t) => {
  const root = fixture(t)
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  const compilerOptions = { module: "NodeNext", strict: true, rootDir: ".", outDir: "dist" }
  write("package.json", '{"type":"module"}')
  write("lib/tsconfig.json", JSON.stringify({ compilerOptions: { ...compilerOptions, composite: true }, files: ["index.vibe"] }))
  write("lib/vibe.config.json", '{"plugins":["./token.mjs"]}')
  write("lib/token.mjs", 'export default {name:"token",forms:["TOKEN"],transform({source}){const start=source.indexOf("TOKEN");return {edits:start<0?[]:[{start,end:start+5,text:"42"}]}}}')
  write("lib/index.vibe", "export const value = TOKEN")
  write("app/tsconfig.json", JSON.stringify({ compilerOptions, files: ["main.ts"], references: [{ path: "../lib" }] }))
  const source = 'import {value} from "../lib/index.vibe.js"; export const answer: number = value; console.log(answer)'
  write("app/main.ts", source)
  const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" })
  const built = run(bin, "-b", "lib")
  assert.equal(built.status, 0, built.stdout + built.stderr)
  // The consumer has no plugins, so reading lib's source instead would report TOKEN.
  const consumer = run(bin, "-p", "app", "--pretty", "false")
  assert.equal(consumer.status, 0, consumer.stdout + consumer.stderr)
  const executed = run(bin, "run", "app/main.ts")
  assert.equal(executed.stdout.trim(), "42", executed.stderr)
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const file = join(root, "app/main.ts")
  workspace.update(TextDocument.create(pathToFileURL(file).href, "typescript", 1, source))
  assert.deepEqual((await workspace.project(file)).diagnostics(file), [])
})

test("solution builds report plugin failures alongside TypeScript errors", (t) => {
  const dir = member(fixture(t), "both", "LOCAL", "export const")
  writeFileSync(join(dir, "input.vibe"), 'LOCAL value: number = "bad" // FAULT')
  const result = check(dir, ["-b", "--pretty", "false"])
  assert.notEqual(result.status, 0)
  assert.match(result.output, /error TS2322/)
  assert.match(result.output, /error TS95001: local: blocked by project verification/)
  assert.equal(existsSync(join(dir, "out/input.vibe.js")), false)
})

for (const args of [["-w"], ["-b", "-w"]]) {
  test(args.join(" ") + " notices a conflicting source appearing and disappearing without an edit", async (t) => {
    let child, log = ""
    const { dir, output, good } = failing(fixture(t, async () => {
      if (child?.exitCode === null && child.kill()) await once(child, "exit")
    }))
    const twin = join(dir, "input.vibe.ts")
    const until = async (text) => {
      for (let i = 0; i < 400 && !log.includes(text); i++) await delay(50)
      assert.ok(log.includes(text), log)
    }
    good(1)
    child = spawn(process.execPath, [bin, ...args, "--pretty", "false"], { cwd: dir })
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => (log += chunk))
    await until("Found 0 errors")
    const before = read(output)
    log = ""
    writeFileSync(twin, "")
    await until("Conflicting source names")
    assert.equal(read(output), before)
    log = ""
    rmSync(twin)
    await until("Found 0 errors")
  })
}

test("project watch retries a failed transform when another source changes", async (t) => {
  let child, log = ""
  const { dir, output, good } = failing(fixture(t, async () => {
    if (child?.exitCode === null && child.kill()) await once(child, "exit")
  }))
  const flag = join(dir, "flag.txt"), other = join(dir, "other.ts")
  const config = join(dir, "tsconfig.json")
  json(config, { ...JSON.parse(read(config)), files: ["input.vibe", "other.ts"] })
  writeFileSync(join(dir, "plugin.mjs"), `import { readFileSync } from "node:fs"
    export default {
      name: "local", forms: ["LOCAL"],
      transform({ source }) {
        if (!source.startsWith("LOCAL")) return { edits: [] }
        if (readFileSync("flag.txt", "utf8") === "bad") throw new Error("waiting for flag")
        return { edits: [{ start: 0, end: 5, text: "export const" }] }
      }
    }`)
  const until = async (text) => {
    for (let i = 0; i < 240 && !log.includes(text); i++) await delay(50)
    assert.ok(log.includes(text), log)
  }
  good(7)
  writeFileSync(flag, "bad")
  writeFileSync(other, "export const other = 1")
  child = spawn(process.execPath, [bin, "-w", "--pretty", "false"], { cwd: dir })
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => (log += chunk))
  await until("Watching for file changes.")
  assert.match(log, /waiting for flag/)
  log = ""
  writeFileSync(flag, "ready")
  writeFileSync(other, "export const other = 2")
  await until("Found 0 errors")
  assert.match(read(output), /value = 7/)
})

// #728 and #731 interact when only some members of one output set fail.
test("a failed multi-file build preserves JS, declarations and both maps as a set", t => {
  const dir = member(fixture(t), "snapshot", "LOCAL", "export const")
  const config = join(dir, "tsconfig.json")
  const plugin = join(dir, "plugin.mjs")
  writeFileSync(plugin, read(plugin).replace("transform({source}) {",
    'transform({source}) { if (source.includes("THROW")) throw Error("cannot project")'))
  const files = Array.from({ length: 6 }, (_, i) => "unit" + i + ".vibe")
  json(config, { ...JSON.parse(read(config)), files })
  function build(value, rejected, marker = "FAULT") {
    for (const [i, file] of files.entries()) {
      writeFileSync(join(dir, file), "LOCAL value = " + value + (rejected.includes(i) ? " // " + marker : ""))
    }
    const result = check(dir, ["-b", "--force", "--pretty", "false"])
    assert.equal(result.status, rejected.length ? 1 : 0, result.output)
    assert.deepEqual([...result.output.matchAll(/(unit\d+\.vibe)\(1,\d+\): error TS95001/g)].map(m => m[1]),
      rejected.map(i => files[i]), result.output)
  }
  const outputs = files.flatMap(name => [".js", ".js.map", ".d.ts", ".d.ts.map"].map(ext => join(dir, "out", name + ext)))
  const snapshot = () => outputs.map(read)
  const revision = () => Number(read(outputs[0]).match(/value = (\d+)/)[1])
  build(1, [])
  const before = snapshot()
  const revisions = [revision()]
  build(2, [0, 2, 5])
  assert.deepEqual(snapshot(), before)
  revisions.push(revision())
  build(2, [1, 3, 4], "THROW")
  assert.deepEqual(snapshot(), before)
  revisions.push(revision())
  build(3, [])
  checkProjectTrace("snapshots", [...revisions, revision()])
  for (const path of outputs.filter(path => !path.endsWith(".map"))) assert.match(read(path), /value = 3/)
})
