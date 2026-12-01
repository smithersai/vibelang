// The plug-in seam of the lowerer as code-forms extended it (design 10.1): `rewrite` receives the literal hooks,
// the program and the offset of each host run, `emit` receives exportAll, and a plug-in's segments and line
// breaks are taken as they are.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition } from "../../lang/src/definition.mjs"
import { lower } from "../src/lower.mjs"
import { toSource } from "../src/map.mjs"

const L = compileDefinition({
  kit: 1, name: "seam", extension: ".sm", runtime: { module: "seam" },
  rewrite: { literals: [{ kind: "match", id: "two", match: "two", as: "2" }] },
  forms: { box: { type: "Box", emit: { call: "box" }, fields: { size: { type: "int" } } } },
})

function recorder() {
  const seen = { rewrite: [], emit: [] }
  const plugin = {
    id: "recorder",
    rewrite(input) {
      seen.rewrite.push({ text: input.text, line: input.line, offset: input.offset, hooks: input.hooks, program: !!input.program })
      return { text: input.text.replaceAll("two", "2  "), segments: [[0, input.text.length, 0, input.text.length, 0]], diagnostics: [] }
    },
    emit(input) {
      seen.emit.push({ name: input.declaration.name, exportAll: input.exportAll, namespace: input.namespace, hooks: input.hooks })
      return { text: `const ${input.declaration.name} = 1`, segments: [[6, 6 + input.declaration.name.length, input.declaration.nameSpan.start, input.declaration.nameSpan.end, 1]] }
    },
  }
  return { seen, plugin }
}

test("rewrite gets every host run with its line, its offset in the source, the program and the hooks", () => {
  const { seen, plugin } = recorder(), hooks = { literals: {} }
  const source = "const a = two\nbox B { size 1 }\nconst c = two\n"
  const l = lower(L, source, { plugins: [plugin], hooks })
  assert.deepEqual(seen.rewrite.map(({ text, line, offset }) => [text, line, offset]), [["const a = two\n", 1, 0], ["\nconst c = two\n", 2, 30]])
  assert.ok(seen.rewrite.every((r) => r.hooks === hooks && r.program))
  assert.equal(l.code.slice(l.preludeLength), "const a = 2  \nconst B = 1\nconst c = 2  \n")
})

test("emit gets exportAll as LowerOptions or the definition sets it, and the namespace", () => {
  for (const [options, want] of [[{}, true], [{ exportAll: false }, false]]) {
    const { seen, plugin } = recorder()
    lower(L, "box B { size 1 }\n", { plugins: [plugin], ...options })
    assert.deepEqual(seen.emit.map((e) => [e.name, e.exportAll, e.namespace]), [["B", want, "__seam"]])
  }
})

test("a plug-in's segments map positions back, behind the prelude on line 1", () => {
  const { plugin } = recorder()
  const l = lower(L, "box B { size 1 }\n", { plugins: [plugin] })
  const at = l.code.indexOf("B = 1")
  assert.deepEqual(toSource(l, at), { line: 1, column: 5, offset: 4, exact: true })
  assert.ok(l.preludeLength > 0)
})
