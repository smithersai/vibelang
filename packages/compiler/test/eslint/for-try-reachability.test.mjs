import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import fc from "fast-check"
import { Linter } from "eslint"
import vibelang from "../../eslint.mjs"

function lint(source, rules = { "no-unreachable": "error" }) {
  return new Linter().verify(source, [{
    files: ["**/*.vibe"], languageOptions: { parser: vibelang }, rules,
  }], { filename: "for-try.vibe" })
}

const toolingRule = "linters, Knip, bundlers and test runners read `.vibe`"

test("for try reachability oracle quotes the tooling specification", () => {
  assert.ok(readFileSync(new URL("../../../../docs/design/src/007-tooling.md", import.meta.url), "utf8").includes(toolingRule))
})

test("for try head bindings and following statements are reachable", () => {
  for (const binding of ["const n", "let n", "const { n }", "const [n]"]) {
    for (const iterable of ["items", "try make()", "items(() => n)"]) {
      for (const context of ["effect function f() { BODY }", "export const f = effect { BODY }"]) {
        const source = context.replace("BODY", `for try (${binding} of ${iterable}) { use(n) } after();`)
        assert.deepEqual(lint(source), [], source)
      }
    }
  }
})

test("a native loop over a do expression keeps its head binding reachable", () => {
  const source = "effect function f() { for (const n of do { const made = try make(); made }) { use(n) } after(); }"
  assert.deepEqual(lint(source), [], source)
})

test("for try projection preserves written unreachable statements", () => {
  for (const source of [
    "effect function f() { for try (const n of items) { if (n) { continue; missing(); } use(n) } after(); }",
    "effect function f() { for try (const n of items) { use(n) } return; missing(); }",
  ]) {
    const messages = lint(source)
    assert.equal(messages.length, 1, JSON.stringify(messages) + "\n" + source)
    assert.equal(messages[0].ruleId, "no-unreachable")
    assert.equal(messages[0].column, source.indexOf("missing()") + 1)
  }
})

test("for try iterable closures read the head binding, and the binding is used", () => {
  const source = "effect function f(items, use) { for try (const n of items(() => n)) { use(n) } } f([], x => x)"
  assert.deepEqual(lint(source, { "no-unused-vars": "error", "no-undef": "error" }), [])
})

test("property: a for try loop never invents unreachable code", () => {
  fc.assert(fc.property(
    fc.constantFrom("const n", "let n", "const {n}", "const [n]", "let {x: n = 1}", "const [n, ...rest]"),
    fc.constantFrom("items", "try make()", "items(() => n)", "(try make()).stream"),
    fc.constantFrom(" ", "\n", "/* gap */"),
    fc.constantFrom("{ use(n) }", "use(n);", "{ for try (const m of inner(n)) { use(m) } }"),
    fc.boolean(),
    (binding, iterable, gap, body, dead) => {
      const tail = dead ? "return; missing();" : "after();"
      const source = `export const f = effect { for${gap}try (${binding} of ${iterable}) ${body} ${tail} }`
      const messages = lint(source)
      assert.equal(messages.length, dead ? 1 : 0, JSON.stringify(messages) + "\n" + source)
      if (dead) {
        assert.equal(messages[0].ruleId, "no-unreachable")
        assert.equal(messages[0].column, source.slice(source.lastIndexOf("\n") + 1).indexOf("missing()") + 1)
      }
    }
  ), { seed: 1906, numRuns: 240 })
})
