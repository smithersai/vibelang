// `create-vibelang --lang <name>` (design 14, feature 1, scaffold): a new language from templates/lang, checked end to
// end with the real language kit. Needs `sh scripts/lang-kit/install.sh --runtime` (the kit's links and a
// vibelang-runtime with Test.recordService in packages/lang-cli/node_modules); without them the tests fail.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { scratchProject } from "../../lang-cli/test/support/testing.mjs"

const binPath = fileURLToPath(new URL("../bin/create-vibelang.mjs", import.meta.url))
const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const template = fileURLToPath(new URL("../../../templates/lang", import.meta.url))
const kitModules = fileURLToPath(new URL("../../lang-cli/node_modules", import.meta.url))
const TEST_SCRIPT = "vibe-lang build --check && vibe-lang check && vibe-lang test && vibe-lang skill --check && vibe-lang health --write"
const STEP = { timeout: 600_000 }
const recordedStdout = readFileSync(join(template, "test/replay/hello.stdout.txt"), "utf8")

function create(cwd, args, options = {}) {
  return spawnSync(process.execPath, [options.bin ?? binPath, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, npm_config_user_agent: "bun/1.4.5 npm/? node/v24.11.1" }
  })
}

function sh(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } })
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "", error: r.error }
}

function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" ? []
    : e.isDirectory() ? files(join(dir, e.name), base) : [relative(base, join(dir, e.name))]).sort()
}

// The kit must be installed with the runtime that has Test.recordService; a missing install fails loudly.
function kitReady() {
  assert.ok(existsSync(join(kitModules, ".bin/vibe-lang")), "packages/lang-cli/node_modules/.bin/vibe-lang is missing: run sh scripts/lang-kit/install.sh --runtime")
  const test = join(kitModules, "vibelang-runtime/dist/experimental/Test.js")
  assert.ok(existsSync(test) && readFileSync(test, "utf8").includes("recordService"), "the shared vibelang-runtime lacks Test.recordService: run sh scripts/lang-kit/install.sh --runtime")
}

// A scratch directory whose node_modules links every kit entry (vibelang-lang-cli/testing), the language scaffolded
// into it, and the language's own node_modules pointing there, so `bun run` finds node_modules/.bin/vibe-lang.
function scaffold(t, name, args, options = {}) {
  const scratch = scratchProject()
  t.after(() => scratch.cleanup())
  const res = create(scratch.root, [name, ...args, "--no-install", "--no-git"], options)
  assert.equal(res.status, 0, res.stderr)
  const root = join(scratch.root, name)
  symlinkSync(join(scratch.root, "node_modules"), join(root, "node_modules"))
  return { root, res, scratch: scratch.root }
}

// `bun run build`, the template's `test` script verbatim, `vibe-lang run` and `vibe-lang registry --check`.
function exercise(root, ext) {
  const scaffolded = new Set(files(root))
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.deepEqual(pkg.scripts, { build: "vibe-lang build", check: "vibe-lang check", test: TEST_SCRIPT })
  const build = sh("bun", ["run", "build"], root)
  assert.equal(build.status, 0, build.out)
  const tested = sh("bun", ["run", "test"], root)
  assert.equal(tested.status, 0, tested.out)
  assert.match(tested.out, /^ok {3}examples\/hello\.[\w-]+$/m, "the golden of examples/hello was compared")
  assert.match(tested.out, /^ok {3}replay:hello$/m, "the recorded example was replayed")
  assert.match(tested.out, /test: 1 golden passed, 0 failed; 1 extension step passed, 0 failed\./)
  assert.match(tested.out, /health \S+: passing;/)
  const run = sh(join(root, "node_modules/.bin/vibe-lang"), ["run", `examples/hello${ext}`], root)
  assert.equal(run.status, 0, run.out)
  assert.equal(run.stdout, recordedStdout, "the live run prints what the recording captured")
  const registry = sh(join(root, "node_modules/.bin/vibe-lang"), ["registry", "--check"], root)
  assert.equal(registry.status, 0, registry.out)
  const health = JSON.parse(readFileSync(join(root, "generated/health.json"), "utf8"))
  assert.equal(health.ok, true)
  // What the commands wrote is either generated/ (committed) or ignored by the template's .gitignore.
  const init = sh("git", ["init", "-q"], root)
  assert.equal(init.status, 0, init.out)
  const status = sh("git", ["status", "--porcelain", "--untracked-files=all"], root)
  assert.equal(status.status, 0, status.out)
  const untracked = status.stdout.split("\n").filter(Boolean).map((line) => line.slice(3))
  assert.deepEqual(untracked.filter((path) => !scaffolded.has(path) && !path.startsWith("generated/")), [])
  assert.ok(untracked.includes("generated/language.json") && untracked.includes("package.json"))
  return { build, tested, run, registry }
}

test("--lang demo scaffolds a language that builds, passes its own test script, runs and has a valid registry field", STEP, (t) => {
  kitReady()
  const { root, res } = scaffold(t, "demo", ["--lang", "demo"])
  assert.match(res.stdout, /Created demo with VibeLang .* \(language demo, \.demo files\)\./)
  assert.match(res.stdout, /bun run build/)
  assert.match(res.stdout, /vibe-lang run examples\/hello\.demo/)
  const listed = files(root)
  for (const file of [".gitignore", ".gitattributes", ".github/workflows/ci.yml", "AGENTS.md", "README.md", "bin/demo.mjs", "corpus/ok.demo",
    "examples/hello.demo", "language.lang", "package.json", "src/index.vibe", "test/cases/hello.golden.json", "test/replay/hello.replay.json",
    "test/replay/hello.stdout.txt", "tsconfig.json"]) assert.ok(listed.includes(file), `missing ${file}`)
  assert.ok(!listed.some((f) => f.startsWith("generated/")), "generated/ is written by bun run build, not by the scaffold")
  for (const file of listed) {
    assert.doesNotMatch(file, /__LANG__|__EXT__/, file)
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /__LANG__|__EXT__/, file)
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.equal(pkg.name, "demo")
  assert.equal(pkg.version, "0.0.0")
  assert.deepEqual(pkg.bin, { demo: "bin/demo.mjs" })
  assert.equal(pkg.devDependencies.vibelang, own.version)
  assert.equal(pkg.dependencies["vibelang-runtime"], JSON.parse(readFileSync(join(template, "package.json"), "utf8")).dependencies["vibelang-runtime"])
  assert.equal(pkg.devDependencies["vibelang-vite"], undefined)
  assert.deepEqual(pkg.vibelang, { kit: 1, name: "demo", extension: ".demo", definition: "language.lang", language: "generated/language.json", hash: "", compiler: "0.0.15", health: "generated/health.json" })
  const ignore = readFileSync(join(root, ".gitignore"), "utf8").split("\n")
  for (const line of ["*.demo.vibe", "*.demo.vibe.map", "*.demo.d.ts", "*.d.vibe.ts", ".vibelang-sidecar-*.owner", ".vibelang/"]) assert.ok(ignore.includes(line), `.gitignore lacks ${line}`)
  assert.match(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"), /run: bun run test/)
  assert.match(readFileSync(join(root, "README.md"), "utf8").split("## First steps")[1], /^```sh\nbun run build/m, "the README's first step is bun run build")

  exercise(root, ".demo")
  const field = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).vibelang
  assert.match(field.hash, /^[0-9a-f]{64}$/)
  assert.equal(field.skill, "generated/skills/demo/SKILL.md")
  // The language's own bin is the kit's CLI under the language's name.
  const languageBin = sh(process.execPath, ["bin/demo.mjs", "check", "examples/hello.demo"], root)
  assert.equal(languageBin.status, 0, languageBin.out)
  // The action's rule is enforced: `times` above 3 is GR2001 at the offending token.
  writeFileSync(join(root, "loud.demo"), 'greet Loud {\n  who "Everyone"\n  times 9\n}\n')
  const loud = sh(join(root, "node_modules/.bin/vibe-lang"), ["check", "loud.demo", "--json"], root)
  assert.equal(loud.status, 1, loud.out)
  const diagnostics = JSON.parse(loud.stdout).diagnostics
  assert.deepEqual(diagnostics.map((d) => [d.code, d.file, d.line]), [["GR2001", "loud.demo", 3]])
})

test("--lang=my-lang --ext .ml: the committed golden and recording do not depend on the name", STEP, (t) => {
  kitReady()
  const { root } = scaffold(t, "my-lang", ["--lang=my-lang", "--ext", ".ml"])
  const listed = files(root)
  for (const file of ["bin/my-lang.mjs", "examples/hello.ml", "corpus/ok.ml"]) assert.ok(listed.includes(file), `missing ${file}`)
  for (const file of ["test/cases/hello.golden.json", "test/replay/hello.replay.json", "test/replay/hello.stdout.txt"]) {
    assert.equal(readFileSync(join(root, file), "utf8"), readFileSync(join(template, file), "utf8"), `${file} is the template's, byte for byte`)
  }
  assert.match(readFileSync(join(root, "language.lang"), "utf8"), /^language my-lang \{$[^]*^file "\*\.ml" \{\n {2}virtual main\.ts = my-lang\(self\)\n\}$/m)
  assert.ok(readFileSync(join(root, ".gitignore"), "utf8").split("\n").includes("*.ml.vibe.map"))
  exercise(root, ".ml")
  for (const file of ["test/cases/hello.golden.json", "test/replay/hello.replay.json", "test/replay/hello.stdout.txt"]) {
    assert.equal(readFileSync(join(root, file), "utf8"), readFileSync(join(template, file), "utf8"), `${file} is unchanged by the test script`)
  }
  const recording = JSON.parse(readFileSync(join(root, "test/replay/hello.replay.json"), "utf8"))
  assert.equal(recording.format, "service/1")
  assert.deepEqual(recording.steps.map((s) => [s.service, s.method]), [["Greeter", "greet"], ["Greeter", "greet"]])
})

test("--lang works from the published package layout (template-lang/ with dotless dotfiles)", STEP, (t) => {
  kitReady()
  const scratch = scratchProject()
  t.after(() => scratch.cleanup())
  const packaged = join(scratch.root, "pkg")
  mkdirSync(packaged, { recursive: true })
  cpSync(new URL("../package.json", import.meta.url), join(packaged, "package.json"))
  cpSync(new URL("../bin", import.meta.url), join(packaged, "bin"), { recursive: true })
  cpSync(template, join(packaged, "template-lang"), { recursive: true })
  for (const dot of [".gitignore", ".gitattributes"]) renameSync(join(packaged, "template-lang", dot), join(packaged, "template-lang", dot.slice(1)))
  // A marker proves the packaged template, not the checkout's templates/lang, was copied.
  writeFileSync(join(packaged, "template-lang/AGENTS.md"), `${readFileSync(join(packaged, "template-lang/AGENTS.md"), "utf8")}\n<!-- packaged __LANG__ -->\n`)
  assert.ok(JSON.parse(readFileSync(join(packaged, "package.json"), "utf8")).files.includes("template-lang"), "package.json files lists template-lang")

  const res = create(scratch.root, ["pkg-lang", "--lang", "pkg-lang", "--no-install"], { bin: join(packaged, "bin/create-vibelang.mjs") })
  assert.equal(res.status, 0, res.stderr)
  const root = join(scratch.root, "pkg-lang")
  assert.ok(existsSync(join(root, ".gitignore")))
  assert.ok(existsSync(join(root, ".gitattributes")))
  assert.ok(!existsSync(join(root, "gitignore")) && !existsSync(join(root, "gitattributes")))
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /<!-- packaged pkg-lang -->/)
  symlinkSync(join(scratch.root, "node_modules"), join(root, "node_modules"))
  exercise(root, ".pkg-lang")
})

test("--lang rejects --ui, --smithers, a bad name, a bad or reserved extension, --ext alone and a missing value", (t) => {
  const scratch = scratchProject()
  t.after(() => scratch.cleanup())
  for (const [args, message] of [
    [["x", "--lang", "x", "--ui"], /--lang cannot be combined with --ui or --smithers/],
    [["x", "--ui", "--lang=x"], /--lang cannot be combined with --ui or --smithers/],
    [["x", "--lang", "x", "--smithers"], /--lang cannot be combined with --ui or --smithers/],
    [["x", "--lang", "Bad_Name"], /a language name starts with a lowercase letter/],
    [["x", "--lang", "x", "--ext", "ml"], /an extension is a dot and a word/],
    [["x", "--lang", "x", "--ext", ".vibe"], /--ext \.vibe is taken/],
    [["x", "--ext", ".ml"], /--ext needs --lang/],
    [["x", "--lang"], /--lang needs a value/],
    [["x", "--lang", "--no-install"], /--lang needs a value/],
    [["x", "--lang="], /--lang needs a value/],
  ]) {
    const res = create(scratch.root, args)
    assert.notEqual(res.status, 0, args.join(" "))
    assert.match(res.stderr, message, args.join(" "))
    assert.match(res.stderr, /^Usage: create-vibelang \[directory\] --lang <name> \[--ext <\.x>\] \[--no-install\]$/m, args.join(" "))
    assert.ok(!existsSync(join(scratch.root, "x")), `${args.join(" ")} must not create the directory`)
  }
  // `--flag=value` is only for the two flags that take a value.
  const inline = create(scratch.root, ["x", "--ui=1"])
  assert.notEqual(inline.status, 0)
  assert.match(inline.stderr, /unknown option --ui=1/)
  assert.ok(!existsSync(join(scratch.root, "x")))
})

test("the language template is name-free in its goldens and recording, and its README and AGENTS.md pass the public wording check", async () => {
  for (const file of ["test/cases/hello.golden.json", "test/replay/hello.replay.json", "test/replay/hello.stdout.txt", "examples/hello.__EXT__"]) {
    assert.doesNotMatch(readFileSync(join(template, file), "utf8"), /__LANG__|__EXT__/, file)
  }
  const { provenance } = await import("../../../docs/tools/check-public-provenance.mjs")
  for (const file of ["README.md", "AGENTS.md"]) assert.deepEqual(provenance(`templates/lang/${file}`, readFileSync(join(template, file), "utf8")), [], file)
})
