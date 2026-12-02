// Proof of the `launcher` work package (features 1 and 6, design 11.1 and 14): the `vibe` spellings in
// packages/compiler/bin/vibelang. It runs the package's validation commands, a negative control (the same test against
// the launcher as committed before it learned `vibe lang`, which must fail), the checkout launcher with the published native binary
// (`skills get vibelang` with no kit, a stub kit for the five words, the install hint, `--version`), and the real
// spellings against the real kit on scratch copies of both fixtures, each compared with the kit's own bin run the same
// way. Writes artifacts/lang-kit/launcher/{launcher-transcript.txt,proof.json} from what ran; exits non-zero on a failure.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "launcher"
const commands = [], problems = [], artifacts = [], notRun = [], transcript = [], checks = {}
const record = (r, label = r.command) => (commands.push({ command: scrub(label), exit: r.exit }), r)
const check = (name, ok) => {
  checks[name] = ok
  if (!ok) problems.push(`check failed: ${name}`)
  return ok
}
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const launcher = join(ROOT, "packages/compiler/bin/vibelang")
const kitBin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const skillPath = join(ROOT, "packages/compiler/skills/vibelang/SKILL.md")
const skillBytes = readFileSync(skillPath)
const TEST = "packages/compiler/test/lang-launcher.test.mjs"

// 1. Validation commands of the plan entry, in order (this script is the fourth).
const install = record(runCommand("sh scripts/lang-kit/install.sh"))
if (install.exit !== 0) problems.push("scripts/lang-kit/install.sh failed")
// The published native compiler the kit installs (vibelang 0.0.15); the checkout has no Go build.
const native = (await import(pathToFileURL(createRequire(join(ROOT, "packages/lang-cli/package.json")).resolve("vibelang/binary")).href)).findBinary()
const nativeVersion = spawnSync(native, ["--version"], { encoding: "utf8" }).stdout.trim()
const plain = record(runNodeTests([TEST], { env: { VIBELANG_BINARY: "" } }), `node --test ${TEST}`)
// lib.mjs's testCounts reads `# SKIP` markers; node prints a skip reason given as a string after `# `, so count here.
const skips = (r) => ({ count: Number(/^ℹ skipped (\d+)$/m.exec(r.stdout + r.stderr)?.[1] ?? 0), lines: [...(r.stdout + r.stderr).matchAll(/^﹣ (.*) \([\d.]+ms\) # (.*)$/gm)].map((m) => ({ name: m[1], reason: m[2] })) })
if (plain.exit !== 0 || plain.counts.fail) problems.push(`${TEST} failed (${plain.counts.fail} failing)`)
const withNative = record(runNodeTests([TEST], { env: { VIBELANG_BINARY: native } }), `VIBELANG_BINARY=<published vibelang-darwin-arm64 0.0.15 binary> node --test ${TEST}`)
if (withNative.exit !== 0 || withNative.counts.fail || skips(withNative).count) problems.push(`${TEST} with the published binary failed or skipped`)
const docsInstall = record(runCommand("cd docs/tools && bun install --frozen-lockfile"), "(cd docs/tools && bun install --frozen-lockfile)")
const inventory = record(runNodeTests(["scripts/package-test-inventory.test.mjs", "scripts/test-runners.test.mjs"]))
if (docsInstall.exit !== 0 || inventory.exit !== 0) problems.push("the inventory or runner tests failed")

// 2. Negative control: the same test file against the launcher committed before the launcher change must fail. That
// is the parent of the commit that added the test (HEAD itself, before the change was committed).
const added = runCommand(`git log --diff-filter=A --format=%H -- ${TEST}`, { echo: false }).stdout.trim().split("\n").filter(Boolean).at(-1)
const BEFORE = added ? `${added.slice(0, 12)}^` : "HEAD"
const control = realpathSync(mkdtempSync(join(tmpdir(), "vibe-lang-launcher-control-")))
let controlRun
try {
  const head = runCommand(`git show ${BEFORE}:packages/compiler/bin/vibelang`, { echo: false })
  mkdirSync(join(control, "compiler/bin"), { recursive: true })
  mkdirSync(join(control, "compiler/test"), { recursive: true })
  writeFileSync(join(control, "compiler/bin/vibelang"), head.stdout)
  chmodSync(join(control, "compiler/bin/vibelang"), 0o755)
  for (const f of ["binary.mjs", "compiler-override.mjs", "package.json", "skills/vibelang/SKILL.md", "test/lang-launcher.test.mjs"]) cpSync(join(ROOT, "packages/compiler", f), join(control, "compiler", f))
  controlRun = runNodeTests([join(control, "compiler/test/lang-launcher.test.mjs")], { env: { VIBELANG_BINARY: native }, echo: false })
  commands.push({ command: `node --test ${TEST}  (copy beside the launcher before the change: git show ${BEFORE}:packages/compiler/bin/vibelang)`, exit: controlRun.exit })
  check("negative control: the test fails against the launcher before the change", head.exit === 0 && controlRun.exit !== 0 && controlRun.counts.fail >= 4)
} finally { rmSync(control, { recursive: true, force: true }) }

// Transcript helpers. `vibe` below is `node packages/compiler/bin/vibelang` from this checkout.
const placeholders = {}
const where = (label, dir) => ((placeholders[dir] = label), label)
const run = (bin, args, cwd, env = {}) => {
  const base = { ...process.env, VIBELANG_BINARY: native, ...env }
  delete base.NODE_PATH
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, env: base, maxBuffer: 64 * 1024 * 1024 })
  return { exit: r.status ?? 128, stdout: r.stdout, stderr: r.stderr.toString("utf8") }
}
const clean = (text) => scrub(text, placeholders)
const show = (spelling, r, cwdLabel, note) => {
  const out = r.stdout.toString("utf8"), lines = out.split("\n")
  transcript.push(`$ ${spelling}    # in ${cwdLabel}${note ? `  (${note})` : ""}`, `exit ${r.exit}`)
  const cut = lines.length > 14 ? lines.slice(0, 10).join("\n") : r.stdout.length > 2000 ? out.slice(0, 600) : undefined
  if (out) transcript.push(cut === undefined ? out.trimEnd() : `${cut}\n... (stdout truncated in this transcript: ${r.stdout.length} bytes, ${lines.length} lines, sha256 ${sha(r.stdout)})`)
  if (r.stderr) transcript.push(`[stderr]\n${clean(r.stderr).trimEnd()}`)
  transcript.push("")
}
const vibe = (args, cwd, cwdLabel, note, env) => {
  const r = run(launcher, args, cwd, env)
  commands.push({ command: `vibe ${args.join(" ")}  (in ${cwdLabel})`, exit: r.exit })
  show(`vibe ${args.join(" ")}`, r, cwdLabel, note)
  return r
}

transcript.push(
  "# launcher transcript (produced by node scripts/lang-kit/proof/launcher.mjs)",
  "# `vibe` = node packages/compiler/bin/vibelang from this checkout; `vibe-lang` = node packages/lang-cli/bin/vibe-lang.mjs.",
  `# VIBELANG_BINARY = the published native compiler installed for the kit (${nativeVersion}).`,
  `# packages/compiler/skills/vibelang/SKILL.md: ${skillBytes.length} bytes, sha256 ${sha(skillBytes)}`,
  "",
  "## A. The checkout launcher with no kit, a stub kit, and the native fallthrough",
  "",
)

// 3. A: `skills get vibelang` with no kit present.
const empty = realpathSync(mkdtempSync(join(tmpdir(), "vibe-lang-launcher-empty-")))
const stubbed = realpathSync(mkdtempSync(join(tmpdir(), "vibe-lang-launcher-stub-")))
where("<empty project>", empty), where("<stub project>", stubbed)
try {
  writeFileSync(join(empty, "package.json"), JSON.stringify({ name: "no-kit", private: true, type: "module" }))
  const resolvesKit = (() => { try { return createRequire(join(empty, "package.json")).resolve("vibelang-lang-cli") } catch { return undefined } })()
  check("the empty project cannot resolve vibelang-lang-cli", resolvesKit === undefined)
  const got = vibe(["skills", "get", "vibelang"], empty, "<empty project>", "no node_modules")
  transcript.splice(transcript.length - 1, 0, `sha256(stdout) ${sha(got.stdout)}; equal to packages/compiler/skills/vibelang/SKILL.md: ${got.stdout.equals(skillBytes)}`)
  check("no kit: `vibe skills get vibelang` is byte-equal to packages/compiler/skills/vibelang/SKILL.md", got.exit === 0 && got.stdout.equals(skillBytes) && sha(got.stdout) === sha(skillBytes))
  const json = run(launcher, ["skills", "get", "vibelang", "--json"], empty)
  commands.push({ command: "vibe skills get vibelang --json  (in <empty project>)", exit: json.exit })
  const parsed = JSON.parse(json.stdout.toString("utf8"))
  show("vibe skills get vibelang --json", { ...json, stdout: Buffer.from(JSON.stringify({ ...parsed, path: clean(parsed.path), text: `<${Buffer.byteLength(parsed.text)} bytes, sha256 ${sha(parsed.text)}>` }, null, 2)) }, "<empty project>", "text field summarised")
  check("no kit: --json gives language, the package version, the path and the text", json.exit === 0 && parsed.language === "vibelang" && parsed.version === JSON.parse(readFileSync(join(ROOT, "packages/compiler/package.json"), "utf8")).version && parsed.path === skillPath && parsed.text === skillBytes.toString("utf8"))
  // Its usage names every option it accepts (feature 6 audit: --allow-mismatch was accepted but not listed).
  const help = vibe(["skills", "get", "vibelang", "--help"], empty, "<empty project>")
  check("no kit: `vibe skills get vibelang --help` lists --json and --allow-mismatch", help.exit === 0 && /\[--json\] \[--allow-mismatch\]/.test(help.stdout.toString("utf8")))
  const allowed = vibe(["skills", "get", "vibelang", "--allow-mismatch"], empty, "<empty project>", "accepted for parity with the kit; this skill cannot mismatch")
  check("no kit: `vibe skills get vibelang --allow-mismatch` prints the same bytes", allowed.exit === 0 && allowed.stdout.equals(skillBytes))

  // The install hint for each kit-backed word.
  const words = [["lang", "check", "x"], ["skills", "get", "demo"], ["skills", "list"], ["health", "--json"], ["context", "--focus", "T"], ["explain", "LK0101"]]
  const hints = words.map((args) => {
    const r = vibe(args, empty, "<empty project>")
    return r.exit === 2 && r.stdout.length === 0 && r.stderr === `Install vibelang-lang-cli to use "vibe ${args[0]}".\n`
  })
  check("no kit: every kit-backed word prints the install hint and exits 2", hints.every(Boolean))
  const v0 = vibe(["--version"], empty, "<empty project>", "the native fallthrough")
  check("no kit: --version is answered by the native binary", v0.exit === 0 && v0.stdout.toString("utf8").trim() === nativeVersion)

  // The stub kit: node_modules/vibelang-lang-cli whose main(argv) prints its argv.
  writeFileSync(join(stubbed, "package.json"), JSON.stringify({ name: "stub-kit", private: true, type: "module" }))
  mkdirSync(join(stubbed, "node_modules/vibelang-lang-cli"), { recursive: true })
  writeFileSync(join(stubbed, "node_modules/vibelang-lang-cli/package.json"), JSON.stringify({ name: "vibelang-lang-cli", private: true, version: "0.0.0-stub", type: "module", exports: { ".": "./index.mjs" } }))
  writeFileSync(join(stubbed, "node_modules/vibelang-lang-cli/index.mjs"), 'export async function main(argv) {\n  process.stdout.write(JSON.stringify(argv) + "\\n")\n  return 0\n}\n')
  transcript.push("# <stub project>/node_modules/vibelang-lang-cli/index.mjs: export async function main(argv) { print JSON.stringify(argv); return 0 }", "")
  const expected = [["check", "x"], ["skills", "get", "demo"], ["skills", "list"], ["health", "--json"], ["context", "--focus", "T"], ["explain", "LK0101"]]
  const argvs = words.map((args, i) => {
    const r = vibe(args, stubbed, "<stub project>")
    return r.exit === 0 && JSON.stringify(JSON.parse(r.stdout.toString("utf8"))) === JSON.stringify(expected[i])
  })
  check("stub kit: each of the five words forwards the expected argv to main", argvs.every(Boolean))
  const withStub = vibe(["skills", "get", "vibelang"], stubbed, "<stub project>", "served by the launcher, not the stub")
  transcript.splice(transcript.length - 1, 0, `sha256(stdout) ${sha(withStub.stdout)}; equal to packages/compiler/skills/vibelang/SKILL.md: ${withStub.stdout.equals(skillBytes)}`)
  check("stub kit: `vibe skills get vibelang` is still the launcher's own skill", withStub.exit === 0 && withStub.stdout.equals(skillBytes))
  const v1 = vibe(["--version"], stubbed, "<stub project>", "the native fallthrough with a kit present")
  check("stub kit: --version is answered by the native binary", v1.exit === 0 && v1.stdout.toString("utf8").trim() === nativeVersion)
  writeFileSync(join(stubbed, "bad.vibe"), 'const x: number = "s"\nexport {}\n')
  const file = vibe(["--noEmit", "--pretty", "false", "bad.vibe"], stubbed, "<stub project>", "a file argument reaches the native binary")
  check("stub kit: a file argument is compiled by the native binary", file.exit === 2 && /^bad\.vibe\(1,7\): error TS2322: /m.test(file.stdout.toString("utf8")))

  // The published 0.0.15 launcher has none of these branches: the native binary reads the words as files.
  const published = join(realpathSync(join(ROOT, "packages/lang-cli/node_modules/vibelang")), "bin/vibelang")
  const pub = run(published, ["skills", "get", "vibelang"], empty)
  commands.push({ command: "node <published vibelang 0.0.15>/bin/vibelang skills get vibelang  (in <empty project>)", exit: pub.exit })
  show("<published vibelang 0.0.15 launcher> skills get vibelang", pub, "<empty project>", "for comparison: no branch before a compiler release")
  check("the published 0.0.15 launcher answers with TS6231 (the branch is not released)", pub.exit === 2 && /TS6231/.test(pub.stdout.toString("utf8") + pub.stderr))
} finally {
  rmSync(empty, { recursive: true, force: true })
  rmSync(stubbed, { recursive: true, force: true })
}

// 4. B: the real spellings against the real kit, on scratch copies of both fixtures. Each `vibe` run is compared with
// `vibe-lang` (the kit's own bin) run with the same argv in the same directory: same exit, same stdout and stderr.
transcript.push("## B. The real spellings against the real kit (scratch copies of the two fixtures)", "")
const testing = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
// A crash prints a stack whose frames differ by the entry module (the launcher versus bin/vibe-lang.mjs), so stack
// frame lines are left out of the stderr comparison; everything else must be identical.
const frames = (text) => text.split("\n").filter((line) => !/^\s+at /.test(line)).join("\n")
const same = (a, b) => a.exit === b.exit && a.stdout.equals(b.stdout) && frames(a.stderr) === frames(b.stderr)
const realRuns = []
const pair = (args, cwd, cwdLabel, language, note) => {
  const kitArgs = args[0] === "lang" ? args.slice(1) : args
  const direct = run(kitBin, kitArgs, cwd)
  commands.push({ command: `vibe-lang ${kitArgs.join(" ")}  (in ${cwdLabel})`, exit: direct.exit })
  const r = vibe(args, cwd, cwdLabel, note)
  const equal = same(r, direct)
  transcript.splice(transcript.length - 1, 0, `same exit, stdout and stderr (stack frames aside) as \`vibe-lang ${kitArgs.join(" ")}\`: ${equal}`)
  realRuns.push({ language, spelling: `vibe ${args.join(" ")}`, kit: `vibe-lang ${kitArgs.join(" ")}`, exit: r.exit, stdoutBytes: r.stdout.length, stdoutSha256: sha(r.stdout), sameAsKitBin: equal })
  if (!equal) problems.push(`vibe ${args.join(" ")} (${language}) differs from vibe-lang ${kitArgs.join(" ")}`)
  return r
}
const languages = [
  { key: "tweet", name: "tweet-fixture", focus: "TweetSpec", examples: ["examples/launch-thread.tweet", "examples/shower-thought.tweet", "examples/with-main.tweet"] },
  { key: "eth", name: "eth-slice", focus: "CoinToken", examples: ["examples/ledger.eth", "examples/units.eth"] },
]
const health = {}
for (const L of languages) {
  const copy = testing.scratchProject({ from: testing.fixtures()[L.key] })
  const consumer = testing.scratchProject({ files: { "package.json": JSON.stringify({ name: "consumer", private: true, type: "module" }) } })
  const lang = where(`<scratch ${L.key} fixture>`, copy.root), cons = where(`<${L.key} consumer>`, consumer.root)
  transcript.push(`### ${L.name}`, "")
  try {
    const ex = pair(["lang", "check", ...L.examples], copy.root, lang, L.key, "the examples")
    check(`${L.key}: vibe lang check <examples> exits 0`, ex.exit === 0)
    const all = pair(["lang", "check", "--json"], copy.root, lang, L.key, "the whole project, including the seeded defects under cases/, corpus/ gaps and, for eth, reference/inputs/")
    const report = JSON.parse(all.stdout.toString("utf8"))
    const byCode = {}
    for (const d of report.diagnostics) byCode[d.code] = (byCode[d.code] ?? 0) + 1
    transcript.splice(transcript.length - 1, 0, `diagnostics: ${report.diagnostics.length}; by code ${JSON.stringify(byCode)}; files ${JSON.stringify([...new Set(report.diagnostics.map((d) => d.file))])}`)
    realRuns.at(-1).diagnostics = { count: report.diagnostics.length, byCode, files: [...new Set(report.diagnostics.map((d) => d.file))] }
    check(`${L.key}: vibe lang check (whole project) exits 1, with no diagnostic in examples/`, all.exit === 1 && report.diagnostics.length > 0 && report.diagnostics.every((d) => !d.file.startsWith("examples/")))
    const h = pair(["health"], copy.root, lang, L.key)
    health[L.key] = { exit: h.exit, stdoutLines: h.stdout.toString("utf8").split("\n").filter(Boolean).length, stderr: clean(h.stderr).trim().slice(0, 300), extensionMissing: /"health" needs vibelang-lang-agent/.test(h.stderr) }
    const ctx = pair(["context", "--focus", L.focus], copy.root, lang, L.key)
    check(`${L.key}: vibe context --focus ${L.focus} exits 0 and names the focus`, ctx.exit === 0 && ctx.stdout.toString("utf8").startsWith(`context ${L.focus} (type) in ${L.name} `))
    const exp = pair(["explain", "LK0101"], copy.root, lang, L.key)
    check(`${L.key}: vibe explain LK0101 exits 0`, exp.exit === 0 && exp.stdout.toString("utf8").startsWith("LK0101: "))
    const built = vibe(["lang", "build"], copy.root, lang, "so the copy has generated/ for skills get")
    const fresh = pair(["lang", "build", "--check"], copy.root, lang, L.key)
    const healthBuilt = pair(["health"], copy.root, lang, L.key, "again, after vibe lang build")
    health[L.key].afterBuild = { exit: healthBuilt.exit }
    check(`${L.key}: vibe lang build exits 0 and vibe lang build --check is clean`, built.exit === 0 && fresh.exit === 0)
    cpSync(copy.root, join(consumer.root, "node_modules", L.name), { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(".vibelang") })
    const installed = readFileSync(join(consumer.root, "node_modules", L.name, "generated/skills", L.name, "SKILL.md"))
    const got = pair(["skills", "get", L.name], consumer.root, cons, L.key, `node_modules/${L.name} is the built copy`)
    transcript.splice(transcript.length - 1, 0, `byte-equal to node_modules/${L.name}/generated/skills/${L.name}/SKILL.md: ${got.stdout.equals(installed)}`)
    check(`${L.key}: vibe skills get ${L.name} prints the installed generated SKILL.md`, got.exit === 0 && got.stdout.equals(installed))
    const list = pair(["skills", "list"], consumer.root, cons, L.key)
    check(`${L.key}: vibe skills list lists ${L.name}`, list.exit === 0 && list.stdout.toString("utf8").includes(L.name))
    const own = vibe(["skills", "get", "vibelang"], consumer.root, cons, "the launcher's own skill even with the kit installed")
    check(`${L.key}: vibe skills get vibelang with the real kit present is the launcher's own skill`, own.exit === 0 && own.stdout.equals(skillBytes))
  } finally {
    copy.cleanup()
    consumer.cleanup()
  }
}
for (const L of languages) {
  if (health[L.key].extensionMissing) notRun.push({ check: `a real \`vibe health\` report on the ${L.name} scratch copy`, reason: `the health extension (packages/lang-agent/src/ext/health.mjs, work package "health", wave 3) is not in this checkout yet; \`vibe health\` and \`vibe-lang health\` both print "${health[L.key].stderr}" and exit ${health[L.key].exit}, so the launcher's forwarding is shown but no health report ran. reconcile-2 and integration re-run it.` })
}

// 5. Artifacts.
artifacts.push(writeArtifact(ID, "launcher-transcript.txt", clean(transcript.join("\n")) + "\n"))
const launcherText = readFileSync(launcher, "utf8")
writeProof(ID, {
  id: ID, features: [1, 6], commands,
  nativeBinary: { source: "packages/lang-cli/node_modules/vibelang (published vibelang 0.0.15, findBinary())", version: nativeVersion },
  tests: {
    file: TEST,
    plain: { command: `node --test ${TEST}`, exit: plain.exit, tests: plain.counts.tests, pass: plain.counts.pass, fail: plain.counts.fail, skipped: skips(plain) },
    withPublishedBinary: { command: `VIBELANG_BINARY=<published 0.0.15 binary> node --test ${TEST}`, exit: withNative.exit, tests: withNative.counts.tests, pass: withNative.counts.pass, fail: withNative.counts.fail, skipped: skips(withNative) },
    negativeControl: { command: `node --test ${TEST} against git show ${BEFORE}:packages/compiler/bin/vibelang`, exit: controlRun?.exit, tests: controlRun?.counts.tests, pass: controlRun?.counts.pass, fail: controlRun?.counts.fail },
  },
  inventory: {
    command: "(cd docs/tools && bun install --frozen-lockfile) && node --test scripts/package-test-inventory.test.mjs scripts/test-runners.test.mjs",
    installExit: docsInstall.exit, exit: inventory.exit, tests: inventory.counts.tests, pass: inventory.counts.pass, fail: inventory.counts.fail,
    registration: "compiler/test/lang-launcher.test.mjs appended to the compiler group of packages/test-inventory.json (packages/PACKAGE.ts makes it the leaf compiler-test-lang-launcher, partition index % 4); no batch or named group, so test-batches.json and test-groups.json are unchanged",
  },
  checks, realKitRuns: realRuns,
  healthRuns: { note: "vibe health is forwarded to the kit's health command (sameAsKitBin in realKitRuns); whether the report passes is the health package's evidence, not this one's. First run is on the fresh scratch copy, afterBuild after vibe lang build.", ...health },
  launcher: { path: "packages/compiler/bin/vibelang", bytes: Buffer.byteLength(launcherText), compilerSkillBytes: skillBytes.length, compilerSkillSha256: sha(skillBytes) },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered (vibe lang check, vibe lang build, vibe health, vibe context --focus TweetSpec, vibe explain LK0101, vibe skills get tweet-fixture, vibe skills list)", eth: "covered (the same spellings, focus CoinToken, vibe skills get eth-slice)", hermeticTest: "language-independent (a stub kit)" },
  featureStatus: [
    { feature: 6, status: "prototype", reduced: ["`vibe skills get vibelang` works from the checkout launcher only; no published compiler contains the branch (0.0.15 answers TS6231, shown in the transcript)"] },
    { feature: 1, status: "prototype", reduced: ["`vibe lang ...` forwards to vibelang-lang-cli main from the checkout launcher; for users it needs a compiler release and published kit packages"] },
  ],
  contractChanges: [],
  needsMaintainerReview: [
    { path: "packages/compiler/bin/vibelang", change: "branches before the native fallthrough: `skills get vibelang` (no kit), and `lang`, `skills`, `health`, `context`, `explain` through vibelang-lang-cli resolved from the working directory (install hint, exit 2, when absent)", why: "design 11.1 / D14 / D22: ships only with a compiler release, which is Will's decision; until then those five first arguments no longer reach the native binary from the checkout launcher (0.0.15 read them as file names and failed with TS6231)" },
    { path: "packages/test-inventory.json", change: "appended compiler/test/lang-launcher.test.mjs to the compiler group", why: "registration of the new hermetic compiler test (design 4.3, wave 3 owner)" },
  ],
  notRun: [
    { check: "the `vibe` spellings from a published compiler", reason: "no published vibelang contains these branches; 0.0.15 is the latest and its launcher passes `skills get vibelang` to the native binary (TS6231, exit 2). A compiler release is Will's decision (D14)." },
    { check: "the kit-backed words for users installing from npm", reason: "vibelang-lang-cli and the other kit packages are private and unpublished; the real-kit runs above use the checkout's linked packages/lang-cli/node_modules (scratchProject)." },
    { check: "the compiler-test-N shard leaf compiler-test-lang-launcher through the build tool", reason: "needs smthrs and the Go-built packages/compiler/native/vibelang, neither available here (Go is not installed); the file was run directly with node --test, once without a binary (the real-binary case skips with its reason) and once with VIBELANG_BINARY set to the published 0.0.15 binary (all cases ran)." },
    ...notRun,
  ],
})
artifacts.push(`artifacts/lang-kit/${ID}/proof.json`)
for (const a of ["launcher-transcript.txt", "proof.json"]) if (!existsSync(join(ROOT, "artifacts/lang-kit", ID, a))) problems.push(`artifact ${a} is missing`)
if (problems.length) {
  process.stderr.write(`launcher proof: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`launcher proof: ok (${Object.keys(checks).length} checks, ${realRuns.length} real-kit runs)\n`)
