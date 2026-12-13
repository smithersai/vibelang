// `vibe-lang check` with the ontology extension in one pipeline (design 5.4, 5.5, 9.6): the order desk reports SO2101
// and SO2102 on line 3 and a clean conformance compile; a wrong enum in its runtime is LK0507; the ontology-only
// language checks clean and a bad capability pattern is LK0203; the tweet fixture's examples stay clean. With
// LANG_KIT_ONTOLOGY_CHECK_OUT set, the shopops `check --json` output is written there for the proof.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo, tweetFixture } from "vibelang-lang-cli/testing"
import { extension } from "../src/ext.mjs"
import { fixture, ontologyProject } from "./fixtures/support.mjs"

async function vibeLang(root, argv) {
  const io = captureIo(root)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("shop.ops: SO2101 at 3:16 and SO2102 at 3:27, with the values that decided them; conformance compiles clean", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const text = await vibeLang(s.root, ["check", "shop.ops"])
    assert.equal(text.code, 1)
    assert.equal(text.out, [
      "shop.ops:3:16 - error SO2101: Only a paid or shipped order can be refunded. (`order.status` is \"pending\", set by default in order O1 at 2:7)",
      "shop.ops:3:27 - error SO2102: A refund cannot exceed the order total. (`amount` is 55; `order.total` is 40)",
      "",
    ].join("\n"))
    const json = await vibeLang(s.root, ["check", "shop.ops", "--json"])
    const r = JSON.parse(json.out)
    if (process.env.LANG_KIT_ONTOLOGY_CHECK_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_CHECK_OUT, JSON.stringify({ command: "vibe-lang check shop.ops --json", exit: json.code, text: text.out, ...r }, null, 2))
    assert.deepEqual(r.diagnostics.map((d) => [d.code, d.line, d.column, d.rule]), [["SO2101", 3, 16, "refund/SO2101"], ["SO2102", 3, 27, "refund/SO2102"]])
    // design 9.4: `related` points at the value written in another declaration, labelled with that value's own path. The
    // order's status is a default, so SO2101 has none (its text names the default); SO2102's `order.total` is O1's `40`.
    assert.equal(r.diagnostics[0].related, undefined)
    assert.deepEqual(r.diagnostics[1].related?.map((x) => [x.line, x.column, x.text]), [[2, 27, "`order.total` set here"]])
    assert.equal(r.undecided, 0)
    // The same program with the order paid and the amount within the total is clean.
    writeFileSync(join(s.root, "shop.ops"), readFileSync(join(s.root, "shop.ops"), "utf8").replace("total 40", "total 60; status paid"))
    assert.deepEqual(await vibeLang(s.root, ["check", "shop.ops"]), { code: 0, out: "", err: "" })
  } finally {
    s.cleanup()
  }
})

test("a wrong enum in the runtime is LK0507 from check", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const path = join(s.root, "src/index.vibe")
    writeFileSync(path, readFileSync(path, "utf8").replace('"shipped" | "refunded"', '"shipped" | "returned"'))
    const r = JSON.parse((await vibeLang(s.root, ["check", "shop.ops", "--json"])).out)
    // Sorted with the other diagnostics by file, line, column (design 8.1): the enum (line 10) before the field (line 17).
    assert.deepEqual(r.diagnostics.filter((d) => d.code === "LK0507").map((d) => [d.line, d.text.split("\n")[0]]), [
      [10, "Extern conformance failed for enum `OrderStatus`: the enum `OrderStatus` is \"pending\" | \"paid\" | \"shipped\" | \"refunded\" in the definition; the runtime's `OrderStatus` disagrees."],
      [17, "Extern conformance failed for form `order` field `status`: the definition implies `status: \"pending\" | \"paid\" | \"shipped\" | \"refunded\"` for `Order`; the runtime type disagrees."],
    ])
  } finally {
    s.cleanup()
  }
})

test("chatops (no forms) checks clean; a capability pattern outside the vocabulary is LK0203", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("chatops") })
  try {
    assert.deepEqual(await vibeLang(s.root, ["check"]), { code: 0, out: "", err: "" })
    const path = join(s.root, "language.ts")
    writeFileSync(path, readFileSync(path, "utf8").replace('"model:call:*"', '"model:invoke:*"'))
    const r = await vibeLang(s.root, ["check"])
    assert.equal(r.code, 1)
    assert.match(r.out, /^language\.ts:20:\d+ - error LK0203: Action `sendTurn`: "model:invoke:\*" is not a capability pattern/)
  } finally {
    s.cleanup()
  }
})

test("the tweet fixture's examples stay clean with the extension (its conformance module compiles)", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: tweetFixture() })
  try {
    assert.deepEqual(await vibeLang(s.root, ["check", "examples/shower-thought.tweet", "examples/launch-thread.tweet"]), { code: 0, out: "", err: "" })
  } finally {
    s.cleanup()
  }
})

// Feature 2 audit: `run` did not compile the conformance module, so a program ran while its definition had drifted from
// the runtime types; it now gates on the same checks as `check`.
test("run gates on the extension's checks: a runtime that drifted from the definition (LK0507) does not run", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: tweetFixture() })
  try {
    const path = join(s.root, "src/Model.vibe"), model = readFileSync(path, "utf8")
    writeFileSync(path, model.replace('export schema Format = "single" | "thread" | "long"', 'export schema Format = "single" | "thread" | "longform"'))
    const drifted = await vibeLang(s.root, ["run", "examples/shower-thought.tweet"])
    assert.equal(drifted.code, 1)
    assert.equal(drifted.out, "")
    assert.match(drifted.err, /language\.ts:\d+:\d+ - error LK0507: Extern conformance failed for enum `Format`/)
    writeFileSync(path, model)
    const ok = await vibeLang(s.root, ["run", "examples/shower-thought.tweet"])
    assert.equal(ok.code, 0, ok.err)
    assert.notEqual(ok.out, "")
  } finally {
    s.cleanup()
  }
})

// Feature 2 audit: LK0301 for an invalid tier was reported at language.ts:1:1; it is placed at the tier's value.
test("an invalid tier is LK0301 at the tier's value in language.ts", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("chatops") })
  try {
    const path = join(s.root, "language.ts")
    writeFileSync(path, readFileSync(path, "utf8").replace('tier: "compensable"', 'tier: "forever"'))
    const r = await vibeLang(s.root, ["check"])
    const line = readFileSync(path, "utf8").split("\n")[19]
    assert.equal(r.code, 2)
    assert.match(r.err, new RegExp(`^language\\.ts:20:${line.indexOf('"forever"') + 1} - error LK0301: \\$\\.ontology\\.actions\\.sendTurn\\.tier: `))
  } finally {
    s.cleanup()
  }
})

// Feature 2 audit: the third, hook-supplied strategy (D23) was exercised only by lang-code's unit tests. The hooked
// fixture's form hook lowers each `gauge` to a call of its runtime's `gauge`, which decides the definition's rules over
// the value when it is made: a rule undecided at compile time (a default from a runtime constant) is decided at run time.
// With LANG_KIT_ONTOLOGY_HOOK_OUT set, the commands and their output are written there for the proof.
test("a hook-supplied strategy end to end: hook-lowered declarations, compile-time rules, and the undecided rule decided at run time", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("hooked") })
  try {
    const runs = []
    const go = async (...argv) => {
      const r = await vibeLang(s.root, argv)
      // A run's failure is logged to stderr with a timestamp and the scratch path, so both streams are scrubbed.
      const scrub = (t) => t.replace(/\[[\d:.]+\] /g, "").replace(/\(\/[^)]*\/src\//g, "(src/")
      runs.push({ command: `vibe-lang ${argv.join(" ")}`, exit: r.code, stdout: scrub(r.out), stderr: scrub(r.err) })
      return r
    }
    const lowered = await go("compile", "--stdout", "examples/ok.gauge")
    assert.equal(lowered.code, 0, lowered.err)
    assert.match(lowered.out, /export const Boiler = __hooked\.gauge\(\{ name: "Boiler", limit: 10, reading: __hooked\.BASELINE \}\)\n\n\n$/)
    // WithinLimit reads the default BASELINE, a runtime constant: undecided at compile time, counted, and listed by
    // --strict-rules; the program runs and the constructor decides it (7 <= 10).
    const checked = await go("check", "examples/ok.gauge")
    assert.deepEqual([checked.code, checked.out], [0, ""])
    assert.match(checked.err, /^1 rule check could not be decided at compile time\./)
    const strict = await go("check", "--strict-rules", "examples/ok.gauge")
    assert.match(strict.out, /^examples\/ok\.gauge:1:7 - error LK0202: WithinLimit on `Boiler`: `reading` cannot be decided at compile time/)
    const ok = await go("run", "examples/ok.gauge")
    assert.deepEqual([ok.code, ok.out], [0, "gauge Boiler: 7 of 10\n"])
    // A reading written above the limit is False at compile time (HK2001 at the value), so it never runs.
    const over = await go("run", "cases/over.gauge")
    assert.equal(over.code, 1)
    assert.equal(over.err, "cases/over.gauge:3:11 - error HK2001: A reading is at most the limit. (`reading` is 9; `limit` is 5)\n")
    // The default reading over a limit of 5 passes the compile-time check (undecided) and is refused at run time.
    const low = await go("check", "cases/low.gauge")
    assert.equal(low.code, 0)
    const refused = await go("run", "cases/low.gauge")
    assert.equal(refused.code, 1)
    assert.match(refused.out + refused.err, /Kettle: gauge Kettle: HK2001 \(reading 7, limit 5\)/)
    if (process.env.LANG_KIT_ONTOLOGY_HOOK_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_HOOK_OUT, JSON.stringify(runs, null, 2))
  } finally {
    s.cleanup()
  }
})

test("compiler checks resolve local and aliased names in both file orders", async (t) => {
  const s = ontologyProject({ from: tweetFixture(), files: {
    "thought.tweet": 'thought Shared "ok"\n',
    "voice.tweet": 'import { Shared as Idea } from "./thought.tweet.vibe"\nvoice Shared { about "x" }\ntweet Foo from Idea { voice Shared }\n',
  } })
  t.after(() => s.cleanup())
  for (const files of [["thought.tweet", "voice.tweet"], ["voice.tweet", "thought.tweet"]]) {
    assert.deepEqual(await vibeLang(s.root, ["check", ...files]), { code: 0, out: "", err: "" })
  }
})
