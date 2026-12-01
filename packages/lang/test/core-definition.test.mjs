// Definition validation (design 5, 8.4 LK03xx), the JSON Schema and the compiled Language.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { canonicalJson, compileDefinition, DefinitionError, definitionJsonSchema, sha256, validateDefinition } from "../src/index.mjs"
import { eth, ethDefinition, tweet, tweetDefinition } from "./support.mjs"

test("both fixture definitions validate", () => {
  assert.deepEqual(validateDefinition(tweetDefinition).diagnostics, [])
  assert.deepEqual(validateDefinition(ethDefinition).diagnostics, [])
})

test("the compiled tweet language has six keywords over five forms, links, rules and the derived prelude", () => {
  assert.deepEqual(Object.keys(tweet.keywords), ["voice", "thought", "rubric", "tweet", "thread", "schedule"])
  assert.equal(tweet.keywords.thread, "tweet")
  assert.equal(tweet.forms.length, 5)
  assert.deepEqual(tweet.prelude, { namespace: "__tweetfixture", values: [], types: [], always: false })
  assert.equal(tweet.needsCode, false)
  assert.deepEqual(tweet.operators, [">=", "<=", ","])
  assert.deepEqual(tweet.rules.map((r) => r.id), ["FitsFormat", "publish/TW2201", "publish/TW2202", "publish/TW2203"])
  assert.ok(tweet.links.some((l) => l.from === "TweetSpec" && l.field === "voice" && l.to === "Voice" && !l.many))
  const examples = tweet.forms.find((f) => f.id === "voice").fields.find((f) => f.name === "examples")
  assert.deepEqual([examples.keys, examples.kind, examples.list, examples.repeat], [["example", "examples"], "string", true, true])
})

test("the eth slice needs vibelang-lang-code and declares its named prelude", () => {
  assert.equal(eth.needsCode, true)
  assert.deepEqual(eth.prelude, { namespace: "__eth", values: ["Eth", "Local", "Mainnet", "RequireFailed"], types: ["Address", "Hex", "Fx"], always: true })
  assert.deepEqual(eth.forms.map((f) => [f.id, f.emit]), [["contract", "call"], ["object", "object"], ["action", "action"], ["query", "block"]])
  assert.equal(eth.forms.find((f) => f.id === "query").fields.find((f) => f.name === "params").kind, "code")
})

test("every invalid definition in cases/definitions gives its expected LK03xx code and JSON path", () => {
  const dir = new URL("./cases/definitions/", import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"))
  assert.ok(files.length >= 20)
  for (const file of files) {
    const { expect, definition } = JSON.parse(readFileSync(new URL(file, dir), "utf8"))
    const { language, diagnostics } = validateDefinition(definition, { file: "language.ts" })
    assert.equal(language, undefined, file)
    assert.ok(diagnostics.some((d) => d.code === expect.code && d.text.startsWith(`${expect.path}:`)), `${file}: expected ${expect.code} at ${expect.path}, got ${JSON.stringify(diagnostics.map((d) => `${d.code} ${d.text}`))}`)
    assert.ok(diagnostics.every((d) => d.file === "language.ts" && d.origin === "kit"))
  }
})

test("validateDefinition never throws on arbitrary values; compileDefinition throws DefinitionError", () => {
  for (const value of [undefined, null, 3, "x", [], {}, { kit: 2 }, { kit: 1, forms: [] }]) assert.ok(validateDefinition(value).diagnostics.length > 0)
  assert.throws(() => compileDefinition({ kit: 1 }), DefinitionError)
})

test("the hash is sha256 of the canonical JSON, independent of key order", () => {
  const shuffled = Object.fromEntries(Object.entries(tweetDefinition).reverse())
  assert.equal(compileDefinition(shuffled).hash, tweet.hash)
  assert.equal(tweet.hash, createHash("sha256").update(canonicalJson(tweetDefinition)).digest("hex"))
  for (const text of ["", "abc", "é☃𝄞".repeat(30), "x".repeat(1000)]) assert.equal(sha256(text), createHash("sha256").update(text).digest("hex"))
})

test("the JSON Schema comes from the same shape table and describes every top-level key", () => {
  const schema = definitionJsonSchema()
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema")
  assert.deepEqual(schema.required, ["kit", "name", "extension", "runtime"])
  for (const key of Object.keys(tweetDefinition)) assert.ok(schema.properties[key], key)
  for (const key of Object.keys(ethDefinition)) assert.ok(schema.properties[key], key)
  assert.ok(schema.$defs.predicate.anyOf.length >= 16)
  assert.equal(JSON.stringify(schema).includes("\"$ref\":\"#/$defs/field\""), true)
})
