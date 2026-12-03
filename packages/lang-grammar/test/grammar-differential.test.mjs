// Grammar differential, part 2 (design feature 11), with no Python: the committed differential.json was written by
// scripts/grammar-differential.py on a machine with lark and llguidance. Here the grammar is regenerated and must
// hash to the committed sha256, and the kit's verdict on every committed input must equal the committed verdicts of
// the kit, lark and llguidance. A grammar or parser change therefore fails until part 1 is re-run and committed, and so
// does a change to the inputs script (sampler, mutator, fixture files, edge cases): the committed inputs must be the
// ones it makes today. The tweet fixture has three grammars; the eth slice's forms profile is the fourth.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { compileDefinition, sha256 } from "vibelang-lang"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { kitVerdict, larkGrammar } from "vibelang-lang-grammar"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const committed = JSON.parse(readFileSync(new URL("./cases/grammar/differential.json", import.meta.url), "utf8"))
const L = compileDefinition(readDefinition(join(tweetFixture(), "language.lang")))
const E = compileDefinition(readDefinition(join(ethFixture(), "language.lang")))
const lang = (g) => (g.language ?? committed.language) === E.name ? E : L
const grammars = [{ label: "forms", profile: committed.profile, grammarSha256: committed.grammarSha256, inputs: committed.inputs, disagreements: committed.disagreements }, ...committed.profiles]

test("the committed differential ran both engines, on inputs of both verdicts, with no disagreement", () => {
  assert.equal(committed.language, L.name)
  assert.equal(committed.hash, L.hash, "the definition changed since the differential was written")
  for (const g of committed.profiles) assert.equal(g.hash, lang(g).hash, `${g.label}: the definition changed since the differential was written`)
  assert.equal(committed.larkVersion, "1.3.1")
  assert.equal(committed.llguidanceVersion, "1.3.0")
  assert.deepEqual(grammars.map((g) => `${g.language ?? committed.language} ${g.label}`), ["tweet-fixture forms", "tweet-fixture form:voice", "tweet-fixture forms+scope", "eth-slice eth:forms"])
  for (const g of grammars) {
    assert.ok(g.inputs.length > 0, `${g.label} has inputs`)
    assert.ok(g.inputs.some((i) => i.kit === "accept") && g.inputs.some((i) => i.kit === "reject"), `${g.label} has both verdicts`)
    assert.deepEqual(g.disagreements, [], g.label)
  }
  assert.ok(committed.inputs.length >= 200)
  for (const g of [committed, grammars[3]]) for (const origin of ["sampleProgram", "mutateProgram", "byte mutant", "hand-written edge case"]) assert.ok(g.inputs.some((i) => i.origin === origin), origin)
})

test("the committed inputs are the ones the inputs script makes today", () => {
  const script = fileURLToPath(new URL("./fixtures/grammar/inputs.mjs", import.meta.url))
  const r = spawnSync(process.execPath, [script], { encoding: "utf8", maxBuffer: 1 << 28 })
  assert.equal(r.status, 0, r.stderr)
  const today = JSON.parse(r.stdout).profiles
  assert.deepEqual(today.map((p) => p.label), grammars.map((g) => g.label))
  for (const [i, p] of today.entries()) {
    assert.equal(p.grammarSha256, grammars[i].grammarSha256, `${p.label}: grammar`)
    assert.deepEqual(p.inputs.map((x) => [x.id, x.source, x.kit]), grammars[i].inputs.map((x) => [x.id, x.source, x.kit]), `${p.label}: inputs; re-run scripts/grammar-differential.py --write`)
  }
})

test("each regenerated grammar hashes to the committed sha256", () => {
  for (const g of grammars) {
    const scoped = committed.profiles.find((p) => p.label === g.label)?.scope
    const { text, manifest } = larkGrammar(lang(g), { profile: g.profile, ...(scoped && { scope: scoped }) })
    assert.equal(sha256(text), g.grammarSha256, `${g.label}: the grammar changed; re-run scripts/grammar-differential.py --write`)
    if (g.label === "forms") (assert.equal(manifest.bytes, committed.grammarBytes), assert.deepEqual(manifest.exact, committed.exact))
  }
})

test("the kit's verdict on every committed input equals the committed kit, lark and llguidance verdicts", () => {
  let n = 0
  for (const g of grammars) {
    const scope = committed.profiles.find((p) => p.label === g.label)?.scope
    for (const input of g.inputs) {
      const v = kitVerdict(lang(g), input.source, { profile: g.profile, ...(scope && { scope }) })
      const kit = v.accept ? "accept" : "reject"
      assert.equal(kit, input.kit, `${g.label} ${input.id}: kit verdict changed (${v.reasons.join("; ")})`)
      assert.equal(input.lark, kit, `${g.label} ${input.id}: lark`)
      assert.equal(input.llguidance, kit, `${g.label} ${input.id}: llguidance`)
      if (kit === "reject") assert.ok(Number.isInteger(input.firstRejectedByte) && input.firstRejectedByte <= Buffer.byteLength(input.source), `${g.label} ${input.id}: first rejected byte`)
      n++
    }
  }
  assert.ok(n >= 600)
})

test("the fixture's own examples are in the forms profile, and the host-text example is outside it", () => {
  const verdict = (id) => committed.inputs.find((i) => i.id === id)
  assert.equal(verdict("examples-shower-thought").kit, "accept")
  assert.equal(verdict("examples-launch-thread").kit, "accept")
  assert.equal(verdict("examples-with-main").kit, "reject")
  assert.match(verdict("examples-with-main").kitReasons.join(" "), /host text/)
})

test("the eth slice's inputs: its examples, code islands both ways, and the bodies the parser requires", () => {
  const eth = grammars[3], verdict = (id) => eth.inputs.find((i) => i.id === id)
  assert.equal(verdict("examples-ledger").kit, "accept")
  assert.match(verdict("examples-units").kitReasons.join(" "), /host text/, "units.eth has host code, outside the forms profile")
  for (const id of ["query-no-body", "action-no-body"]) assert.match(verdict(`edge-${id}`).kitReasons.join(" "), /LK0007/, id)
  for (const id of ["bare-string-statement", "bare-number-statement"]) assert.match(verdict(`edge-${id}`).kitReasons.join(" "), /LK0101/, id)
  for (const id of ["require-without-else", "nested-require-without-else", "require-in-arrow-body", "require-stray-token"]) assert.match(verdict(`edge-${id}`).kitReasons.join(" "), /LK0103/, id)
  for (const id of ["template-hole", "regex-with-brace", "generic-type-commas", "function-type", "vyper-hash-comment", "require-dot-else", "keyword-regex"]) assert.equal(verdict(`edge-${id}`).kit, "accept", id)
  for (const id of ["unclosed-string", "paren-then-slash", "regex-star-then-slash", "vyper-empty-string"]) assert.match(verdict(`edge-${id}`).kitReasons.join(" "), /outside the grammar's islands/, id)
  for (const id of ["statement-starts-with-division", "statement-starts-with-regex-like-division", "statement-starts-with-divide-assign", "statement-division-after-line-comment", "statement-division-after-block-comment", "action-statement-starts-with-division", "braces-statement-starts-with-division", "arrow-body-statement-starts-with-division", "division-after-require-statement", "regex-then-slash", "regex-then-regex"]) assert.match(verdict(`edge-${id}`).kitReasons.join(" "), /outside the grammar's islands/, id)
  for (const id of ["comment-then-division-on-next-line", "paren-division-on-next-line", "template-hole-division-on-next-line", "require-braces-division-on-next-line", "semicolon-then-regex", "contract-division-on-next-line", "regex-blank-division"]) assert.equal(verdict(`edge-${id}`).kit, "accept", id)
  assert.ok(eth.inputs.filter((i) => i.origin === "byte mutant").length >= 100)
})
