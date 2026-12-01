// replayProvide is a pure function of the definition: the driver's imports and layer for replay and for record.
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { COMMAND_TABLE, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { driverPath } from "../../lang-cli/src/run.mjs"
import { extension, replayProvide } from "../src/ext/replay.mjs"
import { driverDir, provideArgument } from "../src/replay/provide.mjs"

const tweet = await loadLanguage({ cwd: tweetFixture() })
const eth = await loadLanguage({ cwd: ethFixture() })

test("the replay command equals its row of the static command table, and the extension has a tests hook", () => {
  const row = COMMAND_TABLE.find((c) => c.name === "replay")
  const [command] = extension.commands
  assert.deepEqual({ name: command.name, usage: command.usage, flags: command.flags, summary: command.summary, home: command.home }, row)
  assert.equal(extension.commands.length, 1)
  assert.equal(typeof extension.tests, "function")
})

test("replay mode imports the fixture as JSON and replays every run.effects service over Test.serviceFixture", () => {
  const p = replayProvide(tweet, { fixture: "test/replay/shower-thought.replay.json", record: false, file: "examples/shower-thought.tweet" })
  assert.deepEqual(p.imports, [
    'import { Test as __rpTest } from "vibelang-runtime/experimental"',
    'import { live as __rpLive, Grok as __rp0, Poster as __rp1 } from "../../../src/index.vibe"',
    'import __rpFixture from "../../../test/replay/shower-thought.replay.json" with { type: "json" }',
  ])
  assert.equal(
    p.layer,
    "Layer.merge(__rpLive({}), Layer.mergeAll(__rpTest.replayService(__rp0), __rpTest.replayService(__rp1)).pipe(" +
      "Layer.provide(__rpTest.serviceFixture(__rpFixture as unknown as __rpTest.ServiceFixture))))",
  )
})

test("record mode records each service against the language's live layer, over one journal file", () => {
  const p = replayProvide(eth, { fixture: "test/replay/ledger.replay.json", record: true, file: "examples/ledger.eth" })
  assert.equal(p.imports[1], 'import { live as __rpLive, Ledger as __rp0, LedgerSchema as __rpSchema0 } from "../../../src/index.vibe"')
  assert.equal(p.imports[2], 'import * as __rpFs from "@effect/platform-node/NodeFileSystem"')
  assert.equal(
    p.layer,
    `Layer.merge(__rpLive({}), Layer.mergeAll(__rpTest.recordService(__rp0, { live: __rpLive({}), schema: __rpSchema0 })).pipe(` +
      `Layer.provide(__rpTest.serviceJournal(${JSON.stringify(join(eth.root, "test/replay/ledger.replay.json"))})), Layer.provide(__rpFs.layer)))`,
  )
  // A schema is passed on replay too, so bigints decode through it.
  assert.match(replayProvide(eth, { fixture: "x.replay.json", record: false }).layer, /replayService\(__rp0, \{ schema: __rpSchema0 \}\)/)
})

test("the language's run.provide argument comes from its provideOptions flags, negated where declared", () => {
  const run = tweet.language.definition.run
  assert.equal(provideArgument(run, {}), "{}")
  assert.equal(provideArgument(run, { live: true }), "{ dryRun: false }")
  assert.equal(provideArgument(run, { live: true, store: "a b.json", only: "X" }), '{ dryRun: false, storePath: "a b.json" }')
  assert.match(replayProvide(tweet, { fixture: "f.replay.json", record: true, flags: { live: true } }).layer, /^Layer\.merge\(__rpLive\(\{ dryRun: false \}\)/)
})

test("imports are relative to the directory vibe-lang run writes the driver in, at any depth", () => {
  for (const file of ["examples/a.tweet", "examples/deep/b.tweet", "c.tweet", join(tweet.root, "examples/d.tweet")]) {
    assert.equal(driverDir(tweet, file), dirname(driverPath(tweet, file)), file)
  }
  const deep = replayProvide(tweet, { fixture: "test/replay/b.replay.json", record: false, file: "examples/deep/b.tweet" })
  assert.equal(deep.imports[2], 'import __rpFixture from "../../../../test/replay/b.replay.json" with { type: "json" }')
})

test("a language with no run.effects, or a recording with no run.provide, is refused rather than generated", () => {
  const without = (run) => ({ ...tweet, language: { ...tweet.language, definition: { ...tweet.language.definition, run } } })
  assert.throws(() => replayProvide(without({ call: "runProgram" }), { fixture: "f", record: false }), /declares no run.effects/)
  assert.throws(() => replayProvide(without({ call: "runProgram", effects: ["Grok"] }), { fixture: "f", record: true }), /needs run.provide/)
  const replayOnly = replayProvide(without({ call: "runProgram", effects: ["Grok"] }), { fixture: "f.replay.json", record: false })
  assert.equal(replayOnly.layer, "Layer.mergeAll(__rpTest.replayService(__rp0)).pipe(Layer.provide(__rpTest.serviceFixture(__rpFixture as unknown as __rpTest.ServiceFixture)))")
})
