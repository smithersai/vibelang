// larkGrammar (design 10.6, D11): llguidance header, keyword subtraction, quote styles, comments, profiles, scope,
// exact groups and the manifest; code-bearing forms as islands and hook forms left out (5.6).
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { compileDefinition } from "vibelang-lang"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { kitVerdict, larkGrammar, reservedWords } from "vibelang-lang-grammar"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const tweet = compileDefinition(readDefinition(join(tweetFixture(), "language.lang")))
const eth = compileDefinition(readDefinition(join(ethFixture(), "language.lang")))
const rule = (text, name) => text.split("\n").find((l) => l.startsWith(`${name}:`))

test("the grammar opens with the llguidance header and is deterministic", () => {
  const a = larkGrammar(tweet), b = larkGrammar(tweet)
  assert.equal(a.text, b.text)
  assert.equal(a.text.split("\n")[0], "%llguidance {}")
  assert.equal(a.manifest.bytes, Buffer.byteLength(a.text))
  assert.equal(a.manifest.language, "tweet-fixture")
  assert.equal(a.manifest.hash, tweet.hash)
  assert.equal(a.manifest.profile, "forms")
})

test("NAME subtracts every form keyword and header word, in llguidance's & ~ form", () => {
  const { text } = larkGrammar(tweet)
  assert.deepEqual(reservedWords(tweet), ["export", "from", "rubric", "schedule", "thought", "thread", "tweet", "voice"])
  assert.equal(rule(text, "NAME"), "NAME: /[A-Za-z_$][A-Za-z0-9_$]*/ & ~/(schedule|thought|export|rubric|thread|tweet|voice|from)/")
  assert.match(rule(text, "tweet"), /\("thread" \| "tweet"\) _WS NAME/)
})

test("strings take all three quote styles, comments both styles, and word-like tokens need a separator", () => {
  const { text } = larkGrammar(tweet)
  const string = rule(text, "STRING")
  for (const q of ['/"', "/'", "/`"]) assert.ok(string.includes(q), q)
  assert.ok(string.includes("\\$+([^`\\\\${]"), "a template literal may not hold a ${ } hole")
  assert.equal(rule(text, "COMMENT"), "COMMENT: /\\/\\/[^\\n]*/ | /\\/\\*([^*]|\\*+[^*\\/])*\\*+\\//")
  assert.equal(rule(text, "tweet_max"), 'tweet_max: "max" (_r INT_P | _o INT_N)')
  assert.equal(rule(text, "voice_about"), 'voice_about: "about" _o STRING')
  assert.equal(rule(text, "voice_soundslike"), 'voice_soundslike: "sounds" _r "like" _o STRING')
  assert.equal(rule(text, "voice_never"), 'voice_never: "never" _o STRING (_o "," _o STRING)*')
  assert.equal(rule(text, "rubric_gates"), 'rubric_gates: E_DIMENSION _o ("<=" | ">=") (_o NUM_P | _o NUM_N)')
  assert.equal(rule(text, "E_FORMAT"), 'E_FORMAT: "single" | "thread" | "long"')
})

test("forms with at most exactLimit non-repeat fields get exact groups; the rest are listed", () => {
  const { text, manifest } = larkGrammar(tweet)
  assert.deepEqual(manifest.exact, ["voice", "thought", "rubric", "schedule"])
  // voice: `about` is required, so the start state has no "}" and a state after `about` does.
  assert.ok(!rule(text, "voice_b0_0").includes('"}"'))
  assert.ok(rule(text, "voice_b2_0").startsWith('voice_b2_0: _f "}"'))
  // At most once: after `handle` (bit 1) the handle statement is gone.
  assert.ok(!rule(text, "voice_b1_0").includes("voice_handle"))
  const wide = manifest.notEnforced.filter((n) => n.form === "tweet").map((n) => n.kind)
  assert.deepEqual(wide, ["at-most-once", "reference", "rule", "rule"])
  assert.deepEqual(larkGrammar(tweet, { exactLimit: 9 }).manifest.exact, ["voice", "thought", "rubric", "tweet", "schedule"])
  assert.deepEqual(larkGrammar(tweet, { exactLimit: 0 }).manifest.exact, ["rubric"])
})

test("the manifest lists rules, references, host text and integer-ness", () => {
  const { manifest } = larkGrammar(tweet)
  const details = manifest.notEnforced.map((n) => `${n.form ?? "-"} ${n.kind} ${n.detail}`)
  for (const code of ["TW2101", "TW2201", "TW2202", "TW2203"]) assert.ok(details.some((d) => d.includes(` rule ${code}`)), code)
  assert.ok(details.some((d) => d.startsWith("- host Host VibeLang")))
  assert.ok(details.some((d) => d.startsWith("- reference Declaration names")))
  assert.ok(details.some((d) => d.startsWith("tweet rule max, variants, posts")))
  for (const n of manifest.notEnforced) assert.ok(["required", "at-most-once", "reference", "rule", "host", "foreign", "hook"].includes(n.kind))
})

test("form:<id> is one declaration of that form; an unknown profile throws", () => {
  const { text, manifest } = larkGrammar(tweet, { profile: "form:voice" })
  assert.equal(manifest.profile, "form:voice")
  assert.match(text, /^start: \(_t _NL\)\* _lead voice _t \(_NL _t\)\*$/m)
  assert.ok(!text.includes("tweet_voice"))
  assert.throws(() => larkGrammar(tweet, { profile: "form:nope" }), /Unknown profile/)
})

test("scope closes the world: references become the scope's literals and unscoped types cannot be written", () => {
  const scope = { Voice: ["Will", "Terse"], Thought: ["Parking"] }
  const { text, manifest } = larkGrammar(tweet, { scope })
  assert.equal(rule(text, "R_VOICE"), 'R_VOICE: "Terse" | "Will"')
  assert.equal(rule(text, "tweet_voice"), 'tweet_voice: "voice" _r R_VOICE')
  assert.equal(rule(text, "tweet_rubric"), undefined)
  assert.equal(rule(text, "schedule_spec"), undefined)
  assert.ok(!manifest.notEnforced.some((n) => n.form && n.kind === "reference"))
  assert.equal(kitVerdict(tweet, "tweet T from Parking { voice Will }\n", { scope }).accept, true)
  assert.equal(kitVerdict(tweet, "tweet T from Parking { voice Nobody }\n", { scope }).accept, false)
})

test("code-bearing forms: islands are balanced code up to the next literal, a foreign body is listed, a hook form is left out", () => {
  const { text, manifest } = larkGrammar(eth)
  // prop <word> : <type island ending before the `=`> = <expression island>, with blanks only between the parts.
  const props = /^object_props: "prop" _WS WORD _WS\? ":" (_i\d+)_ixs "=" (_i\d+)_ixs$/.exec(rule(text, "object_props"))
  assert.ok(props && props[1] !== props[2], "a code:type part is its own island, ended by the `=` literal")
  assert.match(rule(text, `${props[1]}_x`), /"\(" _i\d+_x\? "\)"/, "brackets inside an island are balanced")
  assert.ok(/"\(" _i\d+_x\? "\)"/.test(rule(text, "query")), "code:params header parts are balanced parens")
  const kinds = Object.fromEntries(manifest.notEnforced.filter((n) => n.form).map((n) => [`${n.form}:${n.kind}`, n.detail]))
  assert.match(kinds["contract:foreign"], /artifact/)
  for (const form of ["object", "action", "query"]) assert.ok(kinds[`${form}:host`], form)
  const hooked = compileDefinition({ ...eth.definition, forms: { ...eth.definition.forms, chain: { type: "Chain", emit: { hook: "chain" }, fields: { id: { type: "int" } } } } })
  const h = larkGrammar(hooked)
  assert.ok(h.manifest.notEnforced.some((n) => n.form === "chain" && n.kind === "hook"))
  assert.equal(rule(h.text, "chain"), undefined)
  assert.ok(!rule(h.text, "decl").includes("chain"))
})
