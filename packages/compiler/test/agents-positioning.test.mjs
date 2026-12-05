import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { init } from "../agents.mjs"

// `vibelang agents init` writes this sentence into a project's AGENTS.md, where
// every coding agent in that project reads it first.
test("init describes Vibe as vibing your own language on TypeScript and keeps Effect as the runtime", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-agents-positioning-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  const log = console.log
  console.log = () => {}
  try { assert.equal(init(root), 0) } finally { console.log = log }
  const text = readFileSync(join(root, "AGENTS.md"), "utf8")
  const opening = text.split("\n").find(line => line.startsWith("`.vibe`"))
  assert.equal(opening, "`.vibe` and `.vibex` files are Vibe (VibeLang): vibe your own language on TypeScript, compiled to JavaScript that runs on Effect. Load the `vibelang` skill (`.agents/skills/vibelang/SKILL.md`) before you write or review one.")
  assert.doesNotMatch(text, /Effect programs in TypeScript syntax|Effect,? as a language/)
})
