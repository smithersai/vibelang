// The eth slice (acceptance test 14): the definition validates, the runtime compiles, code-bearing declarations are
// LK0309 without vibelang-lang-code (the core lowerer alone) and lowered with it (reconcile-1: the plug-in is
// installed), and the committed reference matches eth-lang's lowerer.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { lower } from "vibelang-lang"
import { check, loadLanguage } from "../src/index.mjs"
import { ethFixture, scratchProject } from "./support/testing.mjs"

const eth = scratchProject({ from: ethFixture() })
after(() => eth.cleanup())
const reference = join(ethFixture(), "reference")
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))

test("the slice's definition validates and loads its hooks module", async () => {
  const loaded = await loadLanguage({ cwd: eth.root })
  assert.equal(loaded.language.name, "eth-slice")
  assert.equal(typeof loaded.hooks.literals.checksum, "function")
  assert.deepEqual(loaded.hooks.literals.checksum("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"), {})
  assert.match(loaded.hooks.literals.checksum("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49").error, /not a valid checksummed address/)
  assert.deepEqual(loaded.hooks.loaders.solidity({ text: "x // scripted-error: 3:5 boom" }).diagnostics.map((d) => [d.line, d.column, d.text]), [[3, 5, "boom"]])
})

test("the runtime compiles with the published compiler under a host-only program", async () => {
  const loaded = await loadLanguage({ cwd: eth.root })
  // vibelang-lang-code is installed (install.sh links it), so the slice's rewriters run and nothing is reported.
  const r = await check(loaded, { files: ["cases/host-ledger.eth"] })
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics))
  assert.deepEqual(r.diagnostics.map((d) => [d.code, d.category]), [])
  // Without the plug-in (the core lowerer alone) the same file gets the one rewrites-not-applied warning.
  const core = lower(loaded.language, readFileSync(join(eth.root, "cases/host-ledger.eth"), "utf8"), { file: "cases/host-ledger.eth" })
  assert.deepEqual(core.diagnostics.map((d) => [d.code, d.category]), [["LK0309", "warning"]])
})

test("every code-bearing declaration of the slice's examples is LK0309 without the plug-in, and lowers to blank lines", async () => {
  const loaded = await loadLanguage({ cwd: eth.root })
  const core = lower(loaded.language, readFileSync(join(eth.root, "examples/ledger.eth"), "utf8"), { file: "examples/ledger.eth" })
  assert.deepEqual(core.diagnostics.filter((d) => d.category === "error").map((d) => `${d.code} ${d.line}`), ["LK0309 4", "LK0309 13", "LK0309 18", "LK0309 25", "LK0309 32", "LK0309 38"])
  for (const d of core.declarations) assert.equal(core.code.slice(d.lowered.start, d.lowered.end).trim(), "")
  // With the plug-in installed, `check` lowers every one of them, and none is blank.
  const r = await check(loaded, { files: ["examples/ledger.eth"], typecheck: false })
  assert.deepEqual(r.diagnostics.filter((d) => d.category === "error").map((d) => `${d.code} ${d.line}`), [])
  const lowered = Object.values(r.lowered)[0]
  assert.equal(lowered.declarations.length, 6)
  for (const d of lowered.declarations) assert.notEqual(lowered.code.slice(d.lowered.start, d.lowered.end).trim(), "", d.name)
})

test("the committed reference holds eth-lang's inputs and outputs, with sha256s that match", () => {
  const meta = JSON.parse(readFileSync(join(reference, "reference.json"), "utf8"))
  assert.equal(meta.repository, "evmts/eth-lang")
  assert.match(meta.commit, /^[0-9a-f]{40}$/)
  assert.ok(Object.keys(meta.inputs).length >= 20)
  for (const [path, digest] of Object.entries(meta.inputs)) assert.equal(createHash("sha256").update(readFileSync(join(reference, path))).digest("hex"), digest, path)
  for (const name of ["counter", "ontology", "vault", "mainnet", "workflow"]) assert.ok(existsSync(join(reference, `${name}.lowered.vibe`)), name)
  const ontology = JSON.parse(readFileSync(join(reference, "ontology.json"), "utf8"))
  assert.equal(ontology.preludeLength, 291)
  assert.deepEqual(ontology.declarations.map((d) => d.kind), ["contract", "object", "object", "action", "query"])
  const solidity = JSON.parse(readFileSync(join(reference, "bad-solidity-error.json"), "utf8"))
  assert.deepEqual(solidity.diagnostics.map((d) => [d.line, d.column, d.source]), [[4, 5, "solidity"]])
  assert.ok(existsSync(join(reference, "LICENSE")))
})

test("compare mode finds no drift against eth-lang's built lowerer", (t) => {
  const r = spawnSync(process.execPath, [join(repoRoot, "scripts/lang-kit/eth-reference.mjs")], { encoding: "utf8" })
  if (r.status === 3) return t.skip(`eth-lang is not available here: ${r.stderr.trim()}`)
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /no drift/)
})
