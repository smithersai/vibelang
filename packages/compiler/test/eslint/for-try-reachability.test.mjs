import assert from "node:assert/strict"
import { test } from "node:test"
import { Linter } from "eslint"
import vibelang from "../../eslint.mjs"

function lint(source, rules = { "no-unreachable": "error" }) {
  return new Linter().verify(source, [{
    files: ["**/*.vibe"], languageOptions: { parser: vibelang }, rules,
  }], { filename: "for-try.vibe" })
}

test("for try loop head bindings and following statements are reachable", () => {
  for (const binding of ["const x", "let x", "const { x }", "const [x]"]) {
    for (const context of [
      "effect function f(stream: any, use: any, after: any) { BODY }",
      "export const f = (stream: any, use: any, after: any) => effect { BODY }",
    ]) {
      const source = context.replace("BODY", `for try (${binding} of stream) { use(x) } after();`)
      assert.deepEqual(
        lint(source, { "no-unreachable": "error", "no-unused-labels": "error", "no-labels": "error" }),
        [],
        source
      )
    }
  }
})

test("for try loops remain clean under no-unused-vars, no-undef, and no-unreachable", () => {
  const source = [
    "export effect function run(stream: any, handle: any) {",
    "  let count = 0",
    "  for try (const event of stream) {",
    "    if (event === null) continue",
    "    handle(event)",
    "    count++",
    "  }",
    "  return count",
    "}",
    ""
  ].join("\n")
  assert.deepEqual(
    lint(source, { "no-unreachable": "error", "no-unused-vars": "error", "no-undef": "error" }),
    [],
    source
  )
})

test("for try projection preserves real written unreachable statements", () => {
  for (const source of [
    "effect function f(stream: any) { for try (const x of stream) { if (x) { continue; missing(); } use(x) } after(); }",
    "effect function f(stream: any) { for try (const x of stream) { use(x) } return; missing(); }",
  ]) {
    const messages = lint(source)
    assert.equal(messages.length, 1, JSON.stringify(messages) + "\n" + source)
    assert.equal(messages[0].ruleId, "no-unreachable")
    assert.equal(messages[0].column, source.indexOf("missing()") + 1)
  }
})
