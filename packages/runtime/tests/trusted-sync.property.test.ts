// D249, D514: `trusted` wraps a synchronous foreign function, so its type
// refuses an impl that can return a Promise, a PromiseLike or an Effect. The
// refusal reads the impl's combined return type: when impl is a union of
// function types, one member that can return a Promise refuses the union. A
// check that distributes over the members would accept it, since each
// synchronous member passes on its own.
//
// The property generates call sites: a union of one to four function types,
// each returning a synchronous or an asynchronous type, passed with explicit
// type arguments or inferred. The TypeScript checker accepts a site exactly
// when no member can return a Promise, a PromiseLike or an Effect.
import { expect, test } from "bun:test"
import fc from "fast-check"
import ts from "typescript"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const SITES = 256
// One program checks many sites, since a program costs seconds and a site a few milliseconds.
const SITES_PER_PROGRAM = 128

interface Member {
  readonly params: string
  readonly returns: string
  readonly sync: boolean
  /** The return type names the type parameter `T` of an enclosing function. */
  readonly generic: boolean
}

interface Site {
  readonly members: ReadonlyArray<Member>
  readonly explicit: boolean
}

const params = fc.constantFrom("", "x: string", "x: number, y?: boolean", "...rest: ReadonlyArray<string>")
const value = fc.constantFrom("number", "string", "boolean", "{ readonly a: number }", "ReadonlyArray<string>")

const syncReturn: fc.Arbitrary<string> = fc.oneof(value, fc.constantFrom("void", "undefined", "number | string", "never"))

const asyncReturn: fc.Arbitrary<{ readonly returns: string; readonly generic: boolean }> = fc.oneof(
  value.chain((inner) =>
    fc.constantFrom(
      `Promise<${inner}>`,
      `PromiseLike<${inner}>`,
      `Effect.Effect<${inner}>`,
      `Effect.Effect<${inner}, Error>`,
      `${inner} | Promise<${inner}>`,
      `${inner} | PromiseLike<${inner}>`,
      `${inner} | Effect.Effect<${inner}>`,
      `Promise<void> | undefined`,
    )
  ).map((returns) => ({ returns, generic: false })),
  // A caller may instantiate an unconstrained `T` with a Promise.
  fc.constantFrom({ returns: "T", generic: true }, { returns: "T | number", generic: true }),
)

const member: fc.Arbitrary<Member> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ params, returns: syncReturn, sync: fc.constant(true), generic: fc.constant(false) }) },
  { weight: 2, arbitrary: fc.tuple(params, asyncReturn).map(([p, r]) => ({ params: p, returns: r.returns, sync: false, generic: r.generic })) },
)

const site: fc.Arbitrary<Site> = fc.record({
  members: fc.array(member, { minLength: 1, maxLength: 4 }),
  explicit: fc.boolean(),
})

const accepted = (candidate: Site): boolean => candidate.members.every((m) => m.sync)

/** The lines of one site. The call stands alone on line `call` of them. */
const render = (candidate: Site, index: number): { readonly lines: ReadonlyArray<string>; readonly call: number } => {
  const union = candidate.members.map((m) => `((${m.params}) => ${m.returns})`).join(" | ")
  const call = candidate.explicit ? `trusted<typeof f${index}, readonly []>(f${index}, [])` : `trusted(f${index}, [])`
  return candidate.members.some((m) => m.generic)
    ? { lines: [`export function g${index}<T>(f${index}: ${union}) { return [`, call, `] }`], call: 1 }
    : { lines: [`declare const f${index}: ${union};`, `export const s${index} =`, `${call};`], call: 2 }
}

const prelude = 'import type { Effect } from "effect"; import { trusted } from "./src/boundaries.js";'

interface Diagnostic {
  readonly line: number
  readonly code: number
  readonly text: string
}

const checker = () => {
  const fileName = resolve(runtimeRoot, "__trusted_sync_property__.ts")
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  }
  const host = ts.createCompilerHost(options, true)
  const original = host.getSourceFile.bind(host)
  const originalExists = host.fileExists.bind(host)
  const originalRead = host.readFile.bind(host)
  const cache = new Map<string, ts.SourceFile>()
  let input = ""
  host.getCurrentDirectory = () => runtimeRoot
  host.fileExists = (path) => path === fileName || originalExists(path)
  host.readFile = (path) => path === fileName ? input : originalRead(path)
  host.getSourceFile = (path, version, onError, fresh) => {
    if (path === fileName) return ts.createSourceFile(path, input, version, true)
    const hit = cache.get(path)
    if (hit) return hit
    const source = original(path, version, onError, fresh)
    if (source) cache.set(path, source)
    return source
  }
  return (source: string): ReadonlyArray<Diagnostic> => {
    input = source
    const program = ts.createProgram([fileName], options, host)
    return ts.getPreEmitDiagnostics(program).map((diagnostic) => ({
      // Line 0 is the prelude; a diagnostic outside the generated file gets -1.
      line: diagnostic.file?.fileName === fileName && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line
        : -1,
      code: diagnostic.code,
      text: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    }))
  }
}

test("trusted accepts a union of functions exactly when no member can return a Promise or an Effect", () => {
  const sites = fc.sample(site, { seed: 0x514, numRuns: SITES })
  expect(sites.length).toBe(SITES)
  // The sample holds the class under test: a union that mixes both kinds.
  const mixed = sites.filter((s) => s.members.some((m) => m.sync) && s.members.some((m) => !m.sync))
  expect(mixed.filter((s) => s.explicit).length).toBeGreaterThan(20)
  expect(mixed.filter((s) => !s.explicit).length).toBeGreaterThan(20)
  expect(sites.filter(accepted).length).toBeGreaterThan(40)

  const check = checker()
  for (let first = 0; first < sites.length; first += SITES_PER_PROGRAM) {
    const lines = [prelude]
    const callLine = new Map<number, number>()
    for (let index = first; index < Math.min(first + SITES_PER_PROGRAM, sites.length); index++) {
      const rendered = render(sites[index]!, index)
      callLine.set(lines.length + rendered.call, index)
      lines.push(...rendered.lines)
    }
    const diagnostics = check(lines.join("\n"))
    const refused = new Map<number, number>()
    const stray: Diagnostic[] = []
    for (const diagnostic of diagnostics) {
      const index = callLine.get(diagnostic.line)
      if (index === undefined) stray.push(diagnostic)
      // TS2769 is the same refusal through trusted's overloads: no overload takes the argument.
      else refused.set(index, diagnostic.code === 2769 ? 2345 : diagnostic.code)
    }
    expect(stray).toEqual([])
    const wrong: Array<{ readonly source: string; readonly expected: number | undefined; readonly received: number | undefined }> = []
    for (const index of callLine.values()) {
      const candidate = sites[index]!
      // TS2345: the impl argument is not assignable to the parameter.
      const code = accepted(candidate) ? undefined : 2345
      if (refused.get(index) !== code) {
        wrong.push({ source: render(candidate, index).lines.join(" "), expected: code, received: refused.get(index) })
      }
    }
    expect(wrong).toEqual([])
  }
}, 180000)
