// reconcile-2 (design 15.4): `vibe-lang build` then `build --check` on a scratch copy of each fixture with every kit
// extension installed (scratchProject links all twelve kit packages) is clean, every generator of section 12 ran,
// and the registry field carries every entry that build derives, each naming a file the same build wrote.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { validateRegistryField } from "vibelang-lang"
import { loadExtensions, loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"

const BIN = fileURLToPath(new URL("../bin/vibe-lang.mjs", import.meta.url))
const vibeLang = (cwd, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", timeout: 300_000 })
const GENERATORS = ["language", "conformance", "lark", "tree-sitter", "textmate", "editors", "skill", "explainer", "playground", "registry-field"]

for (const [lang, from] of Object.entries(fixtures())) {
  test(`${lang}: build then build --check is clean with every extension, and the registry field is fully derived`, { timeout: 600_000 }, async () => {
    const s = scratchProject({ from })
    try {
      const loaded = await loadLanguage({ cwd: s.root }), name = loaded.language.name
      const extensions = await loadExtensions(s.root)
      assert.equal(extensions.length, 12, `all twelve extension modules load: ${extensions.map((e) => e.id).join(", ")}`)
      const ids = ["language", ...extensions.flatMap((e) => (e.generators ?? []).map((g) => g.id)), "registry-field"]
      assert.deepEqual([...ids].sort(), [...GENERATORS].sort(), "the generators of design section 12, each once")

      const build = vibeLang(s.root, "build")
      assert.equal(build.status, 0, build.stderr)
      const written = build.stdout.split("\n").filter((l) => l.startsWith("wrote ")).map((l) => l.slice(6))
      for (const path of written) assert.ok(existsSync(join(s.root, path)), `${path} exists`)
      const expected = [
        "generated/language.json", `generated/${name}.lark`, `generated/${name}.lark.manifest.json`, "generated/tree-sitter/grammar.js",
        `generated/syntaxes/${name}.tmLanguage.json`, "generated/editors/vscode/package.json", `generated/editors/nvim/${name}.lua`,
        "generated/editors/zed/extension.toml", `generated/skills/${name}/SKILL.md`, "generated/explainer.html", "generated/playground.html", "package.json",
      ]
      for (const path of expected) assert.ok(written.includes(path), `build wrote ${path}`)
      // The conformance generator writes only for a runtime-typed (static) ontology: the tweet fixture's extern
      // forms; the eth slice's ontology is declared in source (lazy), so it has none to check.
      assert.equal(written.includes("generated/conformance.vibe"), lang === "tweet")
      assert.ok(!written.includes("generated/health.json"), "health.json is written by health --write, not by build")

      const check = vibeLang(s.root, "build", "--check")
      assert.equal(check.status, 0, `${check.stdout}${check.stderr}`)
      assert.equal(check.stdout + check.stderr, "", "no stale file")

      const field = JSON.parse(readFileSync(join(s.root, "package.json"), "utf8")).vibelang
      assert.deepEqual(validateRegistryField(field).errors, [])
      assert.equal(field.hash, loaded.language.hash)
      const derived = {
        skill: `generated/skills/${name}/SKILL.md`,
        grammar: { lark: `generated/${name}.lark`, treeSitter: "generated/tree-sitter", textmate: `generated/syntaxes/${name}.tmLanguage.json` },
        explainer: "generated/explainer.html",
        playground: "generated/playground.html",
        mcp: { command: `${loaded.language.definition.cli?.bin ?? "vibe-lang"} mcp --stdio` },
      }
      for (const [key, value] of Object.entries(derived)) assert.deepEqual(field[key], value, `registry field ${key}`)
      for (const path of [field.skill, ...Object.values(field.grammar), field.explainer, field.playground]) assert.ok(written.some((w) => w === path || w.startsWith(`${path}/`)), `${path} comes from this build`)
      const registry = vibeLang(s.root, "registry", "--check")
      assert.equal(registry.status, 0, `${registry.stdout}${registry.stderr}`)

      // The check is real: a hand-edited registry entry makes build --check name package.json as stale and exit 1.
      const manifest = readFileSync(join(s.root, "package.json"), "utf8")
      writeFileSync(join(s.root, "package.json"), manifest.replace(/"skill": "[^"]*"/, "\"skill\": \"generated/skills/other/SKILL.md\""))
      const stale = vibeLang(s.root, "build", "--check")
      assert.equal(stale.status, 1)
      assert.match(stale.stdout + stale.stderr, /package\.json/)
    } finally {
      s.cleanup()
    }
  })
}
