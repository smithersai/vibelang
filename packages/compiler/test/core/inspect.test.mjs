import assert from "node:assert/strict"
import test from "node:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url))
function fixture(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), "vibe-inspect-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, contents) => writeFileSync(join(cwd, file), contents)
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        lib: ["es2022"],
        module: "NodeNext",
        target: "ES2022",
        outDir: "dist",
        incremental: true
      },
      files
    })
  )
  const run = (args, bin = cli) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [bin, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 20000
    })
    return { status, stdout, stderr }
  }
  return { write, run, cwd }
}
test("an empty language configuration delegates stock TypeScript inspection and build flags", (t) => {
  const { run, write, cwd } = fixture(t, ["index.ts"])
  write("vibe.config.json", '{"extends":"./empty.json","plugins":[]}')
  write("empty.json", '{"plugins":[]}')
  write("index.ts", 'export const bad: number = "text"')
  for (const args of [
    ["--showConfig"],
    ["--listFilesOnly"],
    ["--build", "--dry", "--verbose"],
    ["--build", "--listFilesOnly"]
  ]) {
    const result = run(args),
      upstream = run(args, tsc)
    // Verbose dry-run timestamps come from separate processes.
    if (args.includes("--dry")) {
      const withoutTime = (text) => text.replace(/\d+:\d+:\d+ [AP]M/g, "<time>")
      assert.equal(withoutTime(result.stdout), withoutTime(upstream.stdout))
      assert.equal(result.status, upstream.status)
    } else assert.deepEqual(result, upstream)
  }
  assert.equal(existsSync(join(cwd, "dist")), false)
})
test("configured inspection reports authored paths, skips emit and respects command modes", (t) => {
  const { run, write, cwd } = fixture(t, ["index.vibe"])
  write("vibe.config.json", '{"plugins":["./syntax.mjs"]}')
  write(
    "syntax.mjs",
    `export default {
    name:"test", forms:["VALUE"],
    transform({source}) {
      const start=source.indexOf("VALUE")
      return {edits: start < 0 ? [] : [{start,end:start+5,text:"const"}]}
    },
    checkProject(){throw Error("project checking ran during inspection")}
  }`
  )
  write("index.vibe", 'import "./other.vibe.js"; export VALUE bad: number = "not a number"')
  write("other.vibe", "export const extra = 1")
  const shown = run(["--showConfig", "--watch"])
  assert.equal(shown.status, 0, shown.stderr)
  assert.deepEqual(JSON.parse(shown.stdout).files, ["./index.vibe"])
  const list = run(["--listFilesOnly"])
  assert.equal(list.status, 0, list.stderr + list.stdout)
  assert.match(list.stdout, /[/\\]index\.vibe\r?$/m)
  assert.match(list.stdout, /[/\\]other\.vibe\r?$/m)
  assert.doesNotMatch(list.stdout, /\.vibe\.ts/)
  for (const args of [
    ["--watch", "--listFilesOnly"],
    ["--build", "--showConfig"]
  ]) {
    assert.deepEqual(run(args), run(args, tsc))
  }
  assert.equal(existsSync(join(cwd, "dist")), false)
})
