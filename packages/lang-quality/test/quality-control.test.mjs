// The fuzzer control (feature 12): the `structure` fuzzer finds the brace-in-string and comment-context defects in
// lowerers that have them. First an in-test lowerer with no masking (always available), then fucorytweetlang's
// hand-written lowerer when its repository is present (read only).
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition } from "vibelang-lang"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { fuzzLowerer, HISTORICAL, runControl, tweetRepo } from "./fixtures/control.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const L = compileDefinition(readDefinition(`${tweetFixture()}/language.lang`))

/** A lowerer that finds headers at line start and counts braces with no masking at all, as many hand-written ones did. */
function naive(text) {
  const declarations = []
  let depth = 0
  text.split("\n").forEach((line, i) => {
    const m = depth === 0 && /^(voice|thought|rubric|tweet|thread|schedule)\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (m) declarations.push({ name: m[2], line: i + 1 })
    for (const c of line) depth = Math.max(0, depth + (c === "{") - (c === "}"))
  })
  return { declarations }
}

test("a lowerer without masking is caught: brace-in-string and comment-context both found", async () => {
  const r = await fuzzLowerer(L, naive, { id: "naive", seed: 1, executions: 2000, store: false })
  const found = r.findings.map((f) => f.signature)
  assert.ok(found.includes("PropertyError:BraceInString"), found.join(", "))
  assert.ok(found.includes("PropertyError:CommentContext"), found.join(", "))
})

const repo = tweetRepo()
test(`fucorytweetlang's lowerer (${repo.shown}): the pre-hardening source rediscovers both defects`, { skip: !repo.exists && `no repository at ${repo.shown}` }, () => {
  const r = runControl(`git:${HISTORICAL}`, { seed: 1, executions: 3000 })
  assert.equal(r.error, undefined, r.error)
  assert.ok(r.rediscovered.includes("brace-in-string") && r.rediscovered.includes("comment-context"), JSON.stringify(r.rediscovered))
})

test(`fucorytweetlang's lowerer (${repo.shown}): dist/compiler/Lower.js as built still has a comment-context defect`, { skip: !repo.exists && `no repository at ${repo.shown}` }, () => {
  const r = runControl("dist", { seed: 1, executions: 3000 })
  assert.equal(r.error, undefined, r.error)
  assert.ok(r.rediscovered.includes("comment-context"), JSON.stringify(r.findings?.map((f) => f.signature)))
})
