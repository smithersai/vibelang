// Property test for the type of `trusted` (packages/runtime/src/boundaries.ts).
//
// `bun test` erases types, so nothing in trusted.test.ts can show what the
// signature accepts. This file generates TypeScript programs and compiles
// them with `tsc --noEmit`:
//
//   1. For ANY union of callables, `trusted` accepts the union exactly when
//      every alternative is a function whose result holds no PromiseLike and
//      no Effect. One asynchronous or non-callable alternative rejects the
//      whole union, whether the union is inferred or written as a type
//      argument. (A conditional that distributes over the union accepts it:
//      the synchronous alternative contributes `unknown`.)
//   2. A generic impl keeps its own type parameters, so a generic type
//      predicate still narrows through the trusted value.

import { expect, test } from "bun:test"
import * as fc from "fast-check"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const root = fileURLToPath(new URL("..", import.meta.url))

const typecheck = (source: string): { readonly status: number | null; readonly lines: ReadonlySet<number>; readonly output: string } => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-trusted-types-"))
  try {
    mkdirSync(join(dir, "node_modules"))
    symlinkSync(root, join(dir, "node_modules/vibelang-runtime"), "dir")
    symlinkSync(join(root, "node_modules/effect"), join(dir, "node_modules/effect"), "dir")
    writeFileSync(join(dir, "package.json"), '{"type":"module"}')
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ESNext", module: "NodeNext", strict: true, skipLibCheck: true, noEmit: true, types: [] },
      files: ["main.ts"],
    }))
    writeFileSync(join(dir, "main.ts"), source)
    const require = createRequire(import.meta.url)
    const result = spawnSync(process.execPath, [require.resolve("typescript/lib/tsc.js"), "-p", dir, "--pretty", "false"], {
      cwd: dir, encoding: "utf8", timeout: 100_000,
    })
    const output = result.stdout + result.stderr
    const lines = new Set<number>()
    for (const match of output.matchAll(/^main\.ts\((\d+),\d+\): error /gm)) lines.add(Number(match[1]))
    return { status: result.status, lines, output }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

type Kind = "sync" | "async" | "not-callable"
interface Alternative { readonly kind: Kind; readonly type: string }

const parameters = fc.subarray(["a: number", "b: string", "...rest: ReadonlyArray<boolean>"])
  .map((list) => list.join(", "))
const syncResult = fc.constantFrom(
  "number", "string", "void", "undefined", "{ readonly x: number }", "ReadonlyArray<number>",
  "{ readonly then: number }", "number | string", "() => Promise<number>"
)
const asyncResult = fc.constantFrom(
  "Promise<number>", "PromiseLike<string>", "Effect.Effect<number>", "Effect.Effect<number, Error>",
  "number | Promise<number>", "string | Effect.Effect<string>", "Promise<void> | undefined"
)
const callable = (kind: Kind, result: fc.Arbitrary<string>): fc.Arbitrary<Alternative> =>
  fc.tuple(parameters, result).map(([params, type]) => ({ kind, type: `((${params}) => ${type})` }))
const alternative: fc.Arbitrary<Alternative> = fc.oneof(
  { weight: 5, arbitrary: callable("sync", syncResult) },
  { weight: 2, arbitrary: callable("async", asyncResult) },
  { weight: 1, arbitrary: fc.constantFrom<Alternative>(
    { kind: "not-callable", type: "{ readonly x: number }" },
    { kind: "not-callable", type: "{ readonly call: () => number }" }
  ) }
)
const program = fc.record({
  alternatives: fc.array(alternative, { minLength: 1, maxLength: 4 }),
  explicit: fc.boolean(),
})

test("trusted: accepts a union of callables exactly when every alternative is a synchronous function", () => {
  const samples = fc.sample(program, { seed: 0x7a11ed, numRuns: 400 })
  const header = 'import { type Effect } from "effect"\nimport { trusted } from "vibelang-runtime"\n'
  const headerLines = header.split("\n").length - 1
  const expected = new Set<number>()
  const rows = samples.map((sample, index) => {
    const union = sample.alternatives.map((each) => each.type).join(" | ")
    if (sample.alternatives.some((each) => each.kind !== "sync")) expected.add(headerLines + index + 1)
    const call = sample.explicit ? `trusted<F${index}, readonly []>(f${index}, [])` : `trusted(f${index}, [])`
    return `type F${index} = ${union}; declare const f${index}: F${index}; export const t${index} = ${call}`
  })
  // The defect this pins: one synchronous and one Promise-returning function.
  expect(samples.some((sample) =>
    sample.alternatives.some((each) => each.kind === "sync") && sample.alternatives.some((each) => each.kind === "async")
  )).toBe(true)
  expect(samples.filter((sample) => sample.alternatives.every((each) => each.kind === "sync")).length).toBeGreaterThan(50)
  const result = typecheck(header + rows.join("\n") + "\n")
  const wronglyAccepted = [...expected].filter((line) => !result.lines.has(line)).map((line) => rows[line - headerLines - 1])
  const wronglyRejected = [...result.lines].filter((line) => !expected.has(line)).map((line) => rows[line - headerLines - 1])
  expect({ wronglyAccepted, wronglyRejected }, result.output.slice(0, 4000)).toEqual({ wronglyAccepted: [], wronglyRejected: [] })
}, 120_000)

// An overloaded callable: `F extends (...) => infer R` reads its last call
// signature alone, so an asynchronous signature declared ahead of a
// synchronous one passed, and the trusted value returned a Promise.
const overloads = fc.record({
  signatures: fc.array(
    fc.oneof(
      { weight: 4, arbitrary: syncResult.map((type) => ({ kind: "sync" as Kind, type })) },
      { weight: 1, arbitrary: asyncResult.map((type) => ({ kind: "async" as Kind, type })) }
    ),
    { minLength: 1, maxLength: 13 }
  ),
  generic: fc.boolean(),
  explicit: fc.boolean(),
})

test("trusted: accepts an overloaded function exactly when every call signature is synchronous, in any order", () => {
  const samples = fc.sample(overloads, { seed: 0x0ae7104d, numRuns: 300 })
  const header = 'import { type Effect } from "effect"\nimport { trusted } from "vibelang-runtime"\n'
  const headerLines = header.split("\n").length - 1
  const expected = new Set<number>()
  const rows = samples.map((sample, index) => {
    // Each signature takes its own literal, so no two are alike. More than
    // ten cannot all be read, and the function is rejected as unread.
    const members = sample.signatures.map((each, at) =>
      sample.generic && at === 0 ? `<T>(tag: ${at}, value: T): ${each.type}` : `(tag: ${at}): ${each.type}`)
    if (sample.signatures.some((each) => each.kind !== "sync") || sample.signatures.length > 10) expected.add(headerLines + index + 1)
    const call = sample.explicit ? `trusted<O${index}, readonly []>(o${index}, [])` : `trusted(o${index}, [])`
    return `type O${index} = { ${members.join("; ")} }; declare const o${index}: O${index}; export const t${index} = ${call}`
  })
  const mixed = samples.filter((sample) =>
    sample.signatures.some((each) => each.kind === "sync") && sample.signatures.some((each) => each.kind === "async"))
  // The defect this pins, in both declaration orders: an asynchronous
  // signature first with a synchronous one last, and the reverse.
  expect(mixed.some((sample) => sample.signatures[0].kind === "async" && sample.signatures.at(-1)?.kind === "sync")).toBe(true)
  expect(mixed.some((sample) => sample.signatures[0].kind === "sync" && sample.signatures.at(-1)?.kind === "async")).toBe(true)
  expect(samples.filter((sample) => sample.signatures.length > 1 && sample.signatures.length <= 10 &&
    sample.signatures.every((each) => each.kind === "sync")).length).toBeGreaterThan(40)
  const result = typecheck(header + rows.join("\n") + "\n")
  const wronglyAccepted = [...expected].filter((line) => !result.lines.has(line)).map((line) => rows[line - headerLines - 1])
  const wronglyRejected = [...result.lines].filter((line) => !expected.has(line)).map((line) => rows[line - headerLines - 1])
  expect({ wronglyAccepted, wronglyRejected }, result.output.slice(0, 4000)).toEqual({ wronglyAccepted: [], wronglyRejected: [] })
}, 120_000)

test("trusted: a generic impl keeps its type parameters, and a generic predicate narrows (type-checked)", () => {
  const source = `import { trusted } from "vibelang-runtime"
function isOf<T>(value: unknown, sample: T): value is T { return typeof value === typeof sample }
const safe = trusted(isOf, [])
export const read = (value: unknown): number => safe(value, 0) ? value + 1 : 0
const fixed = trusted(isOf<string>, [])
export const size = (value: unknown): number => fixed(value, "") ? value.length : -1
export const lengths: ReadonlyArray<number> = ["x", "yz"].map(trusted((s: string) => s.length, []))
export const literal = trusted((head, ...tail) => ({ head, tail }), []) satisfies (head: number, ...tail: string[]) => unknown
// @ts-expect-error trusted wraps synchronous functions only
trusted(() => Promise.resolve(1), [])
// @ts-expect-error a generic function that returns a Promise is asynchronous too
trusted(<T>(value: T) => Promise.resolve(value), [])
declare const either: (() => number) | (() => Promise<number>)
// @ts-expect-error one asynchronous alternative makes the union asynchronous
trusted(either, [])
// @ts-expect-error and so it is when the union is a type argument
trusted<(() => number) | (() => Promise<number>), readonly []>(either, [])
declare const overloaded: { (x: string): Promise<number>; (x: number): number }
// @ts-expect-error an asynchronous call signature ahead of a synchronous one
trusted(overloaded, [])
// @ts-expect-error and as a type argument
trusted<{ (x: string): Promise<number>; (x: number): number }, readonly []>(overloaded, [])
declare const parse: { (x: string): number; (x: number): string }
export const parsed: string = trusted(parse, [])(1)
`
  const result = typecheck(source)
  expect(result.status, result.output + source).toBe(0)
}, 120_000)
