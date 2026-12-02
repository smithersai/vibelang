// vibelang-lang-quality/ext: commands equal their COMMAND_TABLE rows; `quality`, `bench`, `defects --write` (and the
// written check script) and `eval-file --write` through the real dispatcher; and `explain` of a rule code prints a
// failing and a passing program.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { COMMAND_TABLE, main } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { extension } from "../src/ext.mjs"

const run = async (cwd, argv) => {
  const io = captureIo(cwd), code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("each command equals its row of COMMAND_TABLE, and the table names this package as their home", () => {
  assert.deepEqual(extension.commands.map((c) => c.name), ["quality", "bench", "defects", "eval-file"])
  for (const c of extension.commands) {
    const { run: _, ...spec } = c
    assert.deepEqual(spec, COMMAND_TABLE.find((r) => r.name === c.name))
    assert.equal(spec.home, "vibelang-lang-quality")
  }
})

test("quality --json passes on a scratch copy of each fixture, and the text report names every section", async () => {
  for (const name of ["tweet", "eth"]) {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      const r = await run(p.root, ["quality", "--json", "--executions", "40", "--seed", "5"])
      assert.equal(r.code, 0, r.out.slice(0, 2000) + r.err)
      const report = JSON.parse(r.out)
      assert.equal(report.seed, 5)
      assert.equal(report.fuzz.executions, 120)
      assert.equal(report.properties["lower-typecheck"].runs, 6, "6 programs by default")
      const few = JSON.parse((await run(p.root, ["quality", "--json", "--executions", "10", "--programs", "2"])).out)
      assert.deepEqual([few.properties["lower-typecheck"].runs, few.properties["format-idempotent"].runs], [2, 4], "--programs sets the sampled programs")
      const text = await run(p.root, ["quality", "--executions", "20"])
      assert.equal(text.code, 0)
      // The fixture's committed recordings replay (tweet: shower-thought and launch-thread; eth: ledger).
      const recorded = { tweet: ["examples/launch-thread.tweet", "examples/shower-thought.tweet"], eth: ["examples/ledger.eth"] }[name]
      assert.match(text.out, new RegExp(`: ok\\nfuzz: 60 executions, 0 findings\\nproperties: 8/8 ok\\ndefects: \\d+/\\d+ ok\\nreplays: ${recorded.length}/${recorded.length} ok\\n$`))
      assert.deepEqual(report.replays, recorded.map((example) => ({ example, ok: true })))
      assert.deepEqual(report.skipped, [])
      // With no recording, replays are reported as not run, not as "0/0 ok" (feature 12 audit).
      rmSync(join(p.root, "test/replay"), { recursive: true })
      const none = await run(p.root, ["quality", "--executions", "20"])
      assert.match(none.out, /: ok\nfuzz: 60 executions, 0 findings\nproperties: 8\/8 ok\ndefects: \d+\/\d+ ok\nnot run: replays \(no example has a recording under test\/replay\)\n$/)
      assert.deepEqual(JSON.parse((await run(p.root, ["quality", "--json", "--executions", "10"])).out).skipped, [{ property: "replays", reason: "no example has a recording under test/replay" }])
    } finally {
      p.cleanup()
    }
  }
})

test("bench --json reports files and best-of timings for parse, lower and check", async () => {
  const p = scratchProject({ from: fixtures().tweet })
  try {
    const r = await run(p.root, ["bench", "--json", "--rounds", "2"])
    assert.equal(r.code, 0, r.err)
    const b = JSON.parse(r.out)
    assert.equal(b.files, 5)
    assert.equal(b.rounds, 2)
    for (const k of ["parseMs", "lowerMs", "checkMs"]) assert.ok(typeof b[k] === "number" && b[k] > 0, k)
  } finally {
    p.cleanup()
  }
})

test("defects prints each mutant, and --write emits agent-eval tasks (task.json, the program, its reference, a check)", async () => {
  const p = scratchProject({ from: fixtures().eth })
  try {
    const printed = await run(p.root, ["defects"])
    assert.equal(printed.code, 0)
    assert.match(printed.out, /== ES2101: must report ES2101\n/)
    assert.match(printed.out, /== literal:address: must report LK0110\n/)
    const r = await run(p.root, ["defects", "--write", "tasks"])
    assert.equal(r.code, 0, r.err)
    const dirs = readdirSync(join(p.root, "tasks")).sort()
    assert.ok(dirs.includes("eth-slice-ES2101") && dirs.includes("eth-slice-literal-unit"), dirs.join(", "))
    const task = JSON.parse(readFileSync(join(p.root, "tasks", "eth-slice-ES2101", "task.json"), "utf8"))
    assert.deepEqual(Object.keys(task), ["prompt", "test", "files", "reference"])
    assert.match(task.prompt, /examples\/defect\.eth fails `vibe-lang check` with ES2101/)
    assert.deepEqual(task.files, { "defect.eth": "examples/defect.eth", "check-defect.mjs": "test/check-defect.mjs" })
    assert.deepEqual(task.reference, { "reference/defect.eth": "examples/defect.eth" })
    for (const f of ["defect.eth", "reference/defect.eth", "check-defect.mjs"]) assert.ok(existsSync(join(p.root, "tasks", "eth-slice-ES2101", f)), f)
  } finally {
    p.cleanup()
  }
})

test("a task's check runs with the project's own vibelang-lang-cli (no vibe-lang on PATH): the defect fails, the reference passes", async () => {
  const p = scratchProject({ from: fixtures().tweet })
  try {
    assert.equal((await run(p.root, ["defects", "--write", "tasks"])).code, 0)
    const task = join(p.root, "tasks", "tweet-fixture-TW2201"), check = join(p.root, "test", "check-defect.mjs")
    mkdirSync(join(p.root, "test"), { recursive: true })
    copyFileSync(join(task, "check-defect.mjs"), check)
    const grade = (program) => {
      copyFileSync(join(task, program), join(p.root, "examples", "defect.tweet"))
      return spawnSync(process.execPath, [check], { cwd: p.root, encoding: "utf8", env: { ...process.env, PATH: dirname(process.execPath) } })
    }
    const bad = grade("defect.tweet"), good = grade("reference/defect.tweet")
    assert.equal(bad.status, 1, bad.stdout + bad.stderr)
    assert.match(bad.stdout + bad.stderr, /TW2201/)
    assert.equal(good.status, 0, good.stdout + good.stderr)
    // Outside a project with the kit and with no vibe-lang on PATH it says why, with exit 2, not a silent 1.
    const alone = join(p.root, "..", `${p.root.split("/").at(-1)}-alone.mjs`)
    copyFileSync(check, alone)
    try {
      const none = spawnSync(process.execPath, [alone], { cwd: dirname(alone), encoding: "utf8", env: { ...process.env, PATH: dirname(process.execPath) } })
      assert.equal(none.status, 2, none.stdout + none.stderr)
      assert.match(none.stderr, /no checker: vibelang-lang-cli is not installed here and vibe-lang is not on PATH/)
    } finally {
      rmSync(alone, { force: true })
    }
  } finally {
    p.cleanup()
  }
})

test("eval-file prints its files and --write writes them, with a tsconfig.json for the directory when it has none", async () => {
  const p = scratchProject({ from: fixtures().tweet })
  try {
    const printed = await run(p.root, ["eval-file"])
    assert.match(printed.out, /\/\/ ==> tweet-fixture\.eval\.vibe\n\/\/ Generated by vibe-lang eval-file from tweet-fixture/)
    assert.match(printed.out, /export default Experimental\.Eval\.suite\("tweet-fixture-repair"/)
    assert.match(printed.out, /export const live = Experimental\.Model\.use\("anthropic:claude-sonnet-5-5"\)/)
    assert.equal((await run(p.root, ["eval-file", "--write", "evals", "--model", "openai:gpt-x"])).code, 0)
    const cases = JSON.parse(readFileSync(join(p.root, "evals", "tweet-fixture.eval.cases.json"), "utf8"))
    assert.deepEqual(Object.keys(cases[0]), ["name", "expect", "prompt", "reference", "mutant"])
    assert.match(readFileSync(join(p.root, "evals", "tweet-fixture.eval.vibe"), "utf8"), /export const live = Experimental\.Model\.use\("openai:gpt-x"\)/)
    assert.ok(existsSync(join(p.root, "evals", "tweet-fixture.eval.record.mjs")))
    const tsconfig = JSON.parse(readFileSync(join(p.root, "evals", "tsconfig.json"), "utf8"))
    assert.deepEqual([tsconfig.extends, tsconfig.include], ["../tsconfig.json", ["*.eval.vibe"]])
    writeFileSync(join(p.root, "evals", "tsconfig.json"), "{}\n")
    assert.equal((await run(p.root, ["eval-file", "--write", "evals"])).code, 0)
    assert.equal(readFileSync(join(p.root, "evals", "tsconfig.json"), "utf8"), "{}\n", "an existing tsconfig.json is kept")
    const r = await run(p.root, ["eval-file", "--record"])
    assert.equal(r.code, 2)
    assert.match(r.err, /--record needs --write <dir>/)
  } finally {
    p.cleanup()
  }
})

for (const [name, code] of [["tweet", "TW2201"], ["eth", "ES2101"]]) {
  test(`explain ${code} prints the rule with a failing and a passing program (guarded import of this package)`, async () => {
    const io = captureIo(fixtures()[name]), exit = await main(["--lang", fixtures()[name], "explain", code], io)
    const out = io.out.join("")
    assert.equal(exit, 0, io.err.join(""))
    assert.match(out, /\nFails:\n {2}\S/)
    assert.match(out, /\nPasses:\n {2}\S/)
    assert.ok(out.indexOf("Fails:") < out.indexOf("Passes:"))
  })
}
