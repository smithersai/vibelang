// The check hook context: the main virtual's text, its lazily parsed AST and the span map back to the source.
import assert from "node:assert/strict"
import { test } from "node:test"
import { checkFile, virtualView } from "../src/check.ts"

// Source "let x = f(1)" lowered to "const __a = 0; let x = f(1)": the prefix is synthesized, the rest verbatim.
const source = "let x = f(1)"
const prefix = "const __a = 0; "
const projection = { text: prefix + source, extension: ".ts", directives: [], diagnostics: [], supplemental: [], packs: ["p"],
  segments: [{ virtualStart: prefix.length, virtualEnd: prefix.length + source.length, originalStart: 0, originalEnd: source.length, kind: 0, features: 1048575 }] }

test("virtualView maps verbatim spans exactly and synthesized spans to their insertion point", () => {
  const view = virtualView("/app/src/main.vibe", projection)
  const call = view.text.indexOf("f(1)")
  assert.deepEqual(view.toOriginal(call, call + 4), { start: 8, end: 12, fidelity: 0 })
  assert.deepEqual(view.toOriginal(0, 5), { start: 0, end: 0, fidelity: 3 })
  assert.equal(view.ast.fileName, "/app/src/main.ts")
  assert.equal(view.ast.statements.length, 2)
  assert.equal(view.ast, view.ast, "parsed once")
})

test("checkFile hands each pack the virtual view and the host's typescript module", async () => {
  let seen
  const engine = { packs: new Map([["p", { name: "p", language: { name: "p" }, hooks: { check(ctx) {
    seen = ctx
    const call = ctx.virtual.ast.statements[1].declarationList.declarations[0].initializer
    assert.equal(call.kind, ctx.ts.SyntaxKind.CallExpression)
    const { start, end } = ctx.virtual.toOriginal(call.getStart(ctx.virtual.ast), call.end)
    return { diagnostics: [{ start, length: end - start, code: 1, messageText: "call" }] }
  } } }]]), severity: (_p, _c, _r, category) => category ?? "error" }
  const result = await checkFile({ engine, projection, fileName: "/app/src/main.vibe", originalText: source, projectFileNames: [],
    diagnostics: [], deferred: [], queryType: async () => ({ found: false }), message: (_p, _c, m) => m })
  assert.equal(seen.virtual.text, projection.text)
  assert.deepEqual(result.diagnostics, [{ messageText: "call", start: 8, length: 4, code: 1, category: "error" }])
})

test("a check diagnostic whose default category is off reports only when the project's rules turn its code on", async () => {
  const { Engine } = await import("vibelang-lang-dag")
  const composition = { root: "p", order: ["p"], languages: { p: { kit: 1, name: "p", codes: "EK", forms: {} } }, files: [] }
  const hooks = { check: () => ({ diagnostics: [{ start: 0, length: 1, code: 4905, messageText: "opt-in", category: "off" }] }) }
  const run = async rules => {
    const engine = new Engine(composition, new Map([["p", { name: "p", language: { name: "p", codes: "EK" }, hooks }]]), rules)
    return checkFile({ engine, projection, fileName: "/a.vibe", originalText: source, projectFileNames: [], diagnostics: [], deferred: [],
      queryType: async () => ({ found: false }), message: (_p, _c, m) => m })
  }
  assert.deepEqual(await run({}), {})
  assert.deepEqual((await run({ EK4905: "warning" })).diagnostics, [{ messageText: "opt-in", start: 0, length: 1, code: 4905, category: "warning" }])
})
