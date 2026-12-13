// Unopened dependencies are read by the compiler from their siblings on disk.
import assert from "node:assert/strict"
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadExtensions, loadLanguage, materialize } from "vibelang-lang-cli"
import { ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { startClient } from "./fixtures/lsp/client.mjs"

test("an unopened import follows a changed definition and recovers its missing map", async (t) => {
  const main = "main.tweet", lib = "voices.tweet"
  const project = scratchProject({ from: tweetFixture(), files: {
    [main]: 'import { Will as Author } from "./voices.tweet.vibe"\nthought Idea "ok"\ntweet Post from Idea { voice Author }\n',
    [lib]: 'voice Will { about "x" }\n',
  } })
  t.after(() => project.cleanup())
  const definition = join(project.root, "language.ts"), out = join(project.root, lib + ".vibe")
  const loaded = await loadLanguage({ cwd: project.root })
  await materialize(loaded, [lib])
  assert.match(readFileSync(out, "utf8"), /export const Will/)
  writeFileSync(definition, readFileSync(definition, "utf8").replace("exportAll: true", "exportAll: false"))
  const client = startClient(project.root)
  try {
    await client.initialize()
    const text = client.open(main)
    await client.published(main)
    assert.doesNotMatch(readFileSync(out, "utf8"), /export const Will/)
    unlinkSync(out + ".map")
    client.notify("textDocument/didChange", { textDocument: { uri: client.uri(main), version: 2 }, contentChanges: [{ text }] })
    await client.published(main, 2)
    assert.ok(existsSync(out + ".map"))
  } finally {
    await client.close()
  }
})

test("a loader dependency refreshes an unopened import with unchanged source", async (t) => {
  const abi = (name) => JSON.stringify([{ type: "function", name, inputs: [], outputs: [], stateMutability: "view" }])
  const project = scratchProject({ from: ethFixture(), files: {
    "main.eth": 'import { Erc } from "./lib.eth.vibe"\n',
    "lib.eth": 'abi Erc from "./erc.json"\n',
    "erc.json": abi("firstCall"),
  } })
  t.after(() => project.cleanup())
  const out = join(project.root, "lib.eth.vibe")
  await materialize(await loadLanguage({ cwd: project.root }), ["lib.eth"], { extensions: await loadExtensions(project.root) })
  assert.match(readFileSync(out, "utf8"), /firstCall/)
  writeFileSync(join(project.root, "erc.json"), abi("secondCall"))
  const client = startClient(project.root)
  try {
    await client.initialize()
    client.open("main.eth")
    await client.published("main.eth")
    assert.match(readFileSync(out, "utf8"), /secondCall/)
  } finally {
    await client.close()
  }
})
