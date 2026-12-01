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
    assert.deepEqual(r.diagnostics.filter((d) => d.code === "LK0507").map((d) => d.text.split("\n")[0]), [
      "Extern conformance failed for form `order` field `status`: the definition implies `status: \"pending\" | \"paid\" | \"shipped\" | \"refunded\"` for `Order`; the runtime type disagrees.",
      "Extern conformance failed for enum `OrderStatus`: the enum `OrderStatus` is \"pending\" | \"paid\" | \"shipped\" | \"refunded\" in the definition; the runtime's `OrderStatus` disagrees.",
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
