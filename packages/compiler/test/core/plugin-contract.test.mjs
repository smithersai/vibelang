import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { definePlugin, hasConfiguredPlugins, loadPlugins, transformSource } from "vibelang"

function project(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-plugins-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name, body) => writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body))
  return { dir, write, config: join(dir, "vibe.config.json") }
}

test("plugin discovery distinguishes missing selection, invalid configuration and bad providers", async t => {
  const { config, write } = project(t)
  assert.equal(hasConfiguredPlugins(undefined), false)
  write("vibe.config.json", {})
  assert.equal(hasConfiguredPlugins(config), false)
  for (const [value, reason] of [
    ["{", /expected/i],
    [{ extends: 12 }, /extends must name/],
    [{ extends: [""] }, /extends must name/],
    [{ extends: "data:application/json,%7B%7D" }, /presets must resolve/],
    [{ plugins: "one" }, /plugins must be an array/],
    [{ plugins: [null] }, /each plugin needs a package name/],
    [{ plugins: [{ package: "" }] }, /each plugin needs a package name/],
    [{ plugins: ["data:text/javascript,export%20default%20null"] }, /must be installed packages or local files/]
  ]) {
    write("vibe.config.json", value)
    await assert.rejects(loadPlugins(config), reason)
  }
  write("one.mjs", 'export default {name:"one", forms:["box"], transform(){ return {edits:[]} }}')
  write("two.mjs", 'export default {name:"two", forms:["box"], transform(){ return {edits:[]} }}')
  write("vibe.config.json", { plugins: ["./one.mjs", "./one.mjs"] })
  await assert.rejects(loadPlugins(config), /duplicate plugin one/)
  write("vibe.config.json", { plugins: ["./one.mjs", "./two.mjs"] })
  await assert.rejects(loadPlugins(config), /syntax form box is claimed by both one and two/)
})

test("all 512 three-plugin dependency graphs give the first legal order or a cycle", async t => {
  const { config, write } = project(t)
  const names = ["a", "b", "c"]
  const orders = ["abc", "acb", "bac", "bca", "cab", "cba"]
  for (const name of names) {
    for (let mask = 0; mask < 8; mask++) {
      const after = names.filter((_, i) => mask & (1 << i))
      write(name + mask + ".mjs", `export default {
        name: "${name}", forms: [], after: ${JSON.stringify(after)},
        transform: () => ({edits: []})
      }`)
    }
  }
  let acyclic = 0
  for (let graph = 0; graph < 512; graph++) {
    const rows = names.map((_, i) => (graph >> (3 * i)) & 7)
    write("vibe.config.json", { plugins: names.map((name, i) => "./" + name + rows[i] + ".mjs") })
    const expected = orders.find(order => names.every((name, i) =>
      names.every((dep, j) => !(rows[i] & (1 << j)) || order.indexOf(dep) < order.indexOf(name))))
    if (expected) {
      const plugins = await loadPlugins(config)
      assert.equal(plugins.map(({plugin}) => plugin.name).join(""), expected, "graph " + graph)
      acyclic++
    } else {
      await assert.rejects(loadPlugins(config), /cyclic plugin ordering/, "graph " + graph)
    }
  }
  assert.equal(acyclic, 25)
})

test("malformed provider results fail before invalid offsets can enter a source map", () => {
  const run = result => transformSource("input.ts", "😀", [{plugin: {name:"check", transform: () => result}}])
  for (const forms of [undefined, false, [0], ["  "]]) {
    assert.throws(() => definePlugin({name:"check", forms, transform: () => ({edits: []})}), /array of syntax forms/)
  }
  for (const result of [null, {}, {edits: 42}]) {
    assert.throws(() => run(result), /check: expected an array of edits/)
  }
  for (const [start, length, message] of [[0.5, 0, ""], [1, 0.5, ""], [-1, 0, ""], [0, -1, ""], [1, 2, ""], [0, 0, 1]]) {
    assert.throws(() => run({edits: [], diagnostics: [{start, length, message}]}), /check: invalid diagnostic in input.ts/)
  }
})

test("preset options and stage snapshots survive later edits and drive the emitted program", async t => {
  const { config, write, dir } = project(t)
  write("base.json", { plugins: [{ package: "./expand.mjs", options: { value: "21 * TWO" } }] })
  write("vibe.config.json", { extends: "./base.json", plugins: ["./finish.mjs"] })
  write("expand.mjs", `export default {
    name: "expand", forms: ["ANSWER"], checkProject: () => [],
    transform({source, options}) {
      const start = source.indexOf("ANSWER")
      return {edits: [{start, end: start + 6, text: options.value}]}
    }
  }`)
  write("finish.mjs", `export default {
    name: "finish", forms: ["TWO"], after: ["expand", "optional"], checkProject: () => [],
    transform({source, options}) {
      const start = source.indexOf("TWO")
      const diagnostics = options?.report ? [{start, length: 3, message: "two", code: 7}] : []
      return {edits: [{start, end: start + 3, text: "2"}], diagnostics}
    }
  }`)
  const input = "console.log(ANSWER)"
  const seen = []
  assert.equal(hasConfiguredPlugins(config, path => seen.push(path)), true)
  assert.deepEqual(seen, [config, join(dir, "base.json")])
  const plugins = await loadPlugins(config)
  const order = []
  const result = transformSource("app.ts", input, [plugins[0], {...plugins[1], options:{report:true}}],
    {projectCheck:true}, name => order.push(name))
  assert.deepEqual(order, ["expand", "finish"])
  assert.equal(result.source, "console.log(21 * 2)")
  assert.deepEqual(result.diagnostics, [{plugin:"finish", start:12, length:6, message:"two", code:7}])
  const before = result.inputs.get("expand"), middle = result.inputs.get("finish")
  assert.equal(before.source, input)
  assert.equal(before.originalPosition(14), 14)
  assert.equal(middle.source, "console.log(21 * TWO)")
  assert.equal(middle.originalPosition(18), 12)
  assert.equal(middle.originalPosition(20, true), 18)

  write("app.ts", input)
  write("tsconfig.json", { compilerOptions: { target: "ES2022", outDir: "out", noEmitOnError: true }, files: ["app.ts"] })
  const cli = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
  const compile = spawnSync(process.execPath, [cli], { cwd: dir, encoding:"utf8" })
  assert.equal(compile.status, 0, compile.stdout + compile.stderr)
  const run = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding:"utf8" })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout.trim(), "42")
})
