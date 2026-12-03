// The analyzer packs' check and emit hooks (packs/{effect,durable,match,brand}/src/{check,emit}.ts) over focused
// fixtures: lowered TypeScript written here (the virtual maps verbatim onto itself) and a scripted queryType.
// check-parity.mjs runs the same hooks over the acceptance cases.
import assert from "node:assert/strict"
import { test } from "node:test"
import { analyzerPacks, runChecks } from "./analyzers.mjs"

const PRELUDE = `import { $gen, $run, $try, $task, $workflow, Effect, Schema } from "vibelang-ts-mapper/prelude";\n`

/** A lowered file that maps verbatim onto itself. */
function lowered(text) {
  return { text, extension: ".ts", directives: [], diagnostics: [], supplemental: [], packs: ["effect", "durable", "match", "brand"],
    segments: [{ virtualStart: 0, virtualEnd: text.length, originalStart: 0, originalEnd: text.length, kind: 0, features: 1048575 }] }
}

async function check(text, { types, diagnostics, projectFileNames, options, rules, fileName = "/app/src/main.vibe" } = {}) {
  const result = await runChecks({ fileName, source: text, projection: lowered(text), types, diagnostics, projectFileNames, options, rules })
  return { ...result, at: d => text.slice(d.start, d.start + d.length), codes: result.diagnostics.map(d => d.code) }
}

const task = (name, body = "return 1", statics = "{}") =>
  `const ${name} = $task<(id: string) => Effect.Effect<number, never, never>>()("${name}", ${statics}, { payload: { id: Schema.String } }, function call(id: string) { return $gen(function* () { ${body} })})\n`
const workflow = (name, body) =>
  `const ${name} = $workflow("${name}", {}, { payload: { id: Schema.String } }, function call(id: string) { return $gen(function* () {\n${body}\n  })}, () => [], (): ReadonlyArray<unknown> => [])\n`

test("durable: a workflow body holds steps only, no loops, reassignments, clock reads or self-reaching calls", async () => {
  const text = PRELUDE + "let counter = 0\n" + task("Fetch") + workflow("W", [
    "const n = (yield* $run($try(Fetch(id))))",
    "const m = (yield* $run($try(Effect.succeed(1))))",
    "for (const x of [1]) {}",
    "let k = 0; k = 1",
    "const at = Date.now() + counter",
    "return (yield* $run($try(W(id))))",
  ].join("\n"))
  const { diagnostics, at } = await check(text)
  assert.deepEqual(diagnostics.map(d => [d.code, at(d)]), [
    ["DUR5504", "Effect.succeed(1)"], ["DUR5506", "for (const x of [1]) {}"], ["DUR5506", "k"], ["DUR5505", "Date.now()"], ["DUR5505", "counter"], ["DUR5507", "W(id)"],
  ])
  assert.match(diagnostics[0].messageText, /^In a workflow, try runs a durable step or wait: .* Effect\.succeed\(1\) is not one; move this work into a task\.$/)
  assert.equal(diagnostics[5].messageText, "W reaches itself through try W(…), and its plan would never end. A workflow's steps never run the workflow again.")
})

test("durable: imported tasks and workflows are known by their type; an unknown import is not refused", async () => {
  const body = ["const a = (yield* $run($try(Remote(id))))", "const b = (yield* $run($try(Other(id))))", "return a"].join("\n")
  const text = PRELUDE + `import { Remote, Other, Plain } from "./steps.js"\n` + workflow("W", body) +
    "export function outside() { return $gen(function* () { return (yield* $run($try(Remote(\"x\")))) }) }\n"
  const types = (request, at) => at === "Remote" ? { found: true, typeString: "Task<[id: string], number, never, never, DurableSchemas>" }
    : at === "Other" ? { found: true, typeString: "Workflow<[id: string], number, never>" } : undefined
  assert.deepEqual((await check(text, { types })).codes, ["DUR5502"])
  const plain = await check(text.replace("$try(Other(id))", "$try(Plain(id))"), { types: (r, at) => at === "Plain" ? { found: true, typeString: "(id: string) => Effect<number>" } : types(r, at) })
  assert.deepEqual([...plain.codes].sort(), ["DUR5502", "DUR5504"])
})

test("durable: a task that requires HttpClient declares a tier (EK5801, a warning); a retry policy is bounded (EK5509)", async () => {
  const text = PRELUDE + task("Fetch", "return 1") + task("Tiered", "return 1", `{ tier: "compensable" }`) + task("Retry", "return 1", "{ retryPolicy: { initialMs: 10 } }")
  const types = request => request.kind === "callSignatureAtOffset" ? { found: true, returnTypeString: "Effect<number, never, HttpClient | ChildProcessSpawner>" } : undefined
  const { diagnostics, at } = await check(text, { types })
  assert.deepEqual(diagnostics.map(d => [d.code, d.category, at(d)]), [
    ["DUR5801", "warning", "\"Fetch\""], ["DUR5801", "warning", "\"Retry\""], ["DUR5509", "warning", "retryPolicy"],
  ])
  assert.equal(diagnostics[0].messageText, "Task Fetch requires HttpClient and ChildProcessSpawner and declares no `tier`, so it defaults to `\"sealed\"`. Declare `static readonly tier` as `\"sealed\"`, `\"compensable\"`, or `\"irreversible\"`.")
})

test("durable: a handoff stands only as a return operand; durable waits run only in a workflow", async () => {
  const text = PRELUDE + `import { Experimental } from "vibelang-ts-mapper/prelude"\n` + workflow("W", [
    "const next = $handoff<[string]>(\"W\", id)",
    "(yield* $run($try(Experimental.Durable.sleep(\"1 second\"))))",
    "return $handoff<[string]>(\"W\", id)",
  ].join("\n")) + "export function f() { return $gen(function* () { (yield* $run($try(Experimental.Human.ask(\"q\", \"Why?\")))) }) }\n"
  const { diagnostics, at } = await check(text)
  assert.deepEqual(diagnostics.map(d => [d.code, at(d)]), [["DUR5508", "$handoff<[string]>(\"W\", id)"], ["DUR5601", "Experimental.Human.ask"]])
})

test("the analyzer packs load", async () => {
  const packs = await analyzerPacks()
  assert.equal(typeof packs.get("durable").hooks.check, "function")
})

const MATCH = `import { $noMatch } from "vibelang-ts-mapper/prelude";\n`

test("match: the subject's type at $noMatch is what no arm matched; a finite remainder is MT4701 at `match`", async () => {
  // Source "match (s) { when "a": 1; }" lowered; the virtual maps onto itself here, so the keyword is found in the text.
  const text = MATCH + `export function f(s: "a" | "b" | "c") {\n  { /* return match (s) */ void s; { if (s === "a") { return 1; } } return $noMatch(s); }\n}\n`
  const types = (request, at) => request.offset > text.lastIndexOf("$noMatch(s)") ? { found: true, typeString: "\"b\" | \"c\"" } : at === "s" ? { found: true, typeString: "\"a\" | \"b\" | \"c\"" } : undefined
  const { diagnostics, at } = await check(text, { types })
  assert.deepEqual(diagnostics.map(d => [d.code, at(d)]), [["MT4701", "match"]])
  assert.equal(diagnostics[0].messageText, "This match does not handle every case of \"a\" | \"b\" | \"c\": \"b\" | \"c\" is left. Add an arm for each case that is left, or a default arm.")
  // never, a broad remainder and an unanswered query report nothing.
  for (const left of ["never", "string", undefined]) {
    const quiet = await check(text, { types: (r, a) => r.offset > text.lastIndexOf("$noMatch(s)") ? left && { found: true, typeString: left } : types(r, a) })
    assert.deepEqual(quiet.codes, [], String(left))
  }
})

test("match: and, not, guards and user predicates cover nothing, though the host narrows on them", async () => {
  const text = MATCH + `export function f(x: boolean, flag: boolean) {\n  /* return match (x) */ { void x; { if ((x === true) && ((flag))) { return 1; } } { if (x === false) { return 0; } } return $noMatch(x); }\n}\n`
  const arm2 = text.indexOf("x === false")
  const types = (request, at) => at !== "x" ? undefined : request.offset >= text.lastIndexOf("$noMatch") ? { found: true, typeString: "never" }
    : request.offset === arm2 ? { found: true, typeString: "false" } : { found: true, typeString: "boolean" }
  const { diagnostics } = await check(text, { types })
  assert.deepEqual(diagnostics.map(d => d.messageText.split(":")[1].trim()), ["true is left. Add an arm for each case that is left, or a default arm."])
})

test("match: a host TS2345 into never on the synthesized $noMatch is replaced", async () => {
  const text = MATCH + `export function f(s: "a" | "b") { { void s; return $noMatch(s); } }\n`
  const at = text.lastIndexOf("$noMatch(s)") + 9
  const { replaced } = await check(text, { diagnostics: [{ index: 3, code: 2345, start: at, length: 1, virtualStart: at, virtualLength: 1,
    messageText: "Argument of type '\"a\"' is not assignable to parameter of type 'never'.", category: "error" }] })
  assert.deepEqual(replaced, [{ index: 3, replacement: null }])
})

test("brand: a duplicate global brand across the project (BR8305); `is` on an imported nominal brand (BR8301); a composed brand's host error is BR8306", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { join } = await import("node:path")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(join(tmpdir(), "brand-check-"))
  try {
    const other = join(dir, "other.vibe"), main = join(dir, "main.vibe")
    writeFileSync(other, "export global brand UserId = string\n")
    const text = `import { Port, Id } from "./b"\n// global brand UserId = string\nexport type P = Port & Id; const __P: Brand.Constructor<P> = Brand.all(Port.brand, Id.brand);\nexport const ok = $is(Id, 1)\n`
    const source = "export global brand UserId = string\n" + text
    const at = source.indexOf("Port.brand") + 5
    const { diagnostics, replaced } = await runChecks({ fileName: main, source, projection: lowered(source), projectFileNames: [main, other],
      types: (_r, a) => a === "Id" ? { found: true, typeString: "Constructor<Id>" } : undefined,
      diagnostics: [{ index: 0, code: 2339, start: at, length: 5, virtualStart: at, virtualLength: 5, messageText: "Property 'brand' does not exist", category: "error" }] })
    assert.deepEqual(diagnostics.filter(d => d.pack === "brand").map(d => [d.code, source.slice(d.start, d.start + d.length)]), [["BR8305", "UserId"], ["BR8301", "Id"]])
    assert.deepEqual(replaced.map(r => [r.index, r.replacement.code, r.replacement.messageText]), [[0, "BR8306", "Composed brand `P` requires brands over a common base type."]])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const EFFECT = `import { $gen, $run, $try, Effect, Layer, Schema } from "vibelang-ts-mapper/prelude";\n`
const hostAt = (text, needle, code, messageText, index = 0, nth = 0) => {
  let at = -1
  for (let i = 0; i <= nth; i++) at = text.indexOf(needle, at + 1)
  return { index, code, start: at, length: needle.length, virtualStart: at, virtualLength: needle.length, messageText, category: "error" }
}

test("effect: host errors the helpers draw become EK0102 (await), EK0202 (a jump out of an effect block) and EK0502 (try on a non-Effect)", async () => {
  const text = EFFECT + [
    "export function f(xs: number[]) { return $gen(function* () {",
    "  const a = await g()",
    "  for (const x of xs) { const b = $gen(function* () { if (x > 1) break; return x }) }",
    "  return (yield* $run($try(input)))",
    "}) }",
  ].join("\n")
  const diagnostics = [hostAt(text, "await", 1308, "'await' expressions are only allowed within async functions", 0),
    hostAt(text, "await", 2311, "Cannot find name 'await'.", 1), hostAt(text, "break;", 1107, "Jump target cannot cross function boundary.", 2),
    hostAt(text, "input", 2345, "Argument of type 'unknown' is not assignable", 3)]
  const { replaced } = await check(text, { diagnostics, types: (_r, at) => at === "input" ? { found: true, typeString: "unknown" } : undefined })
  assert.deepEqual(replaced.map(r => [r.index, r.replacement?.code ?? null, r.replacement?.messageText.slice(0, 40) ?? null]), [
    [0, "EK0102", "Await, for await or await using in effec"], [1, null, null], [2, "EK0202", "break cannot leave an effect block: the "],
    [3, "EK0502", "try runs an Effect, but input is not an "]])
  assert.equal(replaced[3].replacement.messageText, "try runs an Effect, but input is not an Effect: unknown.")
})

test("effect: a foreign callable without @throws {never} is EK0403 in effect code; in plain code only a known throw is EK0401, and so is a throw", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { join } = await import("node:path")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(join(tmpdir(), "throws-check-"))
  try {
    writeFileSync(join(dir, "lib.ts"), "export function risky(): number { return 1 }\n/** @throws {never} */\nexport function safe(): number { return 1 }\n/** @throws {RangeError} */\nexport const ranged = (): number => 1\n")
    const text = EFFECT + `import { risky, safe, ranged } from "./lib.js"\n` + [
      "export function eff() { return $gen(function* () { return risky() + safe() + ranged() }) }",
      "export function plain() { return risky() + ranged() + JSON.parse(\"1\") }",
      "export function guarded() { try { return risky() } catch { return 0 } }",
      "export function thrower() { throw new Error(\"x\") }",
      "export const wrapped = () => Effect.try(() => risky())",
    ].join("\n")
    const { diagnostics, at } = await check(text, { fileName: join(dir, "main.vibe") })
    assert.deepEqual(diagnostics.map(d => [d.code, at(d)]), [["EK0403", "risky"], ["EK0403", "ranged"], ["EK0401", "ranged()"], ["EK0401", "JSON.parse(\"1\")"], ["EK0401", "throw new Error(\"x\")"]])
    assert.equal(diagnostics[1].messageText, "'ranged' may throw 'RangeError'. Wrap the call with 'try Effect.try(() => …)'.")
    assert.match(diagnostics[3].messageText, /^'JSON\.parse' may throw 'SyntaxError', and synchronous VibeLang code never throws\./)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("effect: Effect's imported lint rules are off until the project's rules turn them on", async () => {
  const text = EFFECT + "export const pause = Effect.sleep(0)\nexport class Legacy extends Error {}\nexport const Big = Schema.Literal(Infinity)\nexport const add = (n: number) => { return n + 1 }\nexport function f() { Effect.succeed(1); return 1 }\n"
  const types = (r, at) => r.kind === "callSignatureAtOffset" && at === "succeed" ? { found: true, returnTypeString: "Effect<number, never, never>" } : undefined
  assert.deepEqual((await check(text, { types })).codes, [])
  const on = await check(text, { types, rules: { EK3801: "error", EK3833: "suggestion", EK3837: "error", EK38108: "error", EK38123: "warning" } })
  assert.deepEqual(on.diagnostics.map(d => [d.code, d.category, on.at(d)]), [["EK3833", "suggestion", "Effect.sleep(0)"], ["EK3837", "error", "Legacy"],
    ["EK38108", "error", "Infinity"], ["EK38123", "warning", "{ return n + 1 }"], ["EK3801", "error", "Effect.succeed(1)"]])
})

test("effect: the Layer 1 static checks carry deterministic fixes in source coordinates", async () => {
  const text = EFFECT + [
    "const Port = Schema.Number",
    "export const live = Layer.effect(Config, Effect.succeed(cfg))",
    "export const isPort = (u: unknown) => Schema.is(Port)(u)",
    "export function parse(u: unknown) { return Schema.decodeUnknownSync(Port)(u) }",
    "// vibelang-ignore EK0401",
    "// @ts-ignore",
  ].join("\n") + "\n"
  const apply = (fix) => [...fix.edits].sort((a, b) => b.start - a.start).reduce((s, e) => s.slice(0, e.start) + e.newText + s.slice(e.start + e.length), text)
  const { diagnostics } = await check(text, { rules: { EK4901: "error", EK4906: "error" } })
  const byCode = Object.fromEntries(diagnostics.map(d => [d.code, d]))
  assert.deepEqual(Object.keys(byCode).sort(), ["EK4901", "EK4903", "EK4904", "EK4906"])
  assert.equal(byCode.EK4903.messageText, "Layer.effect with Effect.succeed builds a pure service; write Layer.succeed(Config, cfg) instead.")
  assert.match(apply(byCode.EK4903.fixes[0]), /export const live = Layer\.succeed\(Config, cfg\)\n/)
  assert.match(apply(byCode.EK4904.fixes[0]), /export const isPort = Schema\.is\(Port\)\n/)
  assert.match(apply(byCode.EK4901.fixes[0]), /const decodePort = Schema\.decodeUnknownSync\(Port\)\nexport function parse\(u: unknown\) \{ return decodePort\(u\) \}/)
  assert.equal(diagnostics.filter(d => d.code === "EK4906").length, 2)
  const quiet = await check(text)
  assert.deepEqual(quiet.diagnostics.filter(d => d.code === "EK4906").length, 1, "only vibelang-ignore is checked by default")
})

test("effect: barrel imports from effect become subpath imports (EK4905, opt-in)", async () => {
  const text = `import { Effect, Schema, pipe } from "effect"\nexport const x = pipe(1, Effect.succeed)\n`
  const { diagnostics } = await check(text, { rules: { EK4905: "warning" } })
  assert.deepEqual(diagnostics.map(d => d.code), ["EK4905"])
  assert.equal(diagnostics[0].fixes[0].edits[0].newText, `import * as Effect from "effect/Effect"\nimport * as Schema from "effect/Schema"\nimport { pipe } from "effect"`)
})

test("effect: declaration output names effect's modules, not the prelude's aliases and helpers", async () => {
  const packs = await analyzerPacks()
  const emit = packs.get("effect").hooks.emit
  const text = `import { $gen, Effect, Scope, type $Handoff } from "vibelang-ts-mapper/prelude";\ninterface Svc {\n    readonly id: string;\n    readonly "~vibelang/service"?: "app/Svc";\n}\nexport declare function f(): Effect<number, never, Scope>;\nexport declare function g(): Effect.Effect<number | $Handoff>;\nexport {};\n`
  const out = await emit({ fileName: "/a.vibe", outputFileName: "/out/a.d.vibe.ts", kind: "dts", language: "effect", text, options: {} })
  assert.equal(out.text, `import { Effect, Scope } from "effect";\nimport type { $Handoff } from "vibelang-runtime";\ninterface Svc {\n    readonly id: string;\n}\nexport declare function f(): Effect.Effect<number, never, Scope.Scope>;\nexport declare function g(): Effect.Effect<number | $Handoff>;\nexport {};\n`)
  assert.equal(await emit({ fileName: "/a.vibe", outputFileName: "/out/a.js", kind: "js", language: "effect", text: "x", options: {} }), undefined)
})

test("effect: declarations mark VibeLang's synchronous functions @throws {never} and name .vibe modules by their .ts", async () => {
  const { cleanDeclarations } = await import("../../../packs/effect/src/emit.ts")
  const virtual = `const done = (value: number): number => value\nconst alias = Other.make\nfunction find(id: string): Effect.Effect<string> { }\nclass Box { describe(): string { return "" } get label() { return "" } }\n`
  const text = `export declare const done: (value: number) => number;\nexport declare const alias: (x: number) => number;\nexport declare function find(id: string): Effect.Effect<string>;\ndeclare class Box {\n    describe(): string;\n    get label(): string;\n}\nexport { a } from "./a.vibe";\nexport declare const t: import("effect/Schema", { with: { "resolution-mode": "import" } }).Top;\n`
  assert.equal(cleanDeclarations(text, virtual), `/** @throws {never} */\nexport declare const done: (value: number) => number;\nexport declare const alias: (x: number) => number;\nexport declare function find(id: string): Effect.Effect<string>;\ndeclare class Box {\n    /** @throws {never} */\n    describe(): string;\n    get label(): string;\n}\nexport { a } from "./a.ts";\nexport declare const t: import("effect/Schema").Top;\n`)
})

test("schema: a schema's declaration names the value first and its type as typeof X.Type", async () => {
  const { reorderSchemaTypes } = await import("../../../packs/schema/src/emit.ts")
  const text = `export interface User extends Schema.Schema.Type<typeof User> {\n}\nexport declare const User: Schema.Struct<{\n    readonly id: Schema.String;\n}>;\nexport type Code = typeof Code.Type;\nexport declare const Code: Schema.Literals<readonly ["a"]>;\n`
  assert.equal(reorderSchemaTypes(text), `export declare const User: Schema.Struct<{\n    readonly id: Schema.String;\n}>;\nexport type User = typeof User.Type;\nexport declare const Code: Schema.Literals<readonly ["a"]>;\nexport type Code = typeof Code.Type;\n`)
})

test("syntax: platform globals and built-in modules in a .vibe file are SX4402; a type use, a type-only import and a local name are not", async () => {
  const text = `import { readFile } from "node:fs"\nimport type { Stats } from "node:fs"\nexport const cwd = process.cwd()\nexport const get = () => globalThis.fetch("x")\nexport type T = typeof process\nexport function own(setTimeout: number) { return setTimeout }\nexport const s: Stats | undefined = undefined\n`
  const { diagnostics, at } = await check(text)
  assert.deepEqual(diagnostics.map(d => [d.code, at(d), d.messageText]), [
    ["SX4402", "readFile", "readFile from node:fs is platform code, which a .vibe file does not import as a value."],
    ["SX4402", "process.cwd", "process.cwd is platform code, which VibeLang code does not use directly."],
    ["SX4402", "globalThis.fetch", "fetch is platform code, which VibeLang code does not use directly."]])
})
