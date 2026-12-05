import { expect, test } from "bun:test"
import { blankLiterals, blockFilenames, classify, nativeSources, defaultCompiler, experimentalSection, extract, linkModules, markdownPages, normalizeOutput, selectedMarkdownPages, parseDiagnostics, runBlock, writeProject } from "./check-snippets"

const block = extract('```ts\nconst answer = 42\n```')[0]
const diagnostic = (code: string, message = "example") => ({ code, message })
// docs/design/src/900-appendices.md#d39863e3f1a87660 — Chapter 900: extracts vibe and ts fences, skips unnamed TypeScript examples, and preserves lines and directives.
test("extracts vibe and ts fences, skips unnamed TypeScript examples, and preserves lines and directives", () => {
  const blocks = extract('heading\n```ts\n// TypeScript (.ts)\nconst ignored = 1\n```\n~~~vibe es\n// expect-error: EK9201 TS2322\nfunction f() {}\n~~~\n```json\n{}\n```\n```vibe\n// compiler-gap: return contract\nfunction g() {}\n```')
  expect(blocks.map(b => [b.number, b.line, b.firstLine])).toEqual([[2, 7, "function f() {}"], [3, 14, "function g() {}"]])
  expect(blocks[0].expected).toEqual(["EK9201", "TS2322"])
  expect(blocks[1].gap).toBe("return contract")
})
test("only leading expectation directives declare diagnostic codes", () => {
  const [trailing, declared] = extract("```vibe\neffect function n(): number { return 1 } // expect-error: EK0106\n```\n" +
    "```vibe\n// expect-error: EK0106\n// expect-warning: EK0508\neffect function n(): number { return 1 }\n```")
  expect(trailing.expected).toEqual([])
  expect(declared.expected).toEqual(["EK0106", "EK0508"])
  expect(declared.warns).toEqual(["EK0508"])
})

// docs/design/src/900-appendices.md#56090ea98d10c6d6 — Chapter 900: extracts Effect comparison fences and keeps explicit fragment markers.
test("extracts Effect comparison fences and keeps explicit fragment markers", () => {
  const blocks = extract(["```ts effect", "// fragment", "const x = yield* work", "```", "```vibe es", "const x = work()", "```"].join("\n"))
  expect(blocks.map(b => [b.number, b.comparison, b.fragment])).toEqual([[1, true, true], [2, false, false]])
})

test("the fence decides the language: vibe is VibeLang, ts is TypeScript", () => {
  const blocks = extract([
    "```vibe", "const a = 1", "```",
    "```ts", "const b: number = 2", "```",
    "```vibe es", "// main.vibe", "const c = 3", "```",
    "```ts", "// TypeScript (.ts)", "// helper.ts", "export const d = 4", "```",
    "```tsx", "const e = <div />", "```"
  ].join("\n"))
  expect(blocks.map(b => [b.number, b.language, b.filename])).toEqual([[1, "vibe", undefined], [2, "ts", undefined], [3, "vibe", "main.vibe"], [4, "ts", "helper.ts"]])
  expect([...blockFilenames(blocks).values()]).toEqual(["block-1.vibe", "block-2.ts", "main.vibe", "helper.ts"])
})
test("a filename caption must name a file of its fence's language", () => {
  expect(() => extract("```ts\n// main.vibe\nconst a = 1\n```")).toThrow("A ts fence names main.vibe")
  expect(() => extract("```vibe\n// helper.ts\nconst a = 1\n```")).toThrow("A vibe fence names helper.ts")
})
// docs/design/src/900-appendices.md#2a790069243d47f7 — Chapter 900: only unresolved names and local imports are automatic fragments.
test("only unresolved names and local imports are automatic fragments", () => {
  expect(classify(block, []).status).toBe("ok")
  expect(classify(block, [diagnostic("TS2304")]).status).toBe("fragment")
  expect(classify(block, [diagnostic("TS2552")]).status).toBe("fragment")
  expect(classify(block, [diagnostic("TS2307", "Cannot find module './fixture.vibe' or its corresponding type declarations.")]).status).toBe("fragment")
  expect(classify(block, [diagnostic("TS2307", "Cannot find module 'missing-package'")]).status).toBe("fail")
  expect(classify(block, [diagnostic("TS2304"), diagnostic("TS2322")]).status).toBe("fail")
})
// docs/design/src/900-appendices.md#e1c026b67d61e2d9 — Chapter 900: expected diagnostics must occur and do not hide other errors.
test("expected diagnostics must occur and do not hide other errors", () => {
  const expected = { ...block, expected: ["EK9201"] }
  expect(classify(expected, []).status).toBe("fail")
  expect(classify(expected, [diagnostic("EK9201")]).status).toBe("ok")
  expect(classify(expected, [diagnostic("EK9201"), diagnostic("TS2322")]).status).toBe("fail")
})
// docs/design/src/900-appendices.md#38901d9eba878c55 — Chapter 900: explicit gaps remain checked, and stale markers fail.
// docs/design/src/900-appendices.md#8e6d38a46e549efa — Chapter 900: explicit gaps remain checked, and stale markers fail.
// docs/design/src/900-appendices.md#26a54106f3b6a227 — Chapter 900: explicit gaps remain checked, and stale markers fail.
// docs/design/src/900-appendices.md#10a7369be3e829fe — Chapter 900: Appendix D compiler-gap and fragment markers.
test("explicit gaps remain checked, and stale markers fail", () => {
  const gap = { ...block, gap: "D56 program conversion" }
  expect(classify(gap, [diagnostic("TS2345")]).status).toBe("compiler-gap")
  expect(classify(gap, []).status).toBe("fail")
  expect(classify({ ...gap, expected: ["EK9201"] }, []).status).toBe("compiler-gap")
  expect(classify({ ...gap, expected: ["EK9201"] }, [diagnostic("EK9201")]).status).toBe("fail")
  expect(classify(gap, [diagnostic("TS2304")]).status).toBe("fail")
  expect(classify({ ...block, fragment: true }, [diagnostic("TS1005")]).status).toBe("fragment")
})
test("a fragment cannot silently opt out of expected diagnostics", () => {
  const [example] = extract("```vibe\n// fragment\n// expect-error: EK0502\ntry 1\n```")
  expect(classify(example, [])).toMatchObject({ status: "fail", reason: expect.stringContaining("Expected diagnostics") })
})

test("a compiler-gap marker on an explicit fragment fails", () => {
  const [both] = extract("```vibe\n// fragment\n// compiler-gap: pending VIP-29\nconst n = 1\n```")
  expect(classify(both, []).status).toBe("fail")
  expect(classify(both, [diagnostic("EK2117")]).status).toBe("fail")
})
test("parses native ES and TS errors and located warnings, and ignores notes", () => {
  expect(parseDiagnostics("block-2.vibe(4,8): error EK9201: failure escapes\n  Widen the contract.\nblock-3.vibe(1,1): warning EK9204: unreachable\nerror TS18003: No inputs were found")).toEqual([
    { file: "block-2.vibe", diagnostic: { code: "EK9201", message: "failure escapes", line: 4, column: 8 } },
    { file: "block-3.vibe", diagnostic: { code: "EK9204", message: "unreachable", line: 1, column: 1, severity: "warning" } },
    { diagnostic: { code: "TS18003", message: "No inputs were found" } }
  ])
})
// An example that draws a warning teaches a form the compiler flags, such as
// Effect.Effect<A, never, never> where the compiler asks for A!!.
test("a warning fails an example unless an expect-warning header names it", () => {
  const warning = { code: "EK4833", message: "write number!!", severity: "warning" as const }
  expect(classify(block, [warning]).status).toBe("fail")
  const [expected] = extract("```vibe\n// expect-warning: EK4833\nconst n = 1\n```")
  expect(expected.expected).toEqual(["EK4833"])
  expect(classify(expected, [warning]).status).toBe("ok")
  expect(classify(expected, []).status).toBe("fail")
  const [both] = extract("```vibe\n// expect-error: EK0103\n// expect-warning: EK4836\nconst n = 1\n```")
  expect(both.expected).toEqual(["EK0103", "EK4836"])
  // A gap whose only remaining diagnostic is a warning is not stale.
  expect(classify({ ...block, gap: "pending VIP-34" }, [warning]).status).toBe("compiler-gap")
})

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { tmpdir } from "node:os"
import { hangingBlockDeadline, runSnippets, runTestLimit } from "./run-snippets"
const compiler = defaultCompiler()
test("checks shared declarations, schema type/value names, captions, and expected errors together", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-check-test-"))
  try {
    writeFileSync(join(root, "page.md"), [
      "```vibe", "// descriptor.vibe", "export const Item = Schema.Struct({ name: Schema.String })", "```",
      // A type alias beside a schema constant draws EK4841, which asks for a schema alias.
      "```vibe", "// expect-warning: EK4841", "type Item = typeof Item.Type", "function read(input: unknown) { return Schema.decodeUnknownEffect(Item)(input) }", "```",
      "```vibe", "import { Item } from './descriptor.vibe'", "const sample = { name: 'Ada' } satisfies typeof Item.Type", "```",
      "```vibe", "// expect-error: TS2322", "const invalid: number = 'text'", "```"
    ].join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", relative(process.cwd(), compiler), "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    // Workspace paths may contain `fail`; the JSON report below owns the counts.
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
    expect(JSON.parse(readFileSync(output, "utf8")).totals).toMatchObject({ blocks: 4, ok: 4, fail: 0, fragment: 0 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("an explicit fragment's syntax error hides no other block's error", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-check-test-"))
  const check = async (lines: string[]) => {
    writeFileSync(join(root, "page.md"), lines.join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", relative(process.cwd(), compiler), "--json", output], { stdout: "pipe", stderr: "pipe" })
    const status = await child.exited
    const [page] = JSON.parse(readFileSync(output, "utf8")).pages
    return { status, blocks: page.blocks.map((b: any) => [b.status, b.diagnostics.map((d: any) => d.code)]) }
  }
  try {
    expect(await check([
      "```vibe", "const invalid: number = 'text'", "```",
      "```vibe", "// fragment", "export function name() { ... }", "```"
    ])).toEqual({ status: 1, blocks: [["fail", ["TS2322"]], ["fragment", []]] })
    expect(await check(["```vibe", "// fragment", "const = ;", "```"])).toEqual({ status: 0, blocks: [["fragment", []]] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// The Effect spelling of a service member's type draws EK4833, so a page that
// teaches it fails until it writes the form the warning asks for.
test("a compiler warning fails the example that draws it", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-check-test-"))
  const check = async (lines: string[]) => {
    writeFileSync(join(root, "page.md"), lines.join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", relative(process.cwd(), compiler), "--json", output], { stdout: "pipe", stderr: "pipe" })
    const status = await child.exited
    const [page] = JSON.parse(readFileSync(output, "utf8")).pages
    return { status, blocks: page.blocks.map((b: any) => [b.status, b.diagnostics.map((d: any) => d.code)]) }
  }
  const member = (type: string) => ["```vibe", "service Directory {", `  page(cursor: number): ${type}`, "}", "```"]
  try {
    expect(await check(member("Effect.Effect<{ names: ReadonlyArray<string> }, never, never>"))).toEqual({ status: 1, blocks: [["fail", ["EK4833"]]] })
    expect(await check(member("{ names: ReadonlyArray<string> }!!"))).toEqual({ status: 0, blocks: [["ok", []]] })
    expect(await check(["```vibe", "// expect-warning: EK4833", ...member("Effect.Effect<number, never, never>").slice(1)])).toEqual({ status: 0, blocks: [["ok", ["EK4833"]]] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})


test("filename captions include TypeScript companions and only use the first two lines", () => {
  const blocks = extract([
    "```ts", "// TypeScript (.ts)", "// launch-options.ts", "export const code = 2", "```",
    "```vibe", "// main.vibe", "import { code } from './launch-options.ts'", "```",
    "```vibe", "// prose", "// nested/helper.vibe", "export const answer = 42", "```",
    "```vibe", "// prose", "// more prose", "// ignored.vibe", "const value = 1", "```"
  ].join("\n"))
  expect(blocks.map(b => b.filename)).toEqual(["launch-options.ts", "main.vibe", "nested/helper.vibe", undefined])
  expect([...blockFilenames(blocks).values()]).toEqual(["launch-options.ts", "main.vibe", "nested/helper.vibe", "block-4.vibe"])
  expect(() => extract("```ts\n// ../escape.ts\n``` ")).toThrow("Invalid snippet filename")
})

test("a data declaration's name reaches later blocks, as an error declaration's does (D307)", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-data-test-"))
  try {
    const blocks = extract([
      "```vibe", "export data Delivery {", "  Waiting", "  Sent { tracking: string }", "}", "error Lost", "```",
      "```vibe", "const sent = Delivery.Sent({ tracking: 'parcel-8' })", "const lost = new Lost()", "```"
    ].join("\n"))
    const { filenames } = writeProject(join(root, "project"), blocks)
    const second = readFileSync(join(root, "project", filenames.get(blocks[1].number)!), "utf8")
    expect(second).toContain(`import { Delivery, Lost } from "./${filenames.get(blocks[0].number)}"`)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("a schema data declaration's name, not the word data, reaches later blocks (VIP-74)", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-schema-data-test-"))
  try {
    const blocks = extract([
      "```vibe", "export schema data Delivery {", "  Waiting", "  Sent { tracking: string }", "}", "```",
      "```vibe", "const waiting: Delivery = { _tag: 'Waiting' }", "```"
    ].join("\n"))
    const { filenames } = writeProject(join(root, "project"), blocks)
    const first = readFileSync(join(root, "project", filenames.get(blocks[0].number)!), "utf8")
    const second = readFileSync(join(root, "project", filenames.get(blocks[1].number)!), "utf8")
    expect(second).toContain(`import { Delivery } from "./${filenames.get(blocks[0].number)}"`)
    expect(second).not.toMatch(/import \{[^}]*\bdata\b/)
    expect(first).not.toMatch(/export \{[^}]*\bdata\b/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("a schema service declaration's name, not the word service, reaches later blocks (VIP-57)", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-schema-service-test-"))
  try {
    const blocks = extract([
      "```vibe", "export schema service Delivery {", "  track(id: string): string!never", "}", "```",
      "```vibe", "export const key = Delivery.key", "```"
    ].join("\n"))
    const { filenames } = writeProject(join(root, "project"), blocks)
    const first = readFileSync(join(root, "project", filenames.get(blocks[0].number)!), "utf8")
    const second = readFileSync(join(root, "project", filenames.get(blocks[1].number)!), "utf8")
    expect(second).toContain(`import { Delivery } from "./${filenames.get(blocks[0].number)}"`)
    expect(second).not.toMatch(/import \{[^}]*\bservice\b/)
    expect(first).not.toMatch(/export \{[^}]*\bservice\b/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("a task's and a workflow's names reach later blocks, as a service's does (VIP-55)", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-durable-test-"))
  // `Deploy` has no `export`: the second block compiles only if the project
  // exports it from the first file as well as importing it into the second.
  const page = [
    "```vibe", "// experimental: builtins", "task Deploy {", "  effect call(build: string): string!never { return build }", "}",
    "export workflow Release {", "  effect call(build: string) { return try Deploy(build) }", "}", "```",
    "```vibe", "// experimental: builtins", "const layer = Release.layer", "const schemas = Deploy.schemas", "```"
  ].join("\n")
  try {
    const blocks = extract(page)
    const { filenames } = writeProject(join(root, "project"), blocks)
    const second = readFileSync(join(root, "project", filenames.get(blocks[1].number)!), "utf8")
    expect(second).toContain(`import { Deploy, Release } from "./${filenames.get(blocks[0].number)}"`)
    mkdirSync(join(root, "pages"))
    writeFileSync(join(root, "pages", "page.md"), page)
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", join(root, "pages"), "--compiler", compiler, "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited])
    const report = JSON.parse(readFileSync(output, "utf8"))
    expect({ status, blocks: report.pages[0].blocks.map((b: { status: string; diagnostics: { code: string; message: string }[] }) => [b.status, b.diagnostics]), stdout: status === 0 ? "" : stdout }).toEqual({ status: 0, blocks: [["ok", []], ["ok", []]], stdout: "" })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("blankLiterals keeps code and line breaks and blanks what strings, templates and comments hold", () => {
  const source = "const a = `x\ntask Deploy ${b ? `y ${c}` : { d: 'task' }.d} z`\n/*\nworkflow Release\n*/\ntask Real { } // task Note\nconst s = \"error Lost\"\n"
  const blanked = blankLiterals(source)
  expect(blanked.length).toBe(source.length)
  expect(blanked.split("\n").length).toBe(source.split("\n").length)
  expect(blanked.replace(/ +/g, " ")).toBe("const a = ` \n ${b ? ` ${c}` : { d: ' ' }.d} `\n/*\n \n*/\ntask Real { } // \nconst s = \" \"\n")
})

test("a line of a template literal or a comment that starts with task or workflow declares nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-literal-test-"))
  // The first block declares only `prompt` and `note`. Reading `task Deploy` and `workflow Release`
  // as declarations would export two names the file does not define and import them into the second block.
  const page = [
    "```vibe", "export const prompt = `", "task Deploy the build to production", "`", "/*", "workflow Release runs every night", "*/", "export const note = 'x'", "```",
    "```vibe", "const Deploy = prompt.length", "const Release = note.length", "```"
  ].join("\n")
  try {
    const blocks = extract(page)
    const { filenames } = writeProject(join(root, "project"), blocks)
    const [first, second] = blocks.map(block => readFileSync(join(root, "project", filenames.get(block.number)!), "utf8"))
    expect(first).not.toMatch(/export \{[^}]*(Deploy|Release)/)
    expect(second).toContain(`import { prompt, note } from "./${filenames.get(blocks[0].number)}"`)
    mkdirSync(join(root, "pages"))
    writeFileSync(join(root, "pages", "page.md"), page)
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", join(root, "pages"), "--compiler", compiler, "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited])
    const report = JSON.parse(readFileSync(output, "utf8"))
    expect({ status, blocks: report.pages[0].blocks.map((b: { status: string; diagnostics: { code: string; message: string }[] }) => [b.status, b.diagnostics]), stdout: status === 0 ? "" : stdout }).toEqual({ status: 0, blocks: [["ok", []], ["ok", []]], stdout: "" })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("blankLiterals reads a regex literal as one literal, so a backtick or a comment opener inside it starts nothing", () => {
  const blanked = (source: string) => blankLiterals(source).replace(/ +/g, " ")
  // A backtick in a regex is not a template, and `/*` in a regex is not a comment.
  expect(blanked("const tick = /`/\ntask Deploy { }\n")).toBe("const tick = / /\ntask Deploy { }\n")
  expect(blanked("const strip = /\\/*$/\nerror Lost { }\n")).toBe("const strip = / /\nerror Lost { }\n")
  // A slash inside a character class does not end the regex, and flags are code.
  expect(blanked("const r = /[/`]+/g.test(s)\ntask A { }\n")).toBe("const r = / /g.test(s)\ntask A { }\n")
  expect(blanked("if (ok) return /`/.test(s)\nworkflow B { }\n")).toBe("if (ok) return / /.test(s)\nworkflow B { }\n")
  // After a value, a slash divides: nothing between two of them is blanked.
  expect(blanked("const half = total / 2 / n\nconst q = (a + b) / c[0] / `x`.length\n")).toBe("const half = total / 2 / n\nconst q = (a + b) / c[0] / ` `.length\n")
  // A slash with no closing slash on its line is not a regex, and blanks nothing past it.
  expect(blanked("const x = [\n  / 2\n]\ntask C { }\n")).toBe("const x = [\n / 2\n]\ntask C { }\n")
  const source = "const tick = /`/\nconst strip = /\\/*$/\ntask Deploy { }\n"
  expect(blankLiterals(source).length).toBe(source.length)
})

test("a declaration after a regex literal that holds a backtick or a comment opener reaches later blocks", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-regex-test-"))
  // Reading the backtick as a template, or `/*` as a comment, blanks `task Deploy` and
  // `error Lost` to the end of the block, and the second block gets no import for them.
  const page = [
    "```vibe", "// experimental: builtins", "const tick = /`/", "const strip = /\\/*$/", "task Deploy {", "  effect call(build: string): string!never { return build.replace(tick, '').replace(strip, '') }", "}", "error Lost { }", "```",
    "```vibe", "// experimental: builtins", "const schemas = Deploy.schemas", "const lost = new Lost()", "```"
  ].join("\n")
  try {
    const blocks = extract(page)
    const { filenames } = writeProject(join(root, "project"), blocks)
    const second = readFileSync(join(root, "project", filenames.get(blocks[1].number)!), "utf8")
    expect(second).toContain(`import { tick, strip, Deploy, Lost } from "./${filenames.get(blocks[0].number)}"`)
    mkdirSync(join(root, "pages"))
    writeFileSync(join(root, "pages", "page.md"), page)
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", join(root, "pages"), "--compiler", compiler, "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [stdout, status] = await Promise.all([new Response(child.stdout).text(), child.exited])
    const report = JSON.parse(readFileSync(output, "utf8"))
    expect({ status, blocks: report.pages[0].blocks.map((b: { status: string; diagnostics: { code: string; message: string }[] }) => [b.status, b.diagnostics]), stdout: status === 0 ? "" : stdout }).toEqual({ status: 0, blocks: [["ok", []], ["ok", []]], stdout: "" })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("repeated captions stay independent and cannot overwrite a named file", () => {
  const blocks = extract("```vibe\n// main.vibe\nconst a = 1\n```\n```vibe\n// main.vibe\nconst a = 2\n```\n```vibe\n// block-1.vibe\nconst b = 3\n```")
  expect([...blockFilenames(blocks).values()]).toEqual(["block-1-2.vibe", "block-2.vibe", "block-1.vibe"])
})

test("checks named TypeScript companions and maps named-file errors to Markdown", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-named-test-"))
  try {
    writeFileSync(join(root, "page.md"), [
      "```ts", "// TypeScript (.ts)", "// launch-options.ts", "export const launchOptions: { code: number } = { code: 2 }", "```",
      "```vibe", "// main.vibe", "import { launchOptions } from './launch-options.ts'", "const code: number = launchOptions.code", "```",
      "```ts", "// TypeScript (.ts)", "// invalid.ts", "// expect-error: TS2322", "export const invalid: number = 'text'", "```",
      "```vibe", "// nested/check.vibe", "// expect-error: TS2322", "const wrong: number = 'text'", "```"
    ].join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", compiler, "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
    const report = JSON.parse(readFileSync(output, "utf8"))
    expect(report.totals).toMatchObject({ blocks: 4, ok: 4, fragment: 0, fail: 0 })
    expect(report.pages[0].blocks[2].diagnostics[0].line).toBe(15)
    expect(report.pages[0].blocks[3].diagnostics[0].line).toBe(20)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test("compiles a vibe fence as VibeLang and a ts fence as TypeScript", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-language-test-"))
  try {
    writeFileSync(join(root, "page.md"), [
      "```vibe", "error Missing { id: string }", "```",
      "```ts", "// expect-error: TS1434", "error Missing { id: string }", "```"
    ].join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", compiler, "--json", output], { stdout: "pipe", stderr: "pipe" })
    const [, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
    expect(JSON.parse(readFileSync(output, "utf8")).totals).toMatchObject({ blocks: 2, ok: 2, fail: 0 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test("markdownPages skips the built site, which holds each page's Markdown copy", () => {
  const root = mkdtempSync(join(tmpdir(), "check-snippets-pages-"))
  try {
    for (const path of ["a.md", "guide/b.md", "site/a.md", "site/spec/c.md", "guide/site/d.md"]) {
      mkdirSync(join(root, path, ".."), { recursive: true })
      writeFileSync(join(root, path), "# Page\n")
    }
    expect(markdownPages(root).map(p => relative(root, p))).toEqual(["a.md", "guide/b.md", "guide/site/d.md"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


test("extracts exact output fences and inline output, with optional run expressions", () => {
  const blocks = extract([
    "```vibe", "// run: try Console.log(greet())", "function greet() { return 'hello' }", "```", "",
    "~~~output", "hello", "  indented  ", "~~~",
    "```vibe", "export function main() { Console.log('a'); Console.log('b') }", "// Output: a", "// Output: b", "```",
    "```vibe", "const silent = 1", "// Output:", "```",
    "```vibe", "const displayOnly = 1", "```", "```out", "not checked", "```"
  ].join("\n"))
  expect(blocks.map(b => [b.run, b.output])).toEqual([
    ["try Console.log(greet())", "hello\n  indented  "], [undefined, "a\nb"], [undefined, ""], [undefined, undefined]
  ])
})

test("rejects ambiguous output and run markers without an assertion", () => {
  expect(() => extract("```vibe\n// Output: a\n```\n```output\na\n```")).toThrow("both")
  expect(() => extract("```vibe\n// run: work()\nfunction work() {}\n```")).toThrow("output")
})

// Exercise the real compiler, emitted JavaScript, local runtime, and Node.
// Intentionally wrong output and a live fiber must fail instead of passing a
// compile-only check. An unrelated expected error must not block emission.
test("runs marked blocks and reports output mismatches, exits, timeouts, and unrun fragments", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-run-test-"))
  try {
    const pages: Record<string, string[]> = {
      "pass": [
        "```vibe", "// expect-error: TS2322", "const wrong: number = 'text'", "```",
        "```vibe", "import { missingFixture } from './missing.vibe'", "function incomplete() { return missingFixture() }", "```",
        "```vibe", "// names.vibe", "function salutation() { return 'Hello' }", "export function name() { return 'Ada' }", "```",
        "```vibe", "// run: try Console.log(greet())", "function greet() { return `${salutation()}, ${name()}!` }", "```",
        "```output", "Hello, Ada!", "```",
        "```vibe", "export effect function main() { try Console.log('native entry') }", "await runPromise(main())", "// Output: native entry", "```",
        "```ts", "// TypeScript (.ts)", "// plain.ts", "console.log('plain entry')", "// Output: plain entry", "```"
      ],
      "pending": ["```ts", "// TypeScript (.ts)", "// pending.ts", "// run: return new Promise<void>(() => {})", "export const value = 1", "// Output:", "```"],
      "mismatch": ["```vibe", "export effect function main() { try Console.log('actual') }", "await runPromise(main())", "// Output: claimed", "```"],
      "exit": ["```vibe", "export effect function main() { try Effect.die('failure') }", "await runPromise(main())", "// Output:", "```"],
      "fragment": ["```vibe", "// fragment", "missing()", "// Output: impossible", "```"],
      "expected": ["```vibe", "// expect-error: TS2322", "const invalid: number = 'text'", "// Output:", "```"],
      "compile": ["```vibe", "// run: missing()", "const valid = 1", "// Output:", "```"]
    }
    for (const [name, lines] of Object.entries(pages)) writeFileSync(join(root, `${name}.md`), lines.join("\n"))
    const output = join(root, "report.json")
    const { stdout, stderr, status } = await runSnippets(root, compiler, output)
    expect({ status, stderr }).toEqual({ status: 1, stderr: "" })
    const report = JSON.parse(readFileSync(output, "utf8"))
    const page = (name: string) => report.pages.find((p: any) => p.page.endsWith(`/${name}.md`)).blocks
    if (page("pass").some((b: any) => b.status === "fail")) console.log(JSON.stringify(page("pass").map((b: any) => ({ number: b.number, reason: b.reason, execution: b.execution })), null, 2))
    expect(page("pass").map((b: any) => b.status)).toEqual(["ok", "fragment", "ok", "ok", "ok", "ok"])
    expect(page("pass").slice(3).map((b: any) => b.execution.stdout)).toEqual(["Hello, Ada!\n", "native entry\n", "plain entry\n"])
    expect(page("pending")[0]).toMatchObject({ status: "fail", execution: { phase: "run", status: "failed" } })
    expect(page("pending")[0].execution.exitCode).not.toBe(0)
    expect(page("mismatch")[0]).toMatchObject({ status: "fail", reason: expect.stringContaining("stdout mismatch"), execution: { stdout: "actual\n", expectedStdout: "claimed" } })
    expect(page("exit")[0]).toMatchObject({ status: "fail", execution: { exitCode: 1 } })
    expect(page("fragment")[0]).toMatchObject({ status: "fail", reason: expect.stringContaining("cannot run") })
    expect(page("expected")[0]).toMatchObject({ status: "fail", reason: expect.stringContaining("cannot run") })
    expect(page("compile")[0]).toMatchObject({ status: "fail", execution: { phase: "compile" } })
    expect(stdout).toContain('"passed":3')
    // Give real entries the normal startup budget. Only the deliberate live
    // fiber uses a short timeout; busy CI hosts can take over three seconds
    // to load a native entry's platform runtime.
    writeFileSync(join(root, "timeout.md"), ["```vibe", "import * as NodeRuntime from '@effect/platform-node/NodeRuntime'", "export effect function main() { try Effect.never }", "NodeRuntime.runMain(main())", "// Output:", "```"].join("\n"))
    const timeoutReport = join(root, "timeout.json")
    const { stderr: timeoutStderr, status: timeoutStatus } = await runSnippets(root, compiler, timeoutReport, { filter: "timeout.md", deadline: hangingBlockDeadline })
    expect({ status: timeoutStatus, stderr: timeoutStderr }).toEqual({ status: 1, stderr: "" })
    expect(JSON.parse(readFileSync(timeoutReport, "utf8")).pages[0].blocks[0]).toMatchObject({ status: "fail", execution: { timedOut: true } })
  } finally { rmSync(root, { recursive: true, force: true }) }
}, runTestLimit)


// A block took over 10 s on a loaded host (five did in one full run of the user docs), so a run
// that names no --timeout must give a block the same deadline as the tests do.
test("a run without --timeout lets a block take longer than 10 seconds", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-default-timeout-test-"))
  try {
    writeFileSync(join(root, "slow.md"), ["```vibe", "export effect function main() {", "  try Effect.sleep(10500)", "  try Console.log('late')", "}", "await runPromise(main())", "// Output: late", "```"].join("\n"))
    const report = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", compiler, "--run", "--json", report], { stdout: "pipe", stderr: "pipe" })
    const [stderr, status] = await Promise.all([new Response(child.stderr).text(), child.exited, new Response(child.stdout).text()])
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
    expect(JSON.parse(readFileSync(report, "utf8")).pages[0].blocks[0]).toMatchObject({ status: "ok", execution: { stdout: "late\n" } })
  } finally { rmSync(root, { recursive: true, force: true }) }
}, runTestLimit)

test("output normalization preserves spaces and extra blank lines", () => {
  expect(normalizeOutput("one\r\ntwo\r\n")).toBe("one\ntwo")
  expect(normalizeOutput("one \n\n")).toBe("one \n")
  expect(normalizeOutput("  one  ")).toBe("  one  ")
  expect(normalizeOutput("")).toBe("")
})

test("runs Effect Vitest snippets, shared assertions, and run headers in a test context", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-vitest-test-"))
  try {
    writeFileSync(join(root, "pass.md"), [
      "```vibe", 'import { assert, it } from "@effect/vitest"', 'import { TestClock } from "effect/testing"',
      'function check(value: number) { assert.strictEqual(value, 42) }',
      'it.effect("virtual sleep", effect () => { const worker = fork { try sleep("1 hour"); return 42 }; try TestClock.adjust("1 hour"); check(join worker) })',
      '// Output:', "```",
      "```vibe", '// run: check(42); try Console.log("checked")', 'function example() { return 42 }', '// Output: checked', "```"
    ].join("\n"))
    writeFileSync(join(root, "failure.md"), [
      "```vibe", 'import { assert, it } from "@effect/vitest"',
      'it.effect("reports assertion failures", effect () => { try Effect.try(() => assert.strictEqual(1, 2)) })', '// Output:', "```"
    ].join("\n"))
    writeFileSync(join(root, "literal.md"), [
      "```ts", "// TypeScript (.ts)", "// literal.ts", 'console.log("@effect/vitest")', '// Output: @effect/vitest', "```"
    ].join("\n"))
    const output = join(root, "report.json")
    const { stderr, status } = await runSnippets(root, compiler, output)
    expect({ status, stderr }).toEqual({ status: 1, stderr: "" })
    const report = JSON.parse(readFileSync(output, "utf8"))
    const pass = report.pages.find((p: any) => p.page.endsWith("/pass.md")).blocks
    expect(pass.map((b: any) => [b.execution.status, b.reason])).toEqual([["passed", undefined], ["passed", undefined]])
    expect(pass[1].execution.stdout).toBe("checked\n")
    const literal = report.pages.find((p: any) => p.page.endsWith("/literal.md")).blocks[0]
    expect(literal.execution.status).toBe("passed")
    expect(literal.execution.stdout).toBe("@effect/vitest\n")
    const failure = report.pages.find((p: any) => p.page.endsWith("/failure.md")).blocks[0]
    expect(failure.execution.exitCode).not.toBe(0)
    // vitest's assert throws, so the snippet runs it through Effect.try and
    // the failed assertion fails the test with UnknownError.
    expect(failure.execution.stderr).toContain("UnknownError")
    // Only this block hangs, so only its run has the short deadline.
    writeFileSync(join(root, "pending.md"), [
      "```ts", "// TypeScript (.ts)", "// pending.ts", '// run: return new Promise<void>(() => {})',
      'import { it } from "@effect/vitest"', 'import { Effect } from "effect"',
      'it.effect("baseline", () => Effect.void)', '// Output:', "```"
    ].join("\n"))
    const pendingReport = join(root, "pending.json")
    const hanging = await runSnippets(root, compiler, pendingReport, { filter: "pending.md", deadline: hangingBlockDeadline })
    expect({ status: hanging.status, stderr: hanging.stderr }).toEqual({ status: 1, stderr: "" })
    const pending = JSON.parse(readFileSync(pendingReport, "utf8")).pages[0].blocks[0]
    expect(pending.execution).toMatchObject({ phase: "run", status: "failed", timedOut: true })
    expect(pending.execution.exitCode).not.toBe(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
}, runTestLimit)

test("the starter and agent onboarding wrapper examples compile", () => {
  const repo = resolve(import.meta.dir, "../..")
  const pages = markdownPages(join(repo, "docs/user"))
  for (const file of ["docs/user/llms-essentials.md", "templates/app/AGENTS.md"]) {
    expect(pages).toContain(join(repo, file))
    const blocks = extract(readFileSync(join(repo, file), "utf8"), { inlineExamples: true })
    const wrappers = blocks.filter(b => b.firstLine.startsWith("try tryPromise(") || b.firstLine.startsWith("try Effect.try("))
    expect(wrappers).toHaveLength(2)
    expect(wrappers.every(b => !b.pending && !b.fragment)).toBe(true)
    const input = blocks.find(b => b.filename === "wrapper-input.ts")!
    const root = mkdtempSync(join(tmpdir(), "docs-inline-wrappers-"))
    const project = join(root, "project")
    try {
      writeProject(project, [input, ...wrappers])
      linkModules(project)
      const result = Bun.spawnSync([compiler, "-p", "tsconfig.json", "--pretty", "false"], { cwd: project })
      expect({ status: result.exitCode, output: result.stdout.toString() + result.stderr.toString() }).toEqual({ status: 0, output: "" })
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test("the user docs check includes the README, so a stale pending marker there fails", () => {
  const repo = resolve(import.meta.dir, "../..")
  expect(markdownPages(join(repo, "docs/user"))).toContain(join(repo, "README.md"))
})

test("the user docs check includes the skill agents load, so its examples compile", () => {
  const repo = resolve(import.meta.dir, "../..")
  expect(selectedMarkdownPages(join(repo, "docs/user"), "")).toContain(join(repo, "packages/compiler/skills/vibelang/SKILL.md"))
})

test("snippet projects share the Effect resolved from an npm-installed runtime", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-installed-runtime-"))
  const previous = process.env.VIBELANG_RUNTIME_DIR
  try {
    const runtime = join(root, "node_modules/vibelang-runtime")
    const effect = join(root, "node_modules/effect")
    mkdirSync(join(runtime, "dist"), { recursive: true })
    mkdirSync(effect, { recursive: true })
    writeFileSync(join(runtime, "package.json"), '{"name":"vibelang-runtime","type":"module","exports":{".":"./dist/index.js"}}')
    writeFileSync(join(runtime, "dist/index.d.ts"), "export {}")
    writeFileSync(join(effect, "package.json"), '{"name":"effect","version":"4.0.5"}')
    process.env.VIBELANG_RUNTIME_DIR = runtime
    const project = join(root, "page")
    linkModules(project)
    expect(realpathSync(join(project, "node_modules/effect"))).toBe(realpathSync(effect))
    expect(realpathSync(join(project, "node_modules/vibelang-runtime"))).toBe(realpathSync(runtime))

    const conflicting = join(root, "conflicting")
    mkdirSync(join(conflicting, "node_modules"), { recursive: true })
    const other = join(root, "other-effect")
    mkdirSync(other)
    writeFileSync(join(other, "package.json"), '{"name":"effect","version":"4.0.5"}')
    symlinkSync(other, join(conflicting, "node_modules/effect"))
    expect(() => linkModules(conflicting)).toThrow(/Conflicting Effect copies/)
  } finally {
    if (previous === undefined) delete process.env.VIBELANG_RUNTIME_DIR
    else process.env.VIBELANG_RUNTIME_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})

test("Node ambient types are opt-in through a snippet header", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-types-test-"))
  try {
    const defaults = join(root, "defaults")
    writeProject(defaults, extract("```vibe\nfunction sample() { return 1 }\n```"))
    expect(JSON.parse(readFileSync(join(defaults, "tsconfig.json"), "utf8")).compilerOptions.types).toEqual([])
    const node = join(root, "node")
    writeProject(node, extract('```vibe\n// types: node\nmodule files { import { lstatSync } from "node:fs"; export const stat = lstatSync }\n```'))
    expect(JSON.parse(readFileSync(join(node, "tsconfig.json"), "utf8")).compilerOptions.types).toEqual(["node"])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("the closing export list leaves out listed exports and module names", () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-exports-"))
  try {
    const dir = join(root, "project")
    const blocks = extract([
      "```vibe", "module pem {", "  export function b(message: string): string { throw new Error(message) }", "}",
      "import { b } from pem", "export { b }", "```",
      "```vibe", "const a = 1", "export { a as c }", "```",
      "```vibe", "export const value = b(\"x\")", "```"
    ].join("\n"))
    const { filenames } = writeProject(dir, blocks)
    const [module, renamed, later] = blocks.map(block => readFileSync(join(dir, filenames.get(block.number)!), "utf8").trimEnd().split("\n"))
    expect(module.at(-1)).toBe("export {  }")
    expect(renamed.at(-1)).toBe("export { a }")
    expect(later.join("\n")).toMatch(/import \{[^}]*\bb\b[^}]*\} from /)
    expect(later.join("\n")).not.toMatch(/import \{[^}]*\bpem\b/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("a pending-decision line holds a block out with its topic beside its VIPs", () => {
  const [both, decision] = extract([
    "```vibe", "// pending: VIP-13", "// pending-decision: error-extends", "error A { code: string }", "```",
    "```vibe", "// pending-decision: catch-precedence", "const x = 1", "```"
  ].join("\n"))
  expect(both.pending).toEqual(["VIP-13", "decision:error-extends"])
  expect(decision.pending).toEqual(["decision:catch-precedence"])
  expect(decision.fragment).toBe(true)
})

test("a block importing a pending block's module waits for the same VIPs", () => {
  const blocks = extract([
    "```vibe", "// src/notifications.vibe", "// pending: VIP-1, VIP-5", "export effect notify() { return 1 }", "```",
    "```ts", "// src/host.ts", 'import { notify } from "./notifications.js"', "export const run = notify", "```",
    "```ts", "// src/other.ts", "export const two = 2", "```",
    "```ts", "// src/build.ts", 'export const load = () => import("./notifications.js")', "```"
  ].join("\n"))
  expect(blocks[1].pending).toEqual(["VIP-1", "VIP-5"])
  expect(blocks[1].fragment).toBe(true)
  expect(blocks[2].pending).toBeUndefined()
  expect(blocks[3].pending).toEqual(["VIP-1", "VIP-5"])
})

test("a block marked pending names its VIPs, stays out of the program and reports pending", () => {
  const [pending, ready] = extract(["```vibe", "// main.vibe", "// pending: VIP-1, VIP-5", "effect load(id: string) { return try fetchUser(id) }", "// Output: Ada", "```", "```vibe", "const x = 1", "```"].join("\n"))
  expect(pending.pending).toEqual(["VIP-1", "VIP-5"])
  expect(pending.filename).toBe("main.vibe")
  expect(ready.pending).toBeUndefined()
  expect(classify(pending, [diagnostic("TS1005")]).status).toBe("pending")
  const dir = join(mkdtempSync(join(tmpdir(), "pending-")), "project")
  writeProject(dir, [pending, ready], { omitFragments: true })
  const files: string[] = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8")).files
  expect(files.includes("main.vibe")).toBe(false)
  expect(files.length).toBe(1)
})

test("late-start documentation runs expose timer readiness and accept Deferred readiness", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-late-start-"))
  const previous = process.env.VIBELANG_LATE_START
  try {
    process.env.VIBELANG_LATE_START = "1"
    linkModules(root)
    const blocks = extract([
      "```vibe",
      "// run: try Console.log(try cleanup(false)); try Console.log(try cleanup(true))",
      'import { Deferred, Effect, Fiber } from "effect"',
      "effect function cleanup(wait: boolean) {",
      "  const started = try Deferred.make<void>()",
      "  let cleaned = false",
      "  const worker = try Effect.forkChild(Effect.ensuring(effect {",
      "    try Deferred.succeed(started, undefined)",
      "    try Effect.never",
      "  }, Effect.sync(() => { cleaned = true })))",
      "  if (wait) try Deferred.await(started)",
      '  else try Effect.sleep("5 millis")',
      "  try Fiber.interrupt(worker)",
      "  return cleaned",
      "}",
      "// Output: false",
      "// Output: true",
      "```"
    ].join("\n"))
    // runBlock bounds both compilation and execution, including child cleanup.
    const result = await runBlock(join(root, "run"), blocks,
      { ...blocks[0], status: "ok", diagnostics: [] }, compiler, 60_000)
    if (result.status !== "ok") console.log(result.reason, result.execution)
    expect(result.status).toBe("ok")
    expect(result.execution).toMatchObject({
      status: "passed", exitCode: 0, timedOut: false, stdout: "false\ntrue\n"
    })
  } finally {
    if (previous === undefined) delete process.env.VIBELANG_LATE_START
    else process.env.VIBELANG_LATE_START = previous
    rmSync(root, { recursive: true, force: true })
  }
}, 150_000)


for (const layout of [
  { name: "same depth", target: [], alias: [] },
  { name: "deeper target", target: ["nested", "deep"], alias: [] },
  { name: "deeper alias", target: [], alias: ["nested", "deep"] },
  { name: "both nested", target: ["nested"], alias: ["alias"] },
]) {
test("symlinked temporary directories (" + layout.name + ") retain snippet diagnostics and later pages", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "snippet-symlink-test-"))
  try {
    const actual = join(root, "physical", ...layout.target)
    const parent = join(root, ...layout.alias)
    mkdirSync(parent, { recursive: true })
    const linked = join(parent, "temporary alias Ω")
    const pages = join(root, "pages")
    mkdirSync(actual, { recursive: true })
    mkdirSync(pages)
    symlinkSync(actual, linked, "dir")
    writeFileSync(join(pages, "a.md"), ["```vibe", "const invalid: number = 'text'", "```"].join("\n"))
    writeFileSync(join(pages, "b.md"), ["```vibe", "export const valid = 1", "```"].join("\n"))
    const output = join(root, "report.json")
    const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", pages, "--compiler", compiler, "--json", output], {
      env: { ...process.env, TMPDIR: linked, TMP: linked, TEMP: linked },
      stdout: "pipe", stderr: "pipe"
    })
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ status, stderr }).toEqual({ status: 1, stderr: "" })
    const report = JSON.parse(readFileSync(output, "utf8"))
    expect(report.totals).toMatchObject({ pages: 2, blocks: 2, ok: 1, fail: 1 })
    expect(report.pages[0].blocks[0].diagnostics).toContainEqual(expect.objectContaining({ code: "TS2322", line: 2 }))
    expect(report.pages[1].blocks[0].status).toBe("ok")
    expect(stdout).toContain("TS2322")
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 30_000)
}

// A marker says the compiler refuses a block. Like a fuzz pending line, it goes
// in the commit that makes it false, or the examples behind it stop being checked.
test("a pending marker stands only while the compiler refuses its block", async () => {
  const root = mkdtempSync(join(tmpdir(), "snippet-stale-"))
  try {
    const pages: Record<string, string[]> = {
      stale: ["```vibe", "// pending: VIP-1", "const takes = 1", "```"],
      refused: ["```vibe", "// pending: VIP-1", "const wrong: number = 'text'", "```"],
      // The syntax error stops semantic checks across the program, so the type
      // error beside it reads as clean until a later round drops it.
      hidden: [
        "```vibe", "// pending: VIP-1", "const = 1", "```",
        "```vibe", "// pending: VIP-1", "const wrong: number = 'text'", "```",
        "```vibe", "// pending: VIP-1", "const takes = 1", "```"
      ],
      output: ["```vibe", "// pending: VIP-1", "export effect function main() { try Console.log('actual') }", "await runPromise(main())", "// Output: claimed", "```"],
      printed: ["```vibe", "// pending: VIP-1", "export effect function main() { try Console.log('claimed') }", "await runPromise(main())", "// Output: claimed", "```"],
      // waits imports a block the compiler takes, but fails itself, so the marker it inherits stays.
      imported: [
        "```vibe", "// lib.vibe", "// pending: VIP-1", "export const value = 1", "```",
        "```vibe", '// uses.vibe', 'import { value } from "./lib.vibe"', "const wrong: string = value", "```"
      ],
      fragment: ["```vibe", "// fragment", "// pending: VIP-1", "const opted = 1", "```"]
    }
    for (const [name, lines] of Object.entries(pages)) writeFileSync(join(root, `${name}.md`), lines.join("\n"))
    const report = join(root, "report.json")
    let checks = 0
    const check = async (...flags: string[]) => {
      const phase = ++checks === 1 ? "classify" : flags.includes("--retire-pending") ? "retire" : "verify"
      const started = performance.now()
      console.info("[pending-markers]", phase, "start")
      const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root, "--compiler", compiler, "--json", report, ...flags], { stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      console.info("[pending-markers]", phase, { elapsedMs: Math.round(performance.now() - started), status,
        stdoutBytes: new TextEncoder().encode(stdout).length, stderrBytes: new TextEncoder().encode(stderr).length })
      const page = (name: string) => JSON.parse(readFileSync(report, "utf8")).pages.find((p: any) => p.page.endsWith(`/${name}.md`)).blocks.map((b: any) => b.status)
      return { status, stderr, page }
    }

    const found = await check()
    expect({ status: found.status, stderr: found.stderr }).toEqual({ status: 1, stderr: "" })
    expect(found.page("stale")).toEqual(["fail"])
    expect(found.page("refused")).toEqual(["pending"])
    expect(found.page("hidden")).toEqual(["pending", "pending", "fail"])
    expect(found.page("output")).toEqual(["pending"])
    expect(found.page("printed")).toEqual(["fail"])
    expect(found.page("imported")).toEqual(["pending", "pending"])
    expect(found.page("fragment")).toEqual(["pending"])

    expect((await check("--retire-pending")).status).toBe(0)
    expect(readFileSync(join(root, "stale.md"), "utf8")).toBe(["```vibe", "const takes = 1", "```"].join("\n"))
    expect(readFileSync(join(root, "hidden.md"), "utf8")).toBe(pages.hidden.slice(0, 8).concat("```vibe", "const takes = 1", "```").join("\n"))
    expect(readFileSync(join(root, "refused.md"), "utf8")).toBe(pages.refused.join("\n"))

    const again = await check()
    expect({ status: again.status, stderr: again.stderr }).toEqual({ status: 0, stderr: "" })
    expect(again.page("stale")).toEqual(["ok"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 120_000)

test("an experimental header opts the page's program in to that feature only", () => {
  const blocks = extract('```vibe\n// experimental: builtins\nexport const fuzz = Experimental.Fuzz\n```\n\n```vibe\nexport const one = 1\n```')
  expect(blocks[0].experimental).toEqual(["builtins"])
  expect(blocks[1].experimental).toBeUndefined()
  expect(experimentalSection(blocks)).toEqual({ vibe: { experimental: ["builtins"] } })
  expect(experimentalSection([blocks[1]])).toEqual({})
})

test("a fenced native source captioned with its filename is a companion file of the page", () => {
  const page = "```c\n// math.c\nint add_i32(int a, int b) { return a + b; }\n```\n\n```c\nint uncaptioned(void);\n```\n\n```rust\n// lib/sum.rs\n#[no_mangle] pub extern \"C\" fn sum() {}\n```\n"
  expect(nativeSources(page)).toEqual([
    { filename: "math.c", source: "// math.c\nint add_i32(int a, int b) { return a + b; }" },
    { filename: "lib/sum.rs", source: "// lib/sum.rs\n#[no_mangle] pub extern \"C\" fn sum() {}" }
  ])
  expect(() => nativeSources("```c\n// ../math.c\nint f(void);\n```\n")).toThrow(/Invalid snippet filename/)
  expect(() => nativeSources("```zig\n// math.c\nexport fn f() void {}\n```\n")).toThrow(/names math\.c/)
})

test("a page's native source is beside its blocks, so an ffi import is checked against it", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "snippet-native-"))
  try {
    const c = "```c\n// math.c\n#include <stdint.h>\nint32_t add_i32(int32_t a, int32_t b) { return a + b; }\n```\n\n"
    const page = (call: string) => c + "```vibe\n// app.vibe\nimport { add_i32 } from \"./math.c\" with { type: \"ffi\" }\nexport const sum: number = " + call + "\n```\n"
    const run = async (markdown: string) => {
      writeFileSync(join(root, "page.md"), markdown)
      const child = Bun.spawn(["bun", join(import.meta.dir, "check-snippets.ts"), "--root", root], { cwd: join(import.meta.dir, "../.."), stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      return { output: stdout + stderr, code }
    }
    const good = await run(page("add_i32(1, 2)"))
    expect(good.output).toContain('"fail":0')
    expect(good.code).toBe(0)
    const bad = await run(page("add_i32(1)"))
    expect(bad.output).toMatch(/EK8103/)
    expect(bad.output).not.toMatch(/no such file or directory/)
    expect(bad.code).toBe(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 120_000)
