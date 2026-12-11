import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const read = (path) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)))
test("Vibe files use TypeScript highlighting and activate the workspace language server", () => {
  const manifest = read("package.json")
  const language = manifest.contributes.languages.find((l) => l.extensions.includes(".vibe"))
  assert.ok(manifest.activationEvents.includes("onLanguage:" + language.id))
  assert.ok(manifest.activationEvents.includes("workspaceContains:**/vibe.config.json"))
  const grammar = manifest.contributes.grammars.find((g) => g.language === language.id)
  assert.deepEqual(read(grammar.path).patterns, [{ include: "source.ts" }])
  assert.ok(read(language.configuration).brackets.length)
})

test("ordinary TypeScript uses the same TextMate tokens in Vibe documents", async () => {
  const { createHighlighter } = await import("shiki")
  const grammar = read("syntaxes/VibeLang.tmLanguage.json")
  const theme = "dark-plus"
  const highlighter = await createHighlighter({
    themes: [theme],
    langs: ["typescript", { ...grammar, name: "vibe" }]
  })
  try {
    const source = "export const effect: number = 42\nfunction workflow(task: string) { return task }"
    const tokens = (lang) =>
      highlighter
        .codeToTokensBase(source, { lang, theme, includeExplanation: true })
        .map((line) => line.map((t) => [t.content, t.color, t.explanation[0].scopes.at(-1)?.scopeName]))
    assert.deepEqual(tokens("vibe"), tokens("typescript"))
  } finally {
    highlighter.dispose()
  }
})
