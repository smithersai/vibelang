// The `vibelang` registry field (feature 13) and the diagnostic formatter (design 8).
import assert from "node:assert/strict"
import { test } from "node:test"
import { formatDiagnostic, sortDiagnostics, validateRegistryField } from "../src/index.mjs"

const field = { kit: 1, name: "tweet-fixture", extension: ".tweet", definition: "language.ts", language: "generated/language.json", hash: "a".repeat(64), compiler: "0.0.15" }

test("a minimal field and a full field are valid", () => {
  assert.deepEqual(validateRegistryField(field).errors, [])
  const full = { ...field, skill: "generated/skills/x/SKILL.md", grammar: { lark: "generated/x.lark", treeSitter: "generated/tree-sitter", textmate: "generated/syntaxes/x.tmLanguage.json" }, explainer: "generated/explainer.html", playground: "https://example.com/play", mcp: { command: "x mcp --stdio", url: "https://example.com/mcp" }, health: "generated/health.json" }
  assert.deepEqual(validateRegistryField(full).errors, [])
})

test("invalid fields are rejected with a reason per problem", () => {
  assert.ok(validateRegistryField(null).errors.length)
  assert.ok(validateRegistryField({ ...field, kit: 2 }).errors.some((e) => e.includes("kit")))
  assert.ok(validateRegistryField({ ...field, hash: "x" }).errors.some((e) => e.includes("hash")))
  assert.ok(validateRegistryField({ ...field, skill: "/abs/SKILL.md" }).errors.some((e) => e.includes("skill")))
  assert.ok(validateRegistryField({ ...field, skill: "../up/SKILL.md" }).errors.some((e) => e.includes("skill")))
  assert.ok(validateRegistryField({ ...field, explainer: "https://x/e.html" }).errors.some((e) => e.includes("explainer")))
  assert.ok(validateRegistryField({ ...field, extra: 1 }).errors.some((e) => e.includes("extra")))
})

test("formatDiagnostic: default form with advice lines, and the terse form's first sentence", () => {
  const d = { file: "a.tweet", line: 3, column: 5, category: "error", code: "LK0101", text: "`voice` has no `x`. Valid keys: `about`.\nadvice line", origin: "kit" }
  assert.equal(formatDiagnostic(d), "a.tweet:3:5 - error LK0101: `voice` has no `x`. Valid keys: `about`.\n  advice line")
  assert.equal(formatDiagnostic(d, "terse"), "a.tweet:3:5 LK0101 `voice` has no `x`.")
})

test("sortDiagnostics orders by file, line, column, code", () => {
  const ds = [["b", 1, 1, "X"], ["a", 2, 1, "X"], ["a", 1, 2, "B"], ["a", 1, 2, "A"]].map(([file, line, column, code]) => ({ file, line, column, code }))
  assert.deepEqual(sortDiagnostics(ds).map((d) => `${d.file}${d.line}${d.column}${d.code}`), ["a12A", "a12B", "a21X", "b11X"])
})
