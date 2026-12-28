import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { predictions, project } from "../native/compiler.mjs"

const repo = fileURLToPath(new URL("../../", import.meta.url))
const read = file => JSON.parse(readFileSync(file, "utf8"))
const packages = process.env.VIBELANG_WIKI_MODULES ?? join(repo, ".smithers/node_modules")
const declared = read(join(repo, ".smithers/package.json")).devDependencies

test("the repository tools use the published synchronous compiler peer", () => {
  assert.equal(declared.vibelang, "0.0.16")
  for (const name of ["@smthrs/targets", "vibelang"]) {
    const pkg = read(join(packages, name, "package.json"))
    assert.deepEqual([pkg.name, pkg.version], [name, declared[name]])
  }
})

test("Smithers expands wiki inputs from the declaring package, including new nested notes", t => {
  const { root, write } = project(t)
  for (const file of ["PACKAGE.ts", ".smithers/PACKAGE.ts", "packages/PACKAGE.ts",
    ".smithers/scripts/wiki.ts", "scripts/wiki/wiki.test.mjs"]) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(join(repo, file), path)
  }
  for (const name of ["@smthrs", "vibelang"]) symlinkSync(join(packages, name), join(root, "node_modules", name), "junction")
  copyFileSync(new URL("inspect.mjs", import.meta.url), join(root, "inspect.mjs"))
  write("main.vibe", "export const answer: number = 42")
  write("tsconfig.json", {
    compilerOptions: { module: "ESNext", target: "ES2022", moduleResolution: "Bundler", skipLibCheck: true, types: [] },
    files: ["main.vibe"]
  })
  function bun(file, args = [], status = 0) {
    const result = spawnSync("bun", ["--no-install", file, ...args], {
      cwd: root, encoding: "utf8", timeout: 60000
    })
    assert.ifError(result.error)
    assert.equal(result.status, status, result.stderr + result.stdout)
    return result.stdout + result.stderr
  }
  const expand = () => JSON.parse(bun("inspect.mjs"))
  const check = (status = 0) => bun(".smithers/scripts/wiki.ts", ["--check"], status)
  const samples = predictions("Wiki")
  assert.equal(samples.length, 64)
  const expected = []
  for (const [i, [dirs, path]] of samples.entries()) {
    const relative = [...dirs, "Note-" + i + ".md"].join("/")
    write("docs/wiki/" + relative, i === 0 ? "See [[Note-63]]." : "Note " + i)
    write(".smithers/docs/wiki/" + relative, "Wrong anchor")
    write("docs/wiki/" + relative + ".bak", "Wrong extension")
    expected.push(path)
  }
  expected.sort()
  assert.deepEqual(expand(), expected)
  assert.match(check(), /64 notes, 1 backlinked targets/)
  const last = samples[63][1]
  rmSync(join(root, last))
  assert.deepEqual(expand(), expected.filter(path => path !== last))
  assert.match(check(1), /broken wikilink \[\[Note-63\]\]/)
  write(last, "Restored")
  assert.deepEqual(expand(), expected)
  assert.match(check(), /64 notes, 1 backlinked targets/)
})
