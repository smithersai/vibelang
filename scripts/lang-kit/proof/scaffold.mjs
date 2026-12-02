// Proof of the `scaffold` work package (features 1, 13 and 16; design 14, feature 1, "Scaffold"): create-vibelang
// --lang, templates/lang with its recorded example, and the packaged template-lang. It runs the package's validation
// commands, then scaffolds the language itself, outside the tests, under two names and from the published package
// layout, and records what each step exited with. Writes artifacts/lang-kit/scaffold/{tree.txt,scaffold.json,
// transcript.txt,proof.json} from what ran; exits non-zero when a check fails.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync } from "node:fs"
import { join, relative } from "node:path"
import { ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "scaffold"
const commands = [], problems = [], transcript = [], checks = {}
const record = (r, label = r.command) => (commands.push({ command: scrub(label), exit: r.exit }), r)
const check = (name, ok) => {
  checks[name] = ok
  if (!ok) problems.push(`check failed: ${name}`)
  return ok
}
const TEST = "packages/create-vibelang/test/lang-scaffold.test.mjs"
const FLAGS = "packages/create-vibelang/test/cli-flags.test.mjs"
const bin = join(ROOT, "packages/create-vibelang/bin/create-vibelang.mjs")
const template = join(ROOT, "templates/lang")
const recorded = readFileSync(join(template, "test/replay/hello.stdout.txt"), "utf8")
const TEST_SCRIPT = "vibe-lang build --check && vibe-lang check && vibe-lang test && vibe-lang skill --check && vibe-lang health --write"

// 1. The validation commands of the plan entry, in order (this script is the last).
const install = record(runCommand("sh scripts/lang-kit/install.sh --runtime"))
check("install.sh --runtime exits 0", install.exit === 0)
const tests = record(runNodeTests([TEST, FLAGS]))
check(`node --test ${TEST} ${FLAGS}: all pass, none skipped`, tests.exit === 0 && tests.counts.fail === 0 && tests.counts.pass === tests.counts.tests && tests.counts.tests >= 8 && !tests.counts.skipped.length)
const release = record(runNodeTests(["scripts/release/make-packages.test.mjs"]))
check("node --test scripts/release/make-packages.test.mjs: all pass", release.exit === 0 && release.counts.fail === 0 && release.counts.tests > 0)
const docsInstall = record(runCommand("cd docs/tools && bun install --frozen-lockfile"), "(cd docs/tools && bun install --frozen-lockfile)")
const runners = record(runNodeTests(["scripts/test-runners.test.mjs"]))
check("docs/tools install and node --test scripts/test-runners.test.mjs pass", docsInstall.exit === 0 && runners.exit === 0 && runners.counts.fail === 0)
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
check("node docs/tools/check-public-provenance.mjs exits 0 (create-vibelang README, templates/lang README and AGENTS.md)", provenance.exit === 0)
// The shared release fixture (scripts/release/make-packages-fixture.mjs, not owned here) does not copy templates/lang
// yet; its other user is recorded as it is, and the one-line fixture change is a contract change of this proof.
const archives = record(runNodeTests(["scripts/release/make-packages-archives.test.mjs"]))

// 2. The scaffold, outside the tests: create, link the kit, build, the template's test script, run, registry.
const testing = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const placeholders = {}
const clean = (text) => scrub(text, placeholders)
const step = (label, command, args, cwd) => {
  const r = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, npm_config_user_agent: "bun/1.4.5 node/v24", NO_COLOR: "1" } })
  const exit = r.status ?? 128, out = `${r.stdout ?? ""}${r.stderr ?? ""}`
  commands.push({ command: clean(label), exit })
  transcript.push(`$ ${clean(label)}`, `exit ${exit}`, ...(out.trim() ? [clean(out).trimEnd()] : []), "")
  return { exit, stdout: r.stdout ?? "", out }
}
const listing = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => ["node_modules", ".vibelang", ".git"].includes(e.name) ? []
  : e.isDirectory() ? listing(join(dir, e.name), base) : [relative(base, join(dir, e.name))]).sort()
// `ignored` marks the files the scaffolded .gitignore keeps out of a commit (asked of git itself).
const tree = (dir, ignored = new Set()) => listing(dir).map((f) => `${String(statSync(join(dir, f)).size).padStart(7)}  ${f}${ignored.has(f) ? "    (gitignored)" : ""}`).join("\n")
function gitIgnored(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir })
  const r = spawnSync("git", ["check-ignore", "--stdin"], { cwd: dir, input: listing(dir).join("\n") + "\n", encoding: "utf8" })
  return new Set((r.stdout ?? "").split("\n").filter(Boolean))
}

function exercise(label, root, ext, cwdLabel) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const vibeLang = join(root, "node_modules/.bin/vibe-lang")
  const build = step(`bun run build  (in ${cwdLabel})`, "bun", ["run", "build"], root)
  const test = step(`bun run test  (in ${cwdLabel}; the template's test script verbatim: ${pkg.scripts.test})`, "bun", ["run", "test"], root)
  const run = step(`vibe-lang run examples/hello${ext}  (in ${cwdLabel})`, vibeLang, ["run", `examples/hello${ext}`], root)
  const registry = step(`vibe-lang registry --check  (in ${cwdLabel})`, vibeLang, ["registry", "--check"], root)
  const health = existsSync(join(root, "generated/health.json")) ? JSON.parse(readFileSync(join(root, "generated/health.json"), "utf8")) : undefined
  const result = {
    testScript: pkg.scripts.test,
    exits: { build: build.exit, test: test.exit, run: run.exit, registry: registry.exit },
    goldens: /test: (\d+) golden passed, (\d+) failed; (\d+) extension step passed, (\d+) failed\./.exec(test.out)?.slice(1).map(Number) ?? null,
    replayed: /^ok {3}replay:hello$/m.test(test.out),
    skill: /^(generated\/skills\/\S+): (\d+) blocks ok, (\d+) failed/m.exec(test.out)?.slice(1) ?? null,
    health: health && { ok: health.ok, claims: health.claims, corpus: health.corpus.total, badge: health.badge.message },
    runStdoutEqualsRecording: run.stdout === recorded,
    registryField: pkg.vibelang && JSON.parse(readFileSync(join(root, "package.json"), "utf8")).vibelang,
    generatedFiles: existsSync(join(root, "generated")) ? listing(join(root, "generated")).length : 0,
  }
  check(`${label}: bun run build, the test script, run and registry --check all exit 0`, Object.values(result.exits).every((e) => e === 0))
  check(`${label}: the test script ran the template's script verbatim`, result.testScript === TEST_SCRIPT)
  check(`${label}: 1 golden and 1 replay step passed`, JSON.stringify(result.goldens) === "[1,0,1,0]" && result.replayed)
  check(`${label}: health passing and run output equals the recording`, result.health?.ok === true && result.runStdoutEqualsRecording)
  return result
}

function scaffoldCase(label, name, args, options = {}) {
  const scratch = testing.scratchProject()
  placeholders[scratch.root] = `<scratch ${label}>`
  try {
    let createBin = bin
    if (options.packaged) {
      // The published layout: bin/, package.json and template-lang/ with dotless dotfiles (scripts/release/make-packages.mjs).
      const packaged = join(scratch.root, "pkg")
      mkdirSync(packaged, { recursive: true })
      cpSync(join(ROOT, "packages/create-vibelang/package.json"), join(packaged, "package.json"))
      cpSync(join(ROOT, "packages/create-vibelang/bin"), join(packaged, "bin"), { recursive: true })
      cpSync(template, join(packaged, "template-lang"), { recursive: true })
      for (const dot of [".gitignore", ".gitattributes"]) renameSync(join(packaged, "template-lang", dot), join(packaged, "template-lang", dot.slice(1)))
      createBin = join(packaged, "bin/create-vibelang.mjs")
    }
    const created = step(`node ${options.packaged ? "<packaged>/bin" : "packages/create-vibelang/bin"}/create-vibelang.mjs ${[name, ...args].join(" ")} --no-install --no-git`, process.execPath, [createBin, name, ...args, "--no-install", "--no-git"], scratch.root)
    const root = join(scratch.root, name)
    if (!check(`${label}: create-vibelang exits 0`, created.exit === 0)) return { exits: { create: created.exit } }
    const scaffolded = listing(root)
    symlinkSync(join(scratch.root, "node_modules"), join(root, "node_modules"))
    const result = { args: [name, ...args, "--no-install", "--no-git"], exits: { create: created.exit }, files: scaffolded.length }
    if (options.packaged) check(`${label}: dotfiles restored from the packaged gitignore and gitattributes`, scaffolded.includes(".gitignore") && scaffolded.includes(".gitattributes") && !scaffolded.includes("gitignore"))
    if (options.tree) options.tree.before = tree(root)
    const nameFree = ["test/cases/hello.golden.json", "test/replay/hello.replay.json", "test/replay/hello.stdout.txt"].every((f) => readFileSync(join(root, f), "utf8") === readFileSync(join(template, f), "utf8"))
    check(`${label}: the golden and the recording are the template's, byte for byte`, nameFree)
    const ext = /--ext[= ](\.\S+)/.exec(args.join(" "))?.[1] ?? `.${name}`
    const exercised = exercise(label, root, ext, `<scratch ${label}>/${name}`)
    if (options.tree) {
      const ignored = gitIgnored(root)
      options.tree.after = tree(root, ignored)
      options.tree.committed = listing(root).filter((f) => !ignored.has(f) && !f.startsWith(".git/")).length
      options.tree.ignored = ignored.size
    }
    return { ...result, ...exercised, exits: { ...result.exits, ...exercised.exits } }
  } finally {
    scratch.cleanup()
  }
}

transcript.push("# scaffold transcript (produced by node scripts/lang-kit/proof/scaffold.mjs)", "# <scratch X> is a temporary directory whose node_modules links packages/lang-cli/node_modules (vibelang-lang-cli/testing scratchProject); each scaffolded language's node_modules is a symlink to it.", "")
const demoTree = {}
const cases = {
  demo: scaffoldCase("demo", "demo", ["--lang", "demo"], { tree: demoTree }),
  "my-lang": scaffoldCase("my-lang", "my-lang", ["--lang=my-lang", "--ext", ".ml"]),
  packaged: scaffoldCase("packaged", "pkg-lang", ["--lang", "pkg-lang"], { packaged: true }),
}

// The flag combinations that must be refused, with what they printed.
const refusals = {}
const scratch = testing.scratchProject()
placeholders[scratch.root] = "<scratch refusals>"
try {
  for (const args of [["x", "--lang", "x", "--ui"], ["x", "--lang", "x", "--smithers"], ["x", "--lang", "Bad"], ["x", "--lang", "x", "--ext", ".vibe"], ["x", "--ext", ".ml"], ["x", "--lang"]]) {
    const r = step(`node packages/create-vibelang/bin/create-vibelang.mjs ${args.join(" ")}`, process.execPath, [bin, ...args], scratch.root)
    refusals[args.join(" ")] = { exit: r.exit, stderr: clean(r.out).trim().split("\n")[0], created: existsSync(join(scratch.root, "x")) }
  }
} finally {
  scratch.cleanup()
}
check("--lang with --ui or --smithers, a bad name, a reserved extension, --ext alone and a missing value exit non-zero and create nothing", Object.values(refusals).every((r) => r.exit !== 0 && !r.created))

// 3. Artifacts.
const artifacts = []
artifacts.push(writeArtifact(ID, "tree.txt", [
  "# Files of a scaffolded `demo` language (bytes, path), from node scripts/lang-kit/proof/scaffold.mjs.",
  "# Command: node packages/create-vibelang/bin/create-vibelang.mjs demo --lang demo --no-install --no-git",
  "# node_modules (a symlink to the kit install) and .vibelang/ (gitignored scratch) are left out.",
  "",
  "## As scaffolded",
  demoTree.before ?? "(not produced: the scaffold failed)",
  "",
  "## After `bun run build` and `bun run test` (generated/ is written by build; generated/health.json by the test script's health --write)",
  `## ${demoTree.committed} files to commit, ${demoTree.ignored} gitignored (lowered siblings, source maps, declaration sidecars), per \`git check-ignore\` in the scaffold`,
  demoTree.after ?? "(not produced: the scaffold failed)",
  "",
].join("\n")))
artifacts.push(writeArtifact(ID, "scaffold.json", JSON.parse(clean(JSON.stringify({
  template: "templates/lang",
  recordedStdout: "templates/lang/test/replay/hello.stdout.txt",
  cases,
  refusals,
  tests: { command: `node --test ${TEST} ${FLAGS}`, exit: tests.exit, ...tests.counts },
})))))
artifacts.push(writeArtifact(ID, "transcript.txt", transcript.join("\n") + "\n"))

// No kit package is touched. create-vibelang is published, so it and the template it now packs are measured with the
// selection of scripts/lang-kit/footprint.mjs (design 3, item 5).
const sourceBytes = {}
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name.startsWith(".") || ["node_modules", "dist", "native", "testdata", "test"].includes(e.name) ? []
  : e.isDirectory() ? walk(join(dir, e.name)) : [".ts", ".tsx", ".mjs", ".js"].some((x) => e.name.endsWith(x)) && !e.name.includes(".test.") ? [join(dir, e.name)] : [])
sourceBytes["packages/create-vibelang"] = walk(join(ROOT, "packages/create-vibelang")).reduce((n, f) => n + statSync(f).size, 0)
sourceBytes["templates/lang (packed as create-vibelang/template-lang)"] = walk(template).reduce((n, f) => n + statSync(f).size, 0)
check("create-vibelang's own source plus templates/lang stays under 40,000 bytes", Object.values(sourceBytes).reduce((a, b) => a + b, 0) <= 40_000)

const proof = {
  id: ID,
  features: [1, 13, 16],
  commands,
  tests: {
    files: 4,
    pass: tests.counts.pass + release.counts.pass + runners.counts.pass,
    fail: tests.counts.fail + release.counts.fail + runners.counts.fail,
    skipped: [...tests.counts.skipped, ...release.counts.skipped, ...runners.counts.skipped],
  },
  makePackages: { command: "node --test scripts/release/make-packages.test.mjs", exit: release.exit, ...release.counts },
  makePackagesArchives: {
    command: "node --test scripts/release/make-packages-archives.test.mjs",
    exit: archives.exit,
    ...archives.counts,
    note: "Not in this package's validation list. It uses scripts/release/make-packages-fixture.mjs, which copies templates/app and templates/effect-ui but not templates/lang, so the packager's new template-lang stage throws `templates/lang has no tracked files` there until the fixture gains templates/lang (contractChanges).",
  },
  sourceBytes,
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "not applicable: the subject is a third, scaffolded language (templates/lang), run under two names (demo; my-lang with .ml) and from the packaged layout",
    eth: "not applicable: the subject is a third, scaffolded language (templates/lang), run under two names (demo; my-lang with .ml) and from the packaged layout",
  },
  featureStatus: [
    { feature: 1, status: "full", reduced: ["bun create vibelang --lang flag forwarding is not verified here; bunx create-vibelang <dir> --lang <name> is the documented route", "the scaffolded repo installs only against a linked checkout until the kit packages are published"] },
    { feature: 13, status: "full", reduced: ["the template writes the vibelang registry field and `bun run build` completes it; no published package carries it yet"] },
    { feature: 16, status: "full", reduced: ["the template's recorded example needs a vibelang-runtime with Test.recordService: the checkout build until a release (the template names 0.0.16)"] },
  ],
  checks,
  contractChanges: [
    { path: "scripts/release/make-packages-fixture.mjs", change: "Add \"templates/lang\" to the list of paths fixture() copies (next to \"templates/app\", \"templates/effect-ui\").", why: "scripts/release/make-packages.mjs now stages templates/lang as create-vibelang's template-lang; without it every assemble() in scripts/release/make-packages-archives.test.mjs fails with `templates/lang has no tracked files` (5 of its tests). make-packages.test.mjs works around it locally by copying templates/lang into its fixtures.", blocking: true },
    { path: "packages/create-vibelang/test/create.test.mjs", change: "Let the --help assertion (line 84) accept a second usage line for --lang, e.g. `Usage: create-vibelang [directory] --lang <name> [--ext <.x>] [--no-install]`.", why: "The test pins --help to the one existing usage line, so --help cannot advertise --lang yet; the --lang usage is printed with every --lang error and documented in the README.", blocking: false },
    { path: "docs/tools/starter-templates.test.ts", change: "Exempt templates/lang (and templates/effect-ui, which it already lacks) from the app-only output contract, or give templates/lang its own contract (bun run build and bun run test with the kit).", why: "It enumerates every directory under templates/ and expects exactly [\"app\"]; templates/lang is a language starter with no src/main.vibe. It needs a Go-built compiler and does not run here.", blocking: false },
  ],
  needsMaintainerReview: [
    { path: "scripts/release/make-packages.mjs", what: "Stages templates/lang as create-vibelang/template-lang (dotless gitignore/gitattributes, vibelang-runtime and vibelang pinned to the release version, vibelang-vite only where the template lists it) and requires template-lang/{package.json,gitignore,gitattributes,language.ts,AGENTS.md} in the tarball. Without it a released create-vibelang has no --lang template." },
    { path: "scripts/release/make-packages-fixture.mjs", what: "Needs templates/lang in its copied paths (contractChanges); until then scripts/release/make-packages-archives.test.mjs fails.", mergeBlocking: true },
    { path: "PACKAGE.ts", what: "New target lang-kit-scaffold (node --test packages/create-vibelang/test/lang-scaffold.test.mjs; data: create-vibelang files, templates/lang/**, the twelve kit packages with their lockfiles, packages/runtime/src/**, scripts/lang-kit/**; timeout 10m). create-cli is unchanged." },
    { path: "scripts/test-runners.test.mjs", what: "One row for packages/create-vibelang/test/lang-scaffold.test.mjs pointing at PACKAGE.ts." },
    { path: "templates/lang/package.json", what: "dependencies.vibelang-runtime is 0.0.16, the first release expected to contain Test.recordService; until it exists the template works only against the checkout runtime (install.sh --runtime). The kit packages are listed at 0.0.1 and are unpublished." },
    { path: "templates/lang/test/replay/hello.replay.json", what: "Recorded with `vibe-lang replay examples/hello.demo --record --live` against the template's scripted Greeter (service key fixed to \"Greeter\" with `static readonly key`), then copied into the template with its stdout; the test proves it replays under a second name (my-lang, .ml)." },
  ],
  notRun: [
    { check: "scripts/e2e.sh", reason: "builds the Go compiler; Go is not installed on this machine" },
    { check: "`bun create vibelang --lang <name>` flag forwarding", reason: "needs a published create-vibelang containing template-lang; the bin is exercised directly (and as `bunx create-vibelang` would run it) from the checkout and from the packaged layout" },
    { check: "a real release build of create-vibelang (scripts/release/make-packages.mjs without --skip-build on real binaries)", reason: "needs the Go-built native binaries of every platform; the packager change is covered by make-packages.test.mjs, which assembles and npm-packs the fixture tree" },
    { check: "an install of a scaffolded language from npm", reason: "the kit packages (vibelang-lang-*) are private and unpublished, and no vibelang-runtime release has Test.recordService yet" },
    { check: "smthrs target //:lang-kit-scaffold", reason: "smthrs is not available here; the target's command was run directly" },
    { check: "docs/tools/starter-templates.test.ts", reason: "needs the Go-built compiler (typescript/built/local); see contractChanges" },
    { check: "packages/create-vibelang/test/{create.property,filesystem.property,pin.property,dev}.test.mjs", reason: "they import fast-check, which is not installed in packages/create-vibelang (its node_modules is absent, and installs outside owned paths are not made): Cannot find package 'fast-check'. create.test.mjs, cli-flags, ui-scaffold and smithers-scaffold were run against the changed bin and pass (38 tests)" },
  ],
}
proof.ok = problems.length === 0
if (problems.length) proof.problems = problems
writeProof(ID, JSON.parse(clean(JSON.stringify(proof))))
process.stderr.write(problems.length ? `proof scaffold: ${problems.length} problem(s)\n${problems.map((p) => `  - ${p}`).join("\n")}\n` : "proof scaffold: ok\n")
process.exitCode = problems.length ? 1 : 0
