// Extern conformance (design 9.6): the conformance module checks each record form two ways against the runtime's own
// type and each enum against its union; the ontology module declares a schema for every object the runtime does not
// type (cyclic links as thunks). Both compile with vibelang 0.0.15. No `service` is emitted for anything (9.5).
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { compileDefinition } from "vibelang-lang"
import { loadLanguage } from "vibelang-lang-cli"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { conformanceChecks, conformanceModule, ontologyModule } from "../src/conformance.mjs"
import { capabilityDiagnostics, conformanceDiagnostics, extension } from "../src/ext.mjs"
import { fixture, ontologyProject, projectConfig, runVibe, typecheck } from "./fixtures/support.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const load = async (path) => compileDefinition(readDefinition(join(path, "language.lang")))
const tweet = await load(tweetFixture()), shop = await load(fixture("shopops")), chat = await load(fixture("chatops")), eth = await load(ethFixture())

test("the conformance module: a key-set check per record form, a two-way check per field, one per enum; none for lazy or form-less languages", () => {
  const c = conformanceChecks(tweet, { runtime: "../src/index.vibe" })
  assert.equal(c.checks.filter((x) => x.field === undefined && x.form).length, 5)
  assert.equal(c.checks.filter((x) => x.field).length, 6 + 3 + 2 + 11 + 3, "the name field and every field of the five forms")
  assert.deepEqual(c.checks.filter((x) => x.enum).map((x) => x.enum), ["Dimension", "Format", "SearchSource", "Stage"])
  assert.match(c.text, /^import type \* as __rt from "\.\.\/src\/index\.vibe"\n/)
  assert.match(c.text, /__Two<\{ never: Array<string> \}, \{ readonly never: ReadonlyArray<string> \}, Pick<__rt\.Voice, "never">>/)
  assert.match(c.text, /__Two<\{ posts\?: number \}, \{ readonly posts\?: number \}, Pick<__rt\.TweetSpec, "posts">>/)
  assert.equal(conformanceChecks(tweet, { runtime: "x", exports: ["Format"] }).checks.filter((x) => x.enum).length, 1)
  assert.equal(conformanceModule(eth, { runtime: "x" }), undefined, "the eth slice's forms are not record-shaped")
  assert.equal(conformanceModule(chat, { runtime: "x" }), undefined, "an ontology-only language has no extern form")
  for (const text of [conformanceModule(tweet, { runtime: "x" }), conformanceModule(shop, { runtime: "x" }), ontologyModule(chat)]) assert.doesNotMatch(text, /\bservice\b/)
})

test("the conformance modules of the tweet fixture and shopops compile against their runtimes", { timeout: 300_000 }, async () => {
  for (const [language, root] of [[tweet, tweetFixture()], [shop, fixture("shopops")]]) {
    const s = ontologyProject({ from: root })
    try {
      mkdirSync(join(s.root, "generated"), { recursive: true })
      writeFileSync(join(s.root, "generated/conformance.vibe"), conformanceModule(language, { runtime: "../src/index.vibe" }))
      assert.deepEqual((await typecheck(s.root, projectConfig(s.root, "tsconfig.c.json", ["generated/conformance.vibe", "src"]))).errors, [], language.name)
    } finally {
      s.cleanup()
    }
  }
})

test("LK0507 names the form, the field or the enum the runtime disagrees on, at the definition", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const loaded = await loadLanguage({ cwd: s.root })
    assert.deepEqual(await conformanceDiagnostics(loaded), [])
    const path = join(s.root, "src/index.vibe")
    writeFileSync(path, readFileSync(path, "utf8").replace(' | "refunded"', "").replace("  total: number\n", "  total: number\n  note?: string\n").replace("  email: string\n", "  email?: string\n"))
    const ds = await conformanceDiagnostics(loaded)
    assert.deepEqual(ds.map((d) => [d.code, d.file, d.line]), [["LK0507", "language.lang", 8], ["LK0507", "language.lang", 10], ["LK0507", "language.lang", 13], ["LK0507", "language.lang", 5]])
    assert.match(ds[0].text, /^Extern conformance failed for form `customer` field `email`: the definition implies `email: string` for `Customer`; the runtime type disagrees\.\nTS2322: /)
    assert.match(ds[1].text, /form `order`: the runtime type `Order` has fields the definition does not declare/)
    assert.match(ds[2].text, /form `order` field `status`/)
    assert.match(ds[3].text, /enum `OrderStatus`/)
  } finally {
    s.cleanup()
  }
})

test("the ontology module of an ontology-only language compiles; objects on a cycle use the Schema API with thunks and decode", { timeout: 300_000 }, async () => {
  const text = ontologyModule(chat)
  assert.equal(text, readFileSync(fixture("chatops/ontology.expected.vibe"), "utf8"))
  const cyclic = compileDefinition({
    ...chat.definition,
    ontology: { ...chat.definition.ontology, objects: { ...chat.definition.ontology.objects, Provider: { key: "id", fields: { ...chat.definition.ontology.objects.Provider.fields, threads: { type: "Thread", list: true } } }, Thread: { ...chat.definition.ontology.objects.Thread, fields: { ...chat.definition.ontology.objects.Thread.fields, parent: { type: "Thread" } } } } },
  })
  const cyc = ontologyModule(cyclic)
  assert.match(cyc, /parent: Schema\.optionalKey\(Schema\.suspend\(\(\): Schema\.Codec<Thread> => Thread\)\)/)
  assert.match(cyc, /export const Turn: Schema\.Codec<Turn> = Schema\.Struct/)
  assert.doesNotMatch(cyc, /\bservice\b/)
  const s = ontologyProject({ from: fixture("chatops") })
  try {
    mkdirSync(join(s.root, "generated"), { recursive: true })
    writeFileSync(join(s.root, "generated/ontology.vibe"), text)
    writeFileSync(join(s.root, "generated/cyclic.vibe"), cyc)
    writeFileSync(join(s.root, "use.vibe"), [
      'import * as NodeRuntime from "@effect/platform-node/NodeRuntime"',
      'import { Turn } from "./generated/ontology.vibe"',
      'import { Provider } from "./generated/cyclic.vibe"',
      "effect function main() {",
      '  const turn = try Schema.decodeUnknownEffect(Turn)({ id: "u1", role: "user", text: "hi", thread: { id: "t1", provider: { id: "p", model: "m" } } })',
      '  const p = try Schema.decodeUnknownEffect(Provider)({ id: "p", model: "m", threads: [{ id: "t", provider: { id: "q", model: "n" }, parent: { id: "u", provider: { id: "q", model: "n" } } }] })',
      '  const bad = Schema.decodeUnknownEffect(Turn)({ id: "u2", role: "system", text: "x", thread: { id: "t1", provider: { id: "p", model: "m" } } }) catch (e) => "rejected"',
      '  try Console.log(`${turn.thread.provider.model} ${p.threads?.[0]?.parent?.id} ${typeof bad === "string" ? bad : "accepted"}`)',
      "}",
      "NodeRuntime.runMain(main())",
      "",
    ].join("\n"))
    const project = projectConfig(s.root, "tsconfig.c.json", ["generated/ontology.vibe", "generated/cyclic.vibe", "use.vibe"])
    assert.deepEqual((await typecheck(s.root, project)).errors, [])
    const r = runVibe(s.root, project, "use.vibe")
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout, "m u rejected\n")
  } finally {
    s.cleanup()
  }
})

test("LK0203: capability and effect patterns are validated with Capability.parsePattern", async () => {
  const s = ontologyProject({ from: fixture("chatops") })
  try {
    assert.deepEqual(await capabilityDiagnostics(await loadLanguage({ cwd: s.root })), [])
    const path = join(s.root, "language.lang")
    writeFileSync(path, readFileSync(path, "utf8").replace('capabilities ["model:call:*"]', 'capabilities ["model:call:*", "model:summon:*"]; effects { reads ["fs:*"] }'))
    const ds = await capabilityDiagnostics(await loadLanguage({ cwd: s.root }))
    assert.deepEqual(ds.map((d) => [d.code, d.file, d.line]), [["LK0203", "language.lang", 26], ["LK0203", "language.lang", 26]])
    assert.match(ds[0].text, /^Action `sendTurn`: "model:summon:\*" is not a capability pattern/)
    assert.match(ds[1].text, /"fs:\*"/)
  } finally {
    s.cleanup()
  }
})

// A legacy language.ts (an object literal) still places LK0203 at the pattern itself through locateKeys.
test("LK0203 is placed at the pattern itself: comments are skipped, quoted keys and single-quoted strings are found", async () => {
  const s = ontologyProject({ from: fixture("chatops") })
  try {
    const definition = { ...readDefinition(join(s.root, "language.lang")) }
    rmSync(join(s.root, "language.lang"))
    const path = join(s.root, "language.ts")
    const text = `// sendTurn: "model:summon:*" in a comment is not the pattern\nexport default ${JSON.stringify(definition, null, 2)}\n`
      .replace('"capabilities": [\n          "model:call:*"\n        ]', "capabilities: ['model:call:*', 'model:summon:*']")
    writeFileSync(path, text)
    writeFileSync(join(s.root, "package.json"), readFileSync(join(s.root, "package.json"), "utf8").replace('"language.lang"', '"language.ts"'))
    const ds = await capabilityDiagnostics(await loadLanguage({ cwd: s.root }))
    const line = text.split("\n").findIndex((l) => l.includes("'model:summon:*'")) + 1
    assert.ok(line > 1)
    assert.deepEqual(ds.map((d) => [d.code, d.line, d.column]), [["LK0203", line, text.split("\n")[line - 1].indexOf("'model:summon:*'") + 1]])
  } finally {
    s.cleanup()
  }
})

test("an npm runtime (no runtime.dev): an enum it does not export is not checked; one it exports is, both ways", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const def = join(s.root, "language.lang")
    writeFileSync(def, readFileSync(def, "utf8").replace('runtime "shopops" dev "./src/index.vibe"', 'runtime "shoprt"'))
    const rt = join(s.root, "node_modules", "shoprt")
    mkdirSync(rt, { recursive: true })
    writeFileSync(join(rt, "package.json"), JSON.stringify({ name: "shoprt", version: "1.0.0", type: "module", types: "./index.d.ts", exports: { ".": { types: "./index.d.ts", default: "./index.js" } } }))
    writeFileSync(join(rt, "index.js"), "export {}\n")
    const types = [
      'export interface Customer { readonly name: string; readonly email: string }',
      'export interface Order { readonly name: string; readonly customer: Customer; readonly status: "pending" | "paid" | "shipped" | "refunded"; readonly total: number }',
      'export interface Refund { readonly name: string; readonly order: Order; readonly amount: number; readonly reason: string }',
    ].join("\n") + "\n"
    writeFileSync(join(rt, "index.d.ts"), types)
    const loaded = await loadLanguage({ cwd: s.root })
    assert.deepEqual(await conformanceDiagnostics(loaded), [], "no OrderStatus export: no enum check, so no LK0507")
    const generated = await extension.generators[0].generate({ loaded })
    assert.match(generated[0].content, /import type \* as __rt from "shoprt"/)
    assert.doesNotMatch(generated[0].content, /OrderStatus/, "the generator reads only sources, so it writes no enum check for an npm runtime")
    writeFileSync(join(rt, "index.d.ts"), types + 'export type OrderStatus = "pending" | "paid"\n')
    const ds = await conformanceDiagnostics(loaded)
    assert.deepEqual(ds.map((d) => [d.code, d.line]), [["LK0507", 5]])
    assert.match(ds[0].text, /enum `OrderStatus`/)
    writeFileSync(join(rt, "index.d.ts"), types + 'export type OrderStatus = "pending" | "paid" | "shipped" | "refunded"\n')
    assert.deepEqual(await conformanceDiagnostics(loaded), [])
  } finally {
    s.cleanup()
  }
})

test("the `conformance` generator writes generated/conformance.vibe and generated/ontology.vibe with the notice; build then build --check is clean", async () => {
  const { main } = await import("vibelang-lang-cli")
  const { captureIo } = await import("vibelang-lang-cli/testing")
  for (const [name, expected] of [["shopops", ["generated/conformance.vibe"]], ["chatops", ["generated/ontology.vibe"]]]) {
    const s = ontologyProject({ from: fixture(name) })
    try {
      const io = captureIo(s.root)
      assert.equal(await main(["build"], io, { extensions: [extension] }), 0, io.err.join(""))
      for (const file of expected) assert.match(readFileSync(join(s.root, file), "utf8"), /^\/\/ Generated by vibe-lang build from language\.lang \([0-9a-f]{12}\)\. Do not edit\.\n/)
      assert.equal(await main(["build", "--check"], captureIo(s.root), { extensions: [extension] }), 0)
      const generated = await extension.generators[0].generate({ loaded: await loadLanguage({ cwd: s.root }) })
      assert.deepEqual(generated.map((f) => f.path), expected)
    } finally {
      s.cleanup()
    }
  }
})
