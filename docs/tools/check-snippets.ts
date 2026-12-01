// Run from the repository root: bun docs/tools/check-snippets.ts
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, posix, relative, resolve } from "node:path"
import { createRequire } from "node:module"

const repo = resolve(import.meta.dir, "../..")
// A warning is a diagnostic too: an example that draws one fails unless its
// header expects it, so the docs never teach a form the compiler flags.
export type Diagnostic = { code: string; message: string; line?: number; column?: number; severity?: "warning" }
export type Block = { number: number; line: number; endLine?: number; language: "vibe" | "ts"; source: string; filename?: string; types?: string[]; experimental?: string[]; firstLine: string; expected: string[]; fragment: boolean; comparison?: boolean; warns?: string[]; gap?: string; output?: string; run?: string; pending?: string[]; marker?: number; inherited?: boolean; imports?: string[] }
export type Result = Block & { status: "ok" | "fragment" | "pending" | "compiler-gap" | "fail"; diagnostics: Diagnostic[]; reason?: string; execution?: Execution }
export type Execution = { phase: "compile" | "run"; status: "passed" | "failed"; expectedStdout: string; stdout: string; stderr: string; exitCode: number; timedOut: boolean }

// A native source an `import … with { type: "ffi" }` block reads: a c, zig,
// rust or go fence whose first line is a `// name.ext` caption. Every page
// project gets these files beside its blocks, so the compiler checks the
// import against the source the page shows. An uncaptioned fence is prose.
const nativeExtensions: Record<string, string> = { c: "c", zig: "zig", rust: "rs", rs: "rs", go: "go" }
export function nativeSources(markdown: string): { filename: string; source: string }[] {
  const lines = markdown.split(/\r?\n/)
  const sources: { filename: string; source: string }[] = []
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/.exec(lines[i])
    if (!fence) continue
    const body: string[] = []
    const close = new RegExp(`^\\s{0,3}${fence[1][0]}{${fence[1].length},}\\s*$`)
    while (++i < lines.length && !close.test(lines[i])) body.push(lines[i])
    const extension = nativeExtensions[fence[2].trim().split(/\s+/)[0]]
    const filename = extension && /^\s*\/\/\s+((?:[\w.-]+\/)*[\w.-]+\.\w+)\s*$/.exec(body[0] ?? "")?.[1]
    if (!filename) continue
    if (filename.split("/").some(part => part === "." || part === "..")) throw new Error(`Invalid snippet filename: ${filename}`)
    if (!filename.endsWith("." + extension)) throw new Error(`A ${fence[2].trim()} fence names ${filename}; the fence decides the language`)
    sources.push({ filename, source: body.join("\n") })
  }
  return sources
}

export function extract(markdown: string, options: { inlineExamples?: boolean } = {}): Block[] {
  const lines = markdown.split(/\r?\n/)
  const blocks: Block[] = []
  let number = 0
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/.exec(lines[i])
    if (!fence) continue
    const start = i + 1
    const body: string[] = []
    const close = new RegExp(`^\\s{0,3}${fence[1][0]}{${fence[1].length},}\\s*$`)
    while (++i < lines.length && !close.test(lines[i])) body.push(lines[i])
    // The fence decides the language: ```vibe is VibeLang and ```ts is
    // TypeScript. Effect comparisons are checked too; fragments opt out explicitly.
    const [lang, role] = fence[2].trim().split(/\s+/)
    if (lang !== "vibe" && lang !== "ts") continue
    const language = lang
    number++
    const filename = body.slice(0, 2).map(line => /^\s*\/\/\s+((?:[\w.-]+\/)*[\w.-]+\.(?:vibe|ts))\s*$/.exec(line)?.[1]).find(Boolean)
    if (filename?.split("/").some(part => part === "." || part === "..")) throw new Error(`Invalid snippet filename: ${filename}`)
    if (filename && !filename.endsWith(`.${language}`)) throw new Error(`${language === "ts" ? "A ts" : "A vibe"} fence names ${filename}; the fence decides the language`)
    // A TypeScript example without a filename, such as a framework's config, opts out.
    if (language === "ts" && /^\s*\/\/ TypeScript \(\.ts\)/.test(body[0] ?? "") && !filename) continue
    const headers: string[] = []
    for (const line of body) {
      if (!/^\s*\/\//.test(line)) break
      headers.push(line)
    }
    const header = headers.join("\n")
    const inline = body.flatMap(line => {
      const match = /^\s*\/\/ Output: ?(.*)$/.exec(line)
      return match ? [match[1]] : []
    })
    let next = i + 1
    while (next < lines.length && !lines[next].trim()) next++
    const outputFence = /^\s{0,3}(`{3,}|~{3,})output\s*$/.exec(lines[next] ?? "")
    let output = inline.length ? inline.join("\n") : undefined
    if (outputFence) {
      if (inline.length) throw new Error(`Block ${number} declares both inline and fenced output`)
      const end = new RegExp(`^\\s{0,3}${outputFence[1][0]}{${outputFence[1].length},}\\s*$`)
      const expected: string[] = []
      while (++next < lines.length && !end.test(lines[next])) expected.push(lines[next])
      if (next === lines.length) throw new Error(`Unclosed output fence for block ${number}`)
      output = expected.join("\n")
    }
    const run = header.match(/\/\/ run:\s*([^\n]+)/)?.[1]
    // A case the VIPs leave open names its topic in a pending-decision line.
    const decisions = header.match(/\/\/ pending-decision:\s*([^\n]+)/)?.[1].split(/[\s,]+/).filter(Boolean).map(topic => `decision:${topic}`)
    const vips = header.match(/\/\/ pending:\s*([^\n]+)/)?.[1].split(/[\s,]+/).filter(Boolean)
    const pending = vips || decisions ? [...vips ?? [], ...decisions ?? []] : undefined
    const marker = pending ? start + 1 + headers.findIndex(line => /^\s*\/\/ pending(?:-decision)?:/.test(line)) : undefined
    if (run && output === undefined) throw new Error(`Block ${number} has a run marker without expected output`)
    blocks.push({ number, line: start + 1, endLine: i + 1, language, source: body.join("\n"), filename, output, run,
      types: header.match(/\/\/ types:\s*([^\n]+)/)?.[1].split(/[\s,]+/).filter(Boolean),
      // An example of experimental code from an open proposal names its
      // vibe.experimental feature; the page's program opts in (VIP-30, clarified).
      experimental: header.match(/\/\/ experimental:\s*([^\n]+)/)?.[1].split(/[\s,]+/).filter(Boolean),
      firstLine: body.find(l => l.trim() && !/^\s*\/\//.test(l)) ?? body[0] ?? "",
      expected: [...header.matchAll(/\/\/ expect-(?:error|warning):\s*([^\n]+)/g)].flatMap(m => [...m[1].matchAll(/(?:EK|TS)\d+/g)].map(c => c[0])),
      warns: [...header.matchAll(/\/\/ expect-warning:\s*([^\n]+)/g)].flatMap(m => [...m[1].matchAll(/(?:EK|TS)\d+/g)].map(c => c[0])),
      comparison: lang === "ts" && role === "effect",
      // A block written in a form the compiler doesn't implement yet names the
      // VIPs it waits for; it stays out of the program, as a fragment does.
      fragment: /\/\/ fragment\s*(?:$|\n)/.test(header) || pending !== undefined,
      pending,
      marker: /\/\/ fragment\s*(?:$|\n)/.test(header) ? undefined : marker,
      gap: header.match(/\/\/ compiler-gap:\s*([^\n]+)/)?.[1] })
  }

  // These inline examples are copied into new apps. Give f and load imported
  // TypeScript implementations and x a local binding, exactly as readers use them.
  if (options.inlineExamples) {
    const line = lines.findIndex(line => line.startsWith("- Plain and `async` functions are TypeScript's."))
    if (line < 0) throw new Error("Missing onboarding wrapper examples")
    const examples = [...lines[line].matchAll(/\x60(try (?:tryPromise|Effect\.try)\([^\x60]+)\x60/g)]
    if (examples.length !== 2) throw new Error("Expected tryPromise and Effect.try onboarding examples")
    const add = (source: string, firstLine: string, filename?: string, language: "vibe" | "ts" = "vibe") =>
      blocks.push({ number: ++number, line: line + 1, language, source, firstLine, filename, expected: [], fragment: false })
    add("export function f(x: number): number { return x + 1 }\nexport async function load(): Promise<number> { return 1 }",
      "TypeScript wrapper input", "wrapper-input.ts", "ts")
    for (const [, expression] of examples) add(
      'import { f, load } from "./wrapper-input.ts"; effect function wrapperExample() { const x = 1; return ' + expression + ' }',
      expression)
  }
  // A block that imports a pending block's module can't compile or run without
  // it, so it waits for the same VIPs.
  const stem = (file: string) => file.replace(/\.(?:vibe|ts)$/, "")
  const waiting = new Map(blocks.filter(b => b.pending && b.filename).map(b => [stem(b.filename!), b.pending!]))
  for (let changed = waiting.size > 0; changed;) {
    changed = false
    for (const block of blocks.filter(b => !b.pending)) {
      const from = posix.dirname(block.filename ?? "block")
      const vips = [...block.source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*)["']\.\/([\w./-]+)\.(?:js|vibe|ts)["']/g)]
        .flatMap(m => waiting.get(posix.join(from, m[1])) ?? [])
      if (!vips.length) continue
      const imports = [...block.source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*)["']\.\/([\w./-]+)\.(?:js|vibe|ts)["']/g)].map(m => posix.join(from, m[1]))
      Object.assign(block, { pending: [...new Set(vips)], fragment: true, inherited: true, imports })
      if (block.filename) waiting.set(stem(block.filename), block.pending!)
      changed = true
    }
  }
  return blocks
}

// Repeated captions describe independent examples, so keep their numbered files.
// Unique complete captions are source files; fragments cannot reserve their names.
export function blockFilenames(blocks: Block[]): Map<number, string> {
  const counts = new Map<string, number>()
  for (const block of blocks) if (block.filename && !block.fragment) counts.set(block.filename, (counts.get(block.filename) ?? 0) + 1)
  const used = new Set([...counts].filter(([, count]) => count === 1).map(([name]) => name))
  return new Map(blocks.map(block => {
    if (block.filename && !block.fragment && counts.get(block.filename) === 1) return [block.number, block.filename]
    let filename = `block-${block.number}.${block.language}`
    for (let suffix = 2; used.has(filename); suffix++) filename = `block-${block.number}-${suffix}.${block.language}`
    used.add(filename)
    return [block.number, filename]
  }))
}

function localImport(from: string, to: string): string {
  const path = relative(dirname(from), to).replaceAll("\\", "/")
  return path.startsWith(".") ? path : "./" + path
}

// A block that expects only warnings compiles, runs and declares names as any
// other block does; one that expects an error deliberately fails.
export function failsOnPurpose(block: Block): boolean {
  return block.expected.some(code => !(block.warns ?? []).includes(code))
}

function missing(d: Diagnostic) {
  return d.code === "TS2304" || d.code === "TS2552" ||
    (d.code === "TS2307" && /module ['"]\.{1,2}\//.test(d.message))
}

export function classify(block: Block, diagnostics: Diagnostic[]): Result {
  const codes = new Set(diagnostics.map(d => d.code))
  const absent = block.expected.filter(c => !codes.has(c))
  const unexpected = diagnostics.filter(d => !block.expected.includes(d.code))
  if (block.pending) return { ...block, diagnostics, status: "pending", reason: `Waits for ${block.pending.join(", ")}` }
  // A fragment is never checked, so a compiler-gap marker on it could never go stale.
  if (block.fragment && block.gap) return { ...block, diagnostics, status: "fail", reason: "A fragment's compiler-gap marker is never checked; remove the fragment or the marker" }
  if (block.fragment && block.expected.length) return { ...block, diagnostics, status: "fail", reason: "Expected diagnostics require a complete snippet; remove the fragment marker" }
  if (block.fragment) return { ...block, diagnostics, status: "fragment", reason: "Explicit fragment" }
  if (block.gap) {
    if (!absent.length && !unexpected.some(d => !missing(d))) return { ...block, diagnostics, status: "fail", reason: "Stale compiler-gap marker; remove it" }
    return { ...block, diagnostics, status: "compiler-gap", reason: absent.length ? `${block.gap}; missing ${absent.join(", ")}` : block.gap }
  }
  if (absent.length) return { ...block, diagnostics, status: "fail", reason: `Expected ${absent.join(", ")} was not reported` }
  return { ...block, diagnostics, status: unexpected.length === 0 ? "ok" : !block.comparison && unexpected.every(missing) ? "fragment" : "fail" }
}

export function parseDiagnostics(output: string): { file?: string; diagnostic: Diagnostic }[] {
  const result: { file?: string; diagnostic: Diagnostic }[] = []
  for (const line of output.split(/\r?\n/)) {
    const m = /^(.*)\((\d+),(\d+)\): (error|warning) ((?:TS|EK)\d+): (.*)$/.exec(line)
    if (m) result.push({ file: m[1], diagnostic: { code: m[5], message: m[6], line: +m[2], column: +m[3], ...(m[4] === "warning" ? { severity: "warning" as const } : {}) } })
    else {
      const global = /^error ((?:TS|EK)\d+): (.*)$/.exec(line)
      if (global) result.push({ diagnostic: { code: global[1], message: global[2] } })
    }
  }
  return result
}

// The Markdown pages under root, except root/site: markdown.ts builds the
// site there, with a Markdown copy of every page and specification chapter.
export function markdownPages(root: string): string[] {
  const walk = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? (join(path, e.name) === join(root, "site") ? [] : walk(join(path, e.name))) : e.name.endsWith(".md") ? [join(path, e.name)] : [])
  const pages = walk(root)
  // The README is the first page most readers see; its examples are checked with the user docs.
  if (root === join(repo, "docs/user")) pages.push(join(repo, "templates/app/AGENTS.md"), join(repo, "README.md"))
  return [...new Set(pages)].sort()
}

// Validate the page selection before setup or replacing earlier receipts.
export function selectedMarkdownPages(root: string, filter: string): string[] {
  // Agents load the skill, so its examples are checked with the user docs.
  const skill = root === join(repo, "docs/user") ? [join(repo, "packages/compiler/skills/vibelang/SKILL.md")] : []
  const pages = [...markdownPages(root), ...skill].filter(page => relative(root, page).includes(filter))
  if (!pages.length) throw new Error("No Markdown pages match " + (filter ? "--filter " + JSON.stringify(filter) : "--root"))
  return pages
}

// An explicit compiler wins, then the native checkout build and the legacy build.
// Keep the missing native path so callers fail instead of checking another build on PATH.
// A block runs in about 2 s on a quiet host and over 10 s on a loaded one, so
// the default matches the deadline that the tests give a block (run-snippets.ts).
const DEFAULT_TIMEOUT_MS = 60_000

export function defaultCompiler(): string {
  const native = join(repo, "packages/compiler/native", process.platform === "win32" ? "vibelang.exe" : "vibelang")
  const legacy = join(repo, "typescript/built/local/tsc")
  return process.env.VIBELANG_BINARY || (existsSync(native) ? native : existsSync(legacy) ? legacy : native)
}

// The experiments package pins this parser. It only discovers declarations;
// all language checking belongs to the native VibeLang compiler.
let parser: typeof import("../../experiments/node_modules/typescript") | undefined
const typescript = () => parser ??= createRequire(join(repo, "experiments/package.json"))("typescript") as NonNullable<typeof parser>

// The vibelang-runtime that page projects import. VIBELANG_RUNTIME_DIR checks
// against another one, such as a release tarball's package.
export function runtimeDir(): string {
  return process.env.VIBELANG_RUNTIME_DIR || join(repo, "packages/runtime")
}

// A scope is a local namespace, not a package: two dependency trees can
// provide different children. Preserve an existing linked scope without
// writing additional packages into its shared dependency installation.
function localPackageScope(scope: string) {
  if (!existsSync(scope)) { mkdirSync(scope, { recursive: true }); return }
  if (!lstatSync(scope).isSymbolicLink()) return
  const original = realpathSync(scope)
  const staged = mkdtempSync(join(dirname(scope), ".snippet-scope-"))
  const previous = staged + "-previous"
  try {
    for (const child of readdirSync(original)) symlinkSync(join(original, child), join(staged, child))
    renameSync(scope, previous)
    try { renameSync(staged, scope) }
    catch (cause) { renameSync(previous, scope); throw cause }
    unlinkSync(previous)
  } finally { rmSync(staged, { recursive: true, force: true }) }
}

// Links the packages that every page project imports into temp/node_modules.
export function linkModules(temp: string) {
  const modules = join(temp, "node_modules")
  mkdirSync(modules, { recursive: true })
  // Resolve as Node does from the selected runtime, including an installed
  // package whose Effect is hoisted into the parent node_modules.
  const runtime = realpathSync(runtimeDir())
  let effect: string
  try {
    effect = dirname(realpathSync(createRequire(join(runtime, "package.json")).resolve("effect/package.json")))
  } catch (cause) {
    throw new Error(`Cannot resolve effect/package.json from runtime ${runtime}; install its dependencies before checking snippets`, { cause })
  }
  const targetEffect = join(modules, "effect")
  if (existsSync(targetEffect)) {
    const existing = realpathSync(targetEffect)
    if (existing !== effect) throw new Error(`Conflicting Effect copies: project ${existing}; runtime ${effect}`)
  } else symlinkSync(effect, targetEffect)
  const dependencies = [join(repo, "experiments/node_modules"), join(repo, "docs/tools/node_modules")]
  for (const source of dependencies) {
    if (!existsSync(source)) continue
    const packages = readdirSync(source).filter(n => !n.startsWith(".")).flatMap(name =>
      name.startsWith("@") ? readdirSync(join(source, name)).filter(child => !child.startsWith(".")).map(child => join(name, child)) : [name])
    for (const name of packages) {
      if (name === "vibelang-runtime" || name === "vibelang-vite") continue
      const target = join(modules, name)
      if (existsSync(target)) continue
      if (name.startsWith("@")) localPackageScope(dirname(target))
      symlinkSync(join(source, name), target)
    }
  }
  if (!existsSync(join(modules, "vibelang"))) symlinkSync(join(repo, "packages/compiler"), join(modules, "vibelang"))
  symlinkSync(runtime, join(modules, "vibelang-runtime"))
  symlinkSync(join(repo, "packages/vite"), join(modules, "vibelang-vite"))
  if (!existsSync(join(modules, "effect/package.json")) || !existsSync(join(runtime, "dist/index.d.ts"))) {
    throw new Error("Install experiments dependencies and build packages/runtime before checking snippets (see docs/tools/README.md)")
  }
  // Verify both imports after linking, before any compiler or runner starts.
  const projectRequire = createRequire(join(temp, "package.json"))
  const projectEffect = dirname(realpathSync(projectRequire.resolve("effect/package.json")))
  const runtimeEffect = dirname(realpathSync(createRequire(join(realpathSync(join(modules, "vibelang-runtime")), "package.json")).resolve("effect/package.json")))
  if (projectEffect !== runtimeEffect) throw new Error(`Conflicting Effect copies: project ${projectEffect}; runtime ${runtimeEffect}`)
  return { runtime, effect }
}

// Writes one page's blocks to dir, inside a directory that linkModules
// prepared, as a project: one module per block, whose prefix imports the
// names that earlier blocks declare, and a tsconfig.json that lists them.
// offsets holds the number of prefix lines in each module.
type ContextBinding = { name: string; from: string; id: string; value?: string }
export function writeProject(dir: string, blocks: Block[], options: { exportFunctions?: boolean; omitFragments?: boolean } = {}): { filenames: Map<number, string>; offsets: Map<string, number>; context: Map<string, ContextBinding[]> } {
  const ts = typescript()
  mkdirSync(dir)
  writeFileSync(join(dir, "package.json"), '{"type":"module","name":"docs-snippets"}')
  const filenames = blockFilenames(blocks)
  const scope = new Map<string, { from: string; value: boolean }>()
  const offsets = new Map<string, number>()
  const context = new Map<string, ContextBinding[]>()
  for (const block of blocks) {
    const filename = filenames.get(block.number)!
    mkdirSync(dirname(join(dir, filename)), { recursive: true })
    if (filename.endsWith(".ts")) {
      offsets.set(filename, 0)
      writeFileSync(join(dir, filename), block.source + "\nexport {}\n")
      continue
    }
    const ast = ts.createSourceFile(filename, block.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const exportStarts: number[] = []
    const exportLists = ast.statements.flatMap(statement =>
      ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)
        ? [...statement.exportClause.elements] : [])
    const explicitExports = new Set(exportLists.map(element => (element.propertyName ?? element.name).text))
    const names = new Set<string>()
    // The closing export list cannot repeat a name the block already exports.
    const exported = new Set<string>(exportLists.map(element => element.name.text))
    const typeOnly = new Set<string>()
    const localValues = new Set<string>()
    const bindings = (node: any) => {
      // Recovery from VibeLang forms, such as a block param, can yield a nameless declaration.
      if (ts.isIdentifier(node)) { if (node.text) names.add(node.text) }
      else if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
        for (const e of node.elements) if (ts.isBindingElement(e)) bindings(e.name)
      }
    }
    for (const statement of ast.statements) {
      // TypeScript's parser cannot read VibeLang's statement forms, such as
      // `fork { ... }` and `select { ... }`, and its recovery can lift
      // statements out of a function. Top-level code starts in column 0.
      // `effect function f()` reads as the name effect, then a declaration after it.
      const position = ast.getLineAndCharacterOfPosition(statement.getStart(ast))
      const head = ast.text.slice(statement.getStart(ast) - position.character, statement.getStart(ast))
      const marked = ts.isFunctionDeclaration(statement) && /^(?:export\s+)?effect\s+$/.test(head)
      if (position.character !== 0 && !marked) continue
      // The 0.0.1 compiler does not forward a pure function's direct variant
      // through an export list. For execution fixtures, export synthetic
      // function bindings on their declaration instead. Keep original export
      // lists unchanged so real code bugs still surface. Hover/check projects
      // preserve every source column by leaving this option off.
      if (options.exportFunctions && ts.isFunctionDeclaration(statement) && statement.name &&
          !explicitExports.has(statement.name.text) && !ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) && !head.startsWith("export")) {
        exportStarts.push(statement.getStart(ast) - position.character)
        exported.add(statement.name.text)
      }
      if (marked && head.startsWith("export")) exported.add((statement as any).name.text)
      const before = new Set(names)
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        if (clause?.name) bindings(clause.name)
        const named = clause?.namedBindings
        if (named && ts.isNamespaceImport(named)) bindings(named.name)
        else if (named) for (const element of named.elements) bindings(element.name)
      } else if (ts.isVariableStatement(statement)) {
        // Recovery from a block param, `const x = f(a) { ... }`, reads the
        // block as another declaration; real ones follow a comma.
        const declarations = statement.declarationList.declarations
        for (const [i, d] of declarations.entries()) {
          if (i > 0 && !block.source.slice(declarations[i - 1].end, d.getStart(ast)).includes(",")) continue
          bindings(d.name)
          if (ts.isIdentifier(d.name)) localValues.add(d.name.text)
        }
      } else if ("name" in statement && statement.name && ts.isIdentifier(statement.name)) {
        // A named module is not a value, so no export list can name it (EK4004).
        if (!(ts.isModuleDeclaration(statement) && /^(?:export\s+)?module\b/.test(statement.getText(ast)))) bindings(statement.name)
      }
      if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) typeOnly.add(statement.name.text)
      else for (const name of names) if (!before.has(name)) localValues.add(name)
      if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) && !ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
        for (const name of names) if (!before.has(name)) exported.add(name)
      }
    }
    // TypeScript's parser reads VibeLang's declaration forms, such as
    // `error NotFound { id: string }`, as expression statements, so their
    // names come from the source text. Each declares a value. `service`
    // and `control` may be followed by `class`, the older spelling (D223);
    // an error may be abstract, and `schema error` declares one (D278, D279).
    // `data` declares a type and its constructors under one name (D307),
    // and `schema data` declares a schema and its type under one name (VIP-74),
    // as `schema service` declares a service and its schemas (VIP-57).
    // `ef` / `ef*` are VIP-82 machine-mode effect function declarations.
    // `task` and `workflow` each declare a callable durable value (VIP-55).
    // A line of a template literal or a block comment can start with one of
    // these words too; it declares nothing, so those contents are blanked first.
    for (const m of blankLiterals(block.source).matchAll(/^(export\s+)?(?:abstract\s+)?(?:schema\s+(?:error|data|service)|error|(?:service|control)(?:\s+class)?|layer|schema|data|ef\*?|task|workflow)\s+([A-Za-z_$][\w$]*)/gm)) {
      names.add(m[2])
      localValues.add(m[2])
      if (m[1]) exported.add(m[2])
    }
    for (const name of localValues) typeOnly.delete(name)
    const imports = new Map<string, string[]>()
    const contextBindings: ContextBinding[] = []
    const values: string[] = []
    for (const [name, previous] of scope) {
      if (names.has(name) && !(typeOnly.has(name) && previous.value)) continue
      const list = imports.get(previous.from) ?? []
      if (typeOnly.has(name)) {
        list.push(`${name} as $doc_${name}`)
        values.push(`const ${name} = $doc_${name}`)
      } else list.push(name)
      contextBindings.push({ name, from: previous.from, id: typeOnly.has(name) ? name + " as $doc_" + name : name, value: typeOnly.has(name) ? "const " + name + " = $doc_" + name : undefined })
      imports.set(previous.from, list)
    }
    context.set(filename, contextBindings)
    const prefix = [...[...imports].map(([from, ids]) => `import { ${ids.join(", ")} } from "${localImport(filename, from)}"`), ...values].join("\n") + "\n"
    offsets.set(filename, prefix.split("\n").length - 1)
    let source = block.source
    for (const start of exportStarts.reverse()) source = source.slice(0, start) + "export " + source.slice(start)
    writeFileSync(join(dir, filename), `${prefix}${source}\nexport { ${[...names].filter(n => !exported.has(n)).join(", ")} }\n`)
    // An example that deliberately fails or opts out cannot supply reliable
    // definitions to later examples. Other blocks share their latest names.
    if (!block.fragment && !block.gap && !failsOnPurpose(block)) for (const name of names) scope.set(name, { from: filename, value: !typeOnly.has(name) || values.some(v => v.startsWith(`const ${name} =`)) })
  }
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {
    strict: true, target: "ESNext", module: "NodeNext", moduleResolution: "NodeNext",
    skipLibCheck: true, noEmit: true, types: [...new Set(blocks.flatMap(block => block.types ?? []))], rewriteRelativeImportExtensions: true
  }, ...experimentalSection(blocks), files: blocks.filter(block => !(options.omitFragments && block.fragment)).map(block => filenames.get(block.number)!) }))
  return { filenames, offsets, context }
}

// The source with the contents of its string literals, template literals and
// comments replaced by spaces. Offsets and line breaks stay where they were,
// so a pattern anchored to a line start sees only code. A template's `${}`
// substitutions are code and are kept. A regex literal is one literal too:
// a backtick, a quote or `/*` inside it opens nothing.
export function blankLiterals(source: string): string {
  const out = source.split("")
  const blank = (from: number, to: number) => { for (let i = from; i < to && i < out.length; i++) if (out[i] !== "\n") out[i] = " " }
  // Each entry is an open template; its number is the depth of braces inside the current substitution.
  const templates: number[] = []
  let i = 0
  const template = () => {
    const start = i
    while (i < source.length && source[i] !== "`" && !source.startsWith("${", i)) i += source[i] === "\\" ? 2 : 1
    blank(start, i)
    if (source[i] === "`") { templates.pop(); i++ } else if (i < source.length) { templates[templates.length - 1] = 1; i += 2 }
  }
  // The index of the last code character that is not white space, or -1. A
  // slash after a value divides; anywhere else it opens a regex literal.
  let last = -1
  const afterValue = () => {
    if (last < 0) return false
    const word = /[\w$]+$/.exec(source.slice(Math.max(0, last - 16), last + 1))?.[0]
    if (word) return !regexKeywords.has(word)
    return ")]`\"'".includes(source[last])
  }
  // The index after the regex literal that opens at `from`, or -1 when the
  // line holds no closing slash, so the slash is an operator.
  const regexEnd = (from: number) => {
    let inClass = false
    for (let j = from + 1; j < source.length && source[j] !== "\n"; j++) {
      if (source[j] === "\\") j++
      else if (source[j] === "[") inClass = true
      else if (source[j] === "]") inClass = false
      else if (source[j] === "/" && !inClass) return j + 1
    }
    return -1
  }
  while (i < source.length) {
    const c = source[i]
    const end = c === "/" && !source.startsWith("//", i) && !source.startsWith("/*", i) && !afterValue() ? regexEnd(i) : -1
    if (end > 0) {
      blank(i + 1, end - 1)
      last = end - 1
      i = end
    } else if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i)
      blank(i + 2, end < 0 ? source.length : end)
      i = end < 0 ? source.length : end
    } else if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2)
      blank(i + 2, end < 0 ? source.length : end)
      i = end < 0 ? source.length : end + 2
    } else if (c === '"' || c === "'") {
      const start = ++i
      while (i < source.length && source[i] !== c && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1
      blank(start, i)
      last = Math.min(i, source.length - 1)
      i++
    } else if (c === "`") {
      templates.push(0)
      i++
      template()
      last = i - 1
    } else {
      if (c.trim() !== "") last = i
      if (templates.length && c === "{") templates[templates.length - 1]++
      i++
      if (templates.length && c === "}" && --templates[templates.length - 1] === 0) { template(); last = i - 1 }
    }
  }
  return out.join("")
}

// A slash after one of these words opens a regex literal: the word ends no value.
const regexKeywords = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "try"])

// The vibe section a page's program needs: the experimental features its
// blocks name, or none.
export function experimentalSection(blocks: Block[]): { vibe?: { experimental: string[] } } {
  const features = [...new Set(blocks.flatMap(block => block.experimental ?? []))]
  return features.length ? { vibe: { experimental: features } } : {}
}

// Keep compile and execution output separate so a failure identifies its stage.
export async function command(args: string[], cwd: string, timeout: number) {
  const grouped = process.platform !== "win32"
  const child = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe", detached: grouped })
  let timedOut = false
  // A compiler or test runner may exit before descendants release its pipes.
  // Keep the deadline through output draining and kill the group we own.
  const timer = setTimeout(() => {
    timedOut = true
    if (grouped) {
      try { process.kill(-child.pid, "SIGKILL") }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error }
    } else child.kill("SIGKILL")
  }, timeout)
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited
    ])
    return { stdout, stderr, exitCode, timedOut }
  } finally { clearTimeout(timer) }
}

export const normalizeOutput = (text: string) => text.replaceAll("\r\n", "\n").replace(/\n$/, "")

// Test registrations need Vitest's context, including when a later excerpt
// imports an assertion helper from an earlier test block. Inspect only emitted
// dependencies, so unrelated tests on the page do not change the runner.
function importsVitest(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).some(file => {
    const path = join(dir, file.name)
    return file.isDirectory() ? importsVitest(path) :
      file.name.endsWith(".js") && new Bun.Transpiler({ loader: "js" })
        .scanImports(readFileSync(path, "utf8")).some(imported => imported.path === "@effect/vitest")
  })
}

async function runVitest(dir: string, emitted: string, helper: string | undefined, timeout: number) {
  const entry = "dist/$docs-entry.test.js"
  writeFileSync(join(dir, entry), helper
    ? `import { ${helper} } from ${JSON.stringify("./" + emitted)};\n` +
      `import { it } from "@effect/vitest";\nimport { Console, Effect } from "effect";\n` +
      `it.live("docs run header", () => Effect.provideService(Effect.suspend(() => { const value = ${helper}(); return Effect.isEffect(value) ? value : Effect.succeed(value); }), Console.Console, globalThis.console));\n`
    : `import ${JSON.stringify("./" + emitted)};\n`)
  // Keep stdout exclusively for the example. Report failures to stderr so an
  // empty output assertion still requires every registered test to pass.
  writeFileSync(join(dir, "$docs-reporter.mjs"), `export default class {
    onTestCaseResult(test) {
      for (const error of test.result().errors ?? []) console.error(error.stack ?? error.message);
    }
    onTestRunEnd(modules, errors) {
      for (const error of [...errors, ...modules.flatMap(module => module.errors())]) console.error(error.stack ?? error.message);
    }
  }\n`)
  writeFileSync(join(dir, "$docs-vitest.config.mjs"), `export default ${JSON.stringify({ test: {
    include: [entry], reporters: [join(dir, "$docs-reporter.mjs")],
    disableConsoleIntercept: true, fileParallelism: false, maxWorkers: 1,
    testTimeout: timeout, hookTimeout: timeout
  } })}\n`)
  const require = createRequire(join(repo, "docs/tools/package.json"))
  const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs")
  // testTimeout and hookTimeout hold the example to the deadline. Booting Vitest
  // and transforming its imports is the runner's own work, like compiling, so the
  // process gets that much more on top (1.6 to 9.5 s measured on a loaded host).
  const executed = await command(["node", vitest, "run", "--config", "$docs-vitest.config.mjs"], dir, timeout + VITEST_STARTUP_MS)
  // A test or hook past the deadline is the example timing out, as when the
  // process deadline kills it.
  return { ...executed, timedOut: executed.timedOut || /\b(?:Test|Hook) timed out in \d+ms\b/.test(executed.stdout + executed.stderr) }
}

// The same bound a block's compile gets.
const VITEST_STARTUP_MS = 60_000

export async function runBlock(dir: string, blocks: Block[], result: Result, compiler: string, timeout: number, compilerOptions: Record<string, unknown> = {}): Promise<Result> {
  if (result.status !== "ok" || failsOnPurpose(result) || result.diagnostics.some(d => d.severity !== "warning")) {
    return { ...result, status: "fail", reason: `Output assertion cannot run a ${result.status} block or a block with expected diagnostics` }
  }
  // Emit only this entry and its imports. Other examples on the page can
  // intentionally fail, have missing fixtures, or reuse an entry-point name.
  const { filenames } = writeProject(dir, blocks, { exportFunctions: true })
  const filename = filenames.get(result.number)!
  let helper = `$docsRun${result.number}`
  while (result.source.includes(helper)) helper += "$"
  if (result.run) {
    const file = join(dir, filename)
    writeFileSync(file, readFileSync(file, "utf8") + `\nexport ${filename.endsWith(".ts") ? "" : "effect "}function ${helper}() { ${result.run} }\n`)
  }
  const config = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8"))
  // The 0.0.1 release suppresses emit on warnings with noEmitOnError, yet
  // exits 0. Permit warning-only output; compiler errors still stop execution
  // below. Each run writes only to its own dist directory.
  // A test may run a block under other compiler options, such as exactOptionalPropertyTypes.
  Object.assign(config.compilerOptions, compilerOptions, { noEmit: false, noEmitOnError: false, outDir: "dist", rootDir: "." })
  config.files = [filename]
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(config))
  const compiled = await command([compiler, "--pretty", "false", "-p", join(dir, "tsconfig.json")], dir, 60000)
  writeFileSync(join(dir, "compiler.log"), compiled.stdout + compiled.stderr)
  if (compiled.exitCode !== 0 || compiled.timedOut) return {
    ...result, status: "fail", reason: "Output assertion failed to compile its entry or dependencies",
    execution: { ...compiled, phase: "compile", status: "failed", expectedStdout: result.output! }
  }
  const emitted = filename.replace(/\.(?:vibe|ts)$/, ".js")
  let entry = join(dir, "dist", emitted)
  if (result.run) {
    // The hook runs after importing the example; an explicit top-level
    // runner still executes during that import. TypeScript helpers can return
    // values or Promises; VibeLang helpers return Effects.
    entry = join(dir, "dist", "$docs-entry.js")
    const lateStart = process.env.VIBELANG_LATE_START === "1"
    const scheduler = lateStart
      ? `import { Scheduler } from "effect";\nimport { lateStartScheduler } from ${JSON.stringify(new URL("../../typescript/vibelang/late-start-scheduler.mjs", import.meta.url).href)};\n`
      : ""
    writeFileSync(entry, `import { ${helper} } from ${JSON.stringify("./" + emitted)};\n` +
      scheduler + `import { Effect } from "effect";\nconst result = ${helper}();\nif (Effect.isEffect(result)) await Effect.runPromise(result${lateStart ? ", { scheduler: lateStartScheduler(Scheduler) }" : ""});\nelse await result;\n`)
  }
  const executed = importsVitest(join(dir, "dist"))
    ? await runVitest(dir, emitted, result.run ? helper : undefined, timeout)
    : await command(["node", entry], dir, timeout)
  const reason = executed.timedOut ? `Execution timed out after ${timeout}ms` :
    executed.exitCode !== 0 ? `Node exited with status ${executed.exitCode}` :
    normalizeOutput(executed.stdout) !== normalizeOutput(result.output!) ? "stdout mismatch" : undefined
  return { ...result, status: reason ? "fail" : "ok", reason,
    execution: { ...executed, phase: "run", status: reason ? "failed" : "passed", expectedStdout: result.output! } }
}

// One program for a page's blocks. An explicit fragment opts out of the check,
// so it stays out of the program: TypeScript reports no semantic error in a
// program with a syntax error, and a fragment would hide every other block.
async function compilePage(dir: string, blocks: Block[], page: string, compiler: string, keep = false, natives: { filename: string; source: string }[] = []): Promise<Result[]> {
  const { filenames, offsets, context } = writeProject(dir, blocks, { omitFragments: true })
  for (const native of natives) {
    mkdirSync(dirname(join(dir, native.filename)), { recursive: true })
    writeFileSync(join(dir, native.filename), native.source + "\n")
  }
  const compiled = blocks.some(block => !block.fragment)
  const config = join(dir, "tsconfig.json")
  const check = async (project: string, label: string, options: string[] = []) => {
    const child = Bun.spawn([compiler, "--noEmit", "--pretty", "false", ...options, "-p", project], { cwd: dir, stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    const output = stdout + "\n" + stderr
    if (keep) writeFileSync(join(dir, label + ".log"), output)
    const parsed = parseDiagnostics(output)
    const infrastructure = parsed.filter(d => !d.file || !offsets.has(relative(dir, resolve(dir, d.file)).replaceAll("\\", "/")))
    if (infrastructure.length || (code !== 0 && !parsed.length)) throw new Error("Compiler failed for " + relative(repo, page) + " (" + label + ", exit " + code + "):\n" + output)
    return parsed
  }
  const parsed = compiled ? await check(config, "compiler") : []
  const localFile = (file: string) => relative(dir, resolve(dir, file)).replaceAll("\\", "/")
  const diagnosticsFor = (block: Block, output: ReturnType<typeof parseDiagnostics>) => {
    const filename = filenames.get(block.number)!
    return output.filter(d => d.file && localFile(d.file) === filename).map(({ diagnostic }) => ({
      ...diagnostic, line: block.line + diagnostic.line! - offsets.get(filename)! - 1
    }))
  }
  // A syntax error stops TypeScript's semantic pass for the entire program.
  // Probe without semantic checking, then check each entry and its imports
  // separately when syntax errors exist. Negative examples keep their errors.
  const syntax = parsed.some(d => d.diagnostic.severity !== "warning") ? (await check(config, "syntax", ["--noCheck"])).filter(d => d.diagnostic.severity !== "warning") : []
  if (!syntax.length) return blocks.map(block => classify(block, diagnosticsFor(block, parsed)))
  const syntaxFiles = new Set(syntax.flatMap(d => d.file ? [localFile(d.file)] : []))
  const ts = typescript()
  const ambient = blocks.filter(block => {
    const file = filenames.get(block.number)!
    if (block.fragment || syntaxFiles.has(file)) return false
    const ast = ts.createSourceFile(file, block.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    return ast.statements.some(statement => ts.isModuleDeclaration(statement) &&
      ((statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0 || ts.isStringLiteral(statement.name)))
  }).map(block => filenames.get(block.number)!)
  // Page scaffolding imports earlier bindings even when unused. Start with
  // no synthetic imports and restore only names the compiler actually needs;
  // an unrelated example must not inherit another example's broken imports.
  const bodies = new Map([...context].map(([file]) => [file, readFileSync(join(dir, file), "utf8").split("\n").slice(offsets.get(file)!).join("\n")]))
  const selected = new Map([...context].map(([file, bindings]) => [file, new Set(bindings.filter(binding => binding.value).map(binding => binding.name))]))
  const render = (file: string) => {
    const active = context.get(file)!.filter(binding => selected.get(file)!.has(binding.name))
    const imports = new Map<string, string[]>()
    for (const binding of active) {
      const ids = imports.get(binding.from) ?? []
      ids.push(binding.id); imports.set(binding.from, ids)
    }
    const lines = [...imports].map(([from, ids]) => 'import { ' + ids.join(", ") + ' } from "' + localImport(file, from) + '"')
    lines.push(...active.flatMap(binding => binding.value ? [binding.value] : []))
    const prefix = lines.map(line => line + "\n").join("") + "\n".repeat(offsets.get(file)! - lines.length)
    writeFileSync(join(dir, file), prefix + bodies.get(file)!)
  }
  for (const file of context.keys()) render(file)
  const original = JSON.parse(readFileSync(config, "utf8"))
  const results: Result[] = []
  for (const block of blocks) {
    if (block.fragment) { results.push(classify(block, [])); continue }
    const filename = filenames.get(block.number)!
    const project = join(dir, "check-" + block.number + ".json")
    writeFileSync(project, JSON.stringify({ ...original, files: [...new Set([filename, ...ambient])] }))
    let output: Awaited<ReturnType<typeof check>> = []
    for (let round = 0; ; round++) {
      output = await check(project, "compiler-block-" + block.number + "-" + round)
      const changed = new Set<string>()
      for (const entry of output) {
        if (!entry.file || !["TS2304", "TS2552", "TS2693", "TS18004", "TS2503"].includes(entry.diagnostic.code)) continue
        const file = localFile(entry.file)
        const name = /'([^']+)'/.exec(entry.diagnostic.message)?.[1]
        if (!name || !context.get(file)?.some(binding => binding.name === name) || selected.get(file)!.has(name)) continue
        selected.get(file)!.add(name); changed.add(file)
      }
      if (!changed.size) break
      for (const file of changed) render(file)
    }
    const result = classify(block, diagnosticsFor(block, output))
    const blocked = [...new Set(output.flatMap(d => d.file && localFile(d.file) !== filename && syntaxFiles.has(localFile(d.file)) ? [localFile(d.file)] : []))]
    results.push(blocked.length && !syntaxFiles.has(filename) ? {
      ...result, status: "fail", reason: "Semantic checking is blocked by a syntax error in " + blocked.join(", ")
    } : result)
  }
  return results
}

// The pending blocks the compiler now takes, as the blocks they would be with
// no marker: each compiles clean, and each that claims output prints it. A
// failing block leaves the trial program, as a pending block does, so a later
// round reads the rest without its syntax error hiding theirs. A block that
// waits on another through an import stays with it.
export async function retirable(dir: string, blocks: Block[], page: string, compiler: string, timeout: number, refused = new Map<number, string>()): Promise<Block[]> {
  let trying = blocks.filter(block => block.marker !== undefined || block.inherited)
  const without = (out: Block[]) => {
    const stems = new Set(out.flatMap(block => block.inherited ? block.imports ?? [] : []))
    return trying.filter(block => !out.includes(block) && !(block.filename && stems.has(block.filename.replace(/\.(?:vibe|ts)$/, ""))))
  }
  for (let round = 0; trying.length; round++) {
    const trial = blocks.map(block => trying.includes(block) ? { ...block, pending: undefined, fragment: false } : block)
    const results = await compilePage(join(dir, `retire-${round}`), trial, page, compiler)
    const failed = trying.filter(block => results.find(r => r.number === block.number)!.status !== "ok")
    for (const block of failed) refused.set(block.number, [...new Set(results.find(r => r.number === block.number)!.diagnostics.map(d => `${d.code} ${d.message.split("\n")[0]}`))].join("; "))
    if (failed.length) { trying = without(failed); continue }
    const runnable = results.filter(block => block.status === "ok" && !failsOnPurpose(block))
    const wrong: Block[] = []
    for (const block of trying) {
      if (block.output === undefined) continue
      const result = results.find(r => r.number === block.number)!
      const ran = await runBlock(join(dir, `retire-${round}-run-${block.number}`), runnable, result, compiler, timeout)
      if (ran.status === "ok") continue
      wrong.push(block)
      refused.set(block.number, `${ran.reason}; printed ${JSON.stringify(ran.execution?.stdout.slice(0, 300))}; stderr ${JSON.stringify(ran.execution?.stderr.slice(0, 300))}`)
    }
    if (!wrong.length) return trying
    trying = without(wrong)
  }
  return []
}

// Each page's check, at most limit at once, in page order.
async function inOrder<T, R>(items: T[], limit: number, check: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await check(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function main() {
  const args = process.argv.slice(2)
  function option(name: string, fallback?: string) {
    const i = args.indexOf(name)
    if (i < 0) return fallback
    if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`${name} requires a value`)
    const value = args[i + 1]
    args.splice(i, 2)
    return value
  }
  if (args.includes("--help")) {
    console.log("bun docs/tools/check-snippets.ts [--compiler path] [--root docs/user] [--filter text] [--json path] [--pending-list path] [--keep] [--run] [--retire-pending] [--jobs n] [--timeout milliseconds]")
    return
  }
  const selectedCompiler = option("--compiler", defaultCompiler())!
  const compiler = selectedCompiler.includes("/") ? resolve(selectedCompiler) : selectedCompiler
  const root = resolve(option("--root", join(repo, "docs/user"))!)
  const filter = option("--filter", "")!
  const json = option("--json")
  const pendingList = option("--pending-list")
  const keep = args.includes("--keep")
  const run = args.includes("--run")
  const timeout = Number(option("--timeout", String(DEFAULT_TIMEOUT_MS)))
  const jobs = Number(option("--jobs", "8"))
  if (!Number.isSafeInteger(jobs) || jobs <= 0) throw new Error("--jobs must be a positive integer")
  const retire = args.includes("--retire-pending")
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("--timeout must be a positive integer in milliseconds")
  if (args.some(a => a !== "--keep" && a !== "--run" && a !== "--retire-pending")) throw new Error(`Unknown argument: ${args.join(" ")}`)
  const selectedPages = selectedMarkdownPages(root, filter)
  // The compiler reports paths relative to its physical cwd. Keep diagnostic
  // ownership stable when TMPDIR reaches that cwd through a symlink.
  const temp = mkdtempSync(join(realpathSync(tmpdir()), "vibelang-docs-"))
  const pages: { page: string; blocks: Result[] }[] = []
  try {
    const { runtime, effect } = linkModules(temp)
    console.log(`Compiler: ${Bun.which(compiler) ?? compiler}\nRuntime: ${runtime}\nEffect: ${effect}`)
    const sources = selectedPages.map(page => {
      const markdown = readFileSync(page, "utf8")
      return { page, natives: nativeSources(markdown), blocks: extract(markdown, { inlineExamples: [join(repo, "docs/user/llms-essentials.md"), join(repo, "templates/app/AGENTS.md")].includes(page) }) }
    }).filter(({ blocks }) => blocks.length)
    let retired = 0
    const checked = await inOrder(sources, jobs, async ({ page, natives, blocks }, index) => {
      const dir = join(temp, String(index + 1))
      const results = await compilePage(dir, blocks, page, compiler, keep, natives)
      // Automatic fragments have been identified by the page check. Do not
      // import their missing fixtures into otherwise independent run examples.
      const runnableBlocks = results.filter(block => block.status === "ok" && !failsOnPurpose(block))
      if (run) for (let i = 0; i < results.length; i++) {
        if (results[i].output !== undefined && results[i].status !== "pending") results[i] = await runBlock(join(dir, `run-${results[i].number}`), runnableBlocks, results[i], compiler, timeout)
      }
      const refused = new Map<number, string>()
      const stale = (await retirable(dir, blocks, page, compiler, timeout, refused)).filter(block => block.marker !== undefined)
      for (const [i, result] of results.entries()) if (refused.has(result.number)) results[i] = { ...result, reason: refused.get(result.number) }
      if (retire && stale.length) {
        const gone = new Set(stale.map(block => block.marker!))
        writeFileSync(page, readFileSync(page, "utf8").split("\n").filter((_, i) => !gone.has(i + 1)).join("\n"))
        retired += stale.length
      } else for (const block of stale) {
        const at = results.findIndex(r => r.number === block.number)
        results[at] = { ...results[at], status: "fail", reason: "Stale pending marker: the compiler takes this block. Remove it: bun docs/tools/check-snippets.ts --retire-pending" }
      }
      return { page, results }
    })
    if (retire) console.log(`Retired ${retired} pending markers`)
    for (const { page, results } of checked) {
      pages.push({ page: relative(repo, page), blocks: results })
      console.log(`\n${relative(repo, page)}\n| Block | Line | Status | Diagnostics | Execution |\n| --- | --- | --- | --- | --- |`)
      for (const result of results) {
        console.log(`| ${result.number} | ${result.line} | ${result.status} | ${[...new Set(result.diagnostics.map(d => d.code))].join(", ") || "-"} | ${result.execution?.status ?? (run && result.output !== undefined ? "blocked" : "-")} |`)
        if (result.status === "fail") {
          if (result.reason) console.log(`  ${result.reason}`)
          if (result.execution) {
            console.log(`  Expected stdout: ${JSON.stringify(result.output)}`)
            console.log(`  Actual stdout: ${JSON.stringify(result.execution.stdout.slice(0, 4000))}`)
            if (result.execution.stderr) console.log(`  stderr: ${result.execution.stderr.slice(0, 4000)}`)
          }
          for (const d of result.diagnostics) console.log(`  ${d.line}:${d.column} ${d.code}: ${d.message}`)
        }
      }
    }
    const totals = { pages: pages.length, blocks: 0, ok: 0, fragment: 0, pending: 0, "compiler-gap": 0, fail: 0 }
    for (const page of pages) for (const block of page.blocks) { totals.blocks++; totals[block.status]++ }
    const execution = { marked: 0, passed: 0, failed: 0 }
    if (run) for (const page of pages) for (const block of page.blocks) if (block.output !== undefined && block.status !== "pending") {
      execution.marked++
      execution[block.execution?.status === "passed" ? "passed" : "failed"]++
    }
    console.log(`\nTotals: ${JSON.stringify(totals)}`)
    if (run) console.log(`Execution: ${JSON.stringify(execution)}`)
    if (pendingList) writeFileSync(resolve(pendingList), pages.flatMap(({ page, blocks }) => blocks.filter(block => block.status === "pending")
      .map(block => `${page}:${block.line}\t${block.pending!.join(", ")}\t${block.firstLine.trim()}\t${block.reason}`)).join("\n") + "\n")
    if (json) writeFileSync(resolve(json), JSON.stringify({ compiler, totals, ...(run ? { execution } : {}), pages }, null, 2) + "\n")
    if (totals.fail) process.exitCode = 1
  } finally {
    if (keep) console.log(`Temporary projects: ${temp}`)
    else rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 2 })
