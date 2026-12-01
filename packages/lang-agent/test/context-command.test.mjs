// The `context` command of vibelang-lang-agent/ext/context (design 11.2), run through the real dispatcher.
import assert from "node:assert/strict"
import { test } from "node:test"
import { COMMAND_TABLE, EXTENSION_MODULES, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, tweetFixture } from "vibelang-lang-cli/testing"
import { contextSlice } from "vibelang-lang-agent/context"
import { extension } from "vibelang-lang-agent/ext/context"

const run = async (...argv) => {
  const io = captureIo(tweetFixture())
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("the extension's command equals its COMMAND_TABLE row", () => {
  const row = COMMAND_TABLE.find((c) => c.name === "context")
  assert.equal(extension.commands.length, 1)
  const { run: _run, ...spec } = extension.commands[0]
  assert.deepEqual(spec, row)
  assert.equal(row.home, "vibelang-lang-agent")
  assert.equal(row.usage, "context --focus <Thing> [--budget <tokens>] [--json]")
  assert.ok(EXTENSION_MODULES.includes("vibelang-lang-agent/ext/context"))
})

test("context --focus TweetSpec --budget 600 prints the same slice as contextSlice", async () => {
  const r = await run("context", "--focus", "TweetSpec", "--budget", "600")
  assert.equal(r.code, 0, r.err)
  const s = await contextSlice(await loadLanguage({ cwd: tweetFixture() }), { focus: "TweetSpec", budget: 600 })
  assert.equal(r.out, s.text)
})

test("--json prints the slice with its items; the default budget is 1500", async () => {
  const r = await run("context", "--focus", "TweetSpec", "--json")
  assert.equal(r.code, 0, r.err)
  const json = JSON.parse(r.out)
  assert.equal(json.focus, "TweetSpec")
  assert.equal(json.budget, 1500)
  assert.ok(json.tokens <= 1500)
  assert.ok(json.included.some((i) => i.id === "signature:compose" && i.kind === "signature" && i.weight === 3))
  assert.deepEqual(Object.keys(json.included[0]), ["id", "kind", "weight", "tokens"])
  assert.match(json.text, /^context TweetSpec \(type\) in tweet-fixture [0-9a-f]{12}, budget 1500 tokens\n/)
})

test("usage errors exit 2: no --focus, a bad --budget, an unknown focus", async () => {
  const none = await run("context")
  assert.equal(none.code, 2)
  assert.match(none.err, /context needs --focus <Thing>/)
  const zero = await run("context", "--focus", "TweetSpec", "--budget", "0")
  assert.equal(zero.code, 2)
  assert.match(zero.err, /--budget takes a whole number/)
  const unknown = await run("context", "--focus", "Nope")
  assert.equal(unknown.code, 2)
  assert.match(unknown.err, /No type, action, rule or declaration named `Nope`/)
  assert.equal(unknown.out, "")
})

test("without the extension the command names its home package", async () => {
  const io = captureIo(tweetFixture())
  assert.equal(await main(["context", "--focus", "TweetSpec"], io, { extensions: [] }), 2)
  assert.match(io.err.join(""), /"context" needs vibelang-lang-agent\. Install it and retry\./)
})
