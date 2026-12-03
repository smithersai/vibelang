// The effect pack (packs/effect): focused lowerings, checked against the Go mapper's output for the same source,
// and the corpus parity floor. The corpus goldens (artifacts/plugin-arch/goldens) are the oracle; these cases pin
// the lowerings whose shape is easiest to break: the keyword pass, Effect types, catch, do, fibers and the prelude.
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const { composition } = loadComposition(DEFAULT_COMPOSITION)
const engine = new Engine(composition, await loadPacks(composition))
const project = source => engine.project(join(here, "fixtures/effect/app/src/case.vibe"), source)
const PRELUDE = /^import \{ (.*) \} from "vibelang-ts-mapper\/prelude"; true satisfies \$PreludeLoaded;\n/
const body = p => p.text.replace(PRELUDE, "")
const imports = p => PRELUDE.exec(p.text)[1].split(", ")

test("effect functions run tries, fail throws, and blank their keywords", () => {
  const p = project("export effect function greet(name: string) {\n  if (!name) throw new Error(\"empty\")\n  const loud = try shout(name)\n  return loud\n}\n")
  assert.equal(body(p), "export        function greet(name: string) { return $gen(function* () {\n  if (!name) return yield* $fail(new Error(\"empty\"))\n  const loud =     (yield* $run($try(shout(name))))\n  return loud\n})}\n")
  assert.deepEqual(imports(p), ["type $PreludeLoaded", "$fail", "$gen", "$run", "$try"])
  // The tried call maps verbatim onto its source.
  const at = p.text.indexOf("shout(name)")
  const source = "export effect function greet(name: string) {\n  if (!name) throw new Error(\"empty\")\n  const loud = try shout(name)\n"
  assert.deepEqual(virtualToOriginalSpan(p.segments, at, at + 5), [source.indexOf("shout"), source.indexOf("shout") + 5, 0])
})

test("A!E!R is Effect.Effect<A, E, R>: empty and omitted slots are never", () => {
  const p = project("export effect function f(): string!NotFound { return \"x\" }\nexport type T = number!!Db\nexport type U = boolean!!\n")
  const text = body(p)
  assert.match(text, /function f\(\): Effect\.Effect<string, NotFound, never> \{ return \$gen/)
  assert.match(text, /type T = Effect\.Effect<number, never, Db>/)
  assert.match(text, /type U = Effect\.Effect<boolean, never, never>/)
})

test("error declarations are TaggedError classes with readonly fields", () => {
  const p = project("export error NotFound { id: string }\nerror Timeout\n")
  assert.equal(body(p), "export class NotFound extends TaggedError(\"NotFound\")<{ readonly id: string }> {}\nclass Timeout extends TaggedError(\"Timeout\")<{}> {}\n")
})

test("catch expressions run their left side and lift a plain handler", () => {
  const p = project("export effect function f() { return load() catch (e) => \"guest\" }\n")
  assert.equal(body(p), "export        function f() { return $gen(function* () { return (yield* $run($catch(load(), ($catchError => Effect.succeed(((e) => \"guest\")($catchError)))))) })}\n")
})

test("do expressions keep their function and return the completion; a return out of one is EK0204", () => {
  const p = project("export function f(x: number) { return do { const y = x + 1; y * 2 } }\nexport function g() { return [...do { return 5; [1] }] }\n")
  assert.match(body(p), /return \(\(\) => \{ const y = x \+ 1;; return y \* 2; \}\)\(\) \}/)
  assert.match(body(p), /\[\.\.\.\(\(\) => \{ return 5;; return \[1\]; \}\)\(\)\]/)
  assert.deepEqual(p.diagnostics.map(d => d.code), [204])
})

test("fork, join and for concurrent lower to their Effect operations", () => {
  const p = project("import type { Fiber } from \"effect\"\nexport effect function f(xs: number[]) {\n  const fiber: Fiber.Fiber<number> = fork work()\n  const n = join fiber\n  for concurrent(4) (const x of xs) { try log(x) }\n  return n\n}\n")
  const text = body(p)
  assert.match(text, /const fiber: Fiber\.Fiber<number> = \(yield\* \$run\(\$scoped\(fork\)\(work\(\)\)\)\)/)
  assert.match(text, /const n = \(yield\* \$run\(\$join\(fiber\)\)\)/)
  assert.match(text, /;\{ const \$concurrency = 4; \(yield\* \$run\(Effect\.forEach\(xs, \(\$concurrentItem\) => \$gen\(function\* \(\) \{ const x = \$concurrentItem; \{ /)
  assert.match(text, /\}\), \{ concurrency: \$concurrency, discard: true \}\)\)\); \}/)
})

test("the prelude imports free prelude names, and aliases a helper the file spells", () => {
  const p = project("export const $gen = 1\nexport effect function f() { return try sleep(\"1 millis\") }\n")
  assert.deepEqual(imports(p), ["type $PreludeLoaded", "$gen as $gen_1", "$run", "$try", "sleep"])
  assert.match(body(p), /return \$gen_1\(function\* \(\)/)
})

test("try outside effect code is EK9007; an interruption block in an effect body is its region", () => {
  const p = project("export function f() { return try load() }\nexport effect function g() { uninterruptible { try a() } }\n")
  assert.deepEqual(p.diagnostics.map(d => d.code), [9007])
  assert.match(body(p), /yield\* uninterruptible\(\$gen\(function\* \(\) \{ +;\(yield\* \$run\(\$try\(a\(\)\)\)\) \}\)\)/)
})

test("the effect pack's corpus parity does not regress (packs/effect/parity-accepted.json lists the rest)", async () => {
  const { parity } = await import("./parity.mjs")
  const { readFileSync } = await import("node:fs")
  const repo = join(here, "../../..")
  const accepted = JSON.parse(readFileSync(join(repo, "packs/effect/parity-accepted.json"), "utf8"))
  const result = await parity({ composition: DEFAULT_COMPOSITION, goldens: join(repo, "artifacts/plugin-arch/goldens"), root: repo,
    filter: /^typescript\/vibelang\/cases\/(effect|fibers|concurrent|catch|do-|try|for-try|producer|interruption|primitives)/, accepted, show: 0, pack: "effect" })
  assert.deepEqual(result.failed, [])
  assert.ok(result.matched >= 300, `${result.matched}/${result.total}`)
})
