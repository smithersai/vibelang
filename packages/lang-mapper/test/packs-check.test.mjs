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

async function check(text, { types, diagnostics, projectFileNames, options, fileName = "/app/src/main.vibe" } = {}) {
  const result = await runChecks({ fileName, source: text, projection: lowered(text), types, diagnostics, projectFileNames, options })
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
  const types = request => request.originalOffset === false ? { found: true, typeString: "Effect<number, never, HttpClient | ChildProcessSpawner>" } : undefined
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
    assert.deepEqual(diagnostics.map(d => [d.code, source.slice(d.start, d.start + d.length)]), [["BR8305", "UserId"], ["BR8301", "Id"]])
    assert.deepEqual(replaced.map(r => [r.index, r.replacement.code, r.replacement.messageText]), [[0, "BR8306", "Composed brand `P` requires brands over a common base type."]])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
