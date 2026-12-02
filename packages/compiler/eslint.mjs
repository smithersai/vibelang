import { resolveNativeBinary } from "./binary.mjs"
// vibelang/eslint: an ESLint parser for .vibe and .vibex files.
//
//   import vibelang from "vibelang/eslint"
//   export default [{ files: ["**/*.{vibe,vibex}"], languageOptions: { parser: vibelang } }]
//
// The compiler parses the file and converts its tree to ESTree
// (`vibelang --estree`, typescript/tsc/internal/vibelangestree): TypeScript
// forms take typescript-estree's shapes, so typescript-eslint's rules and
// every plugin that reads TypeScript work unchanged, and VibeLang's own forms
// take the node types in vibeVisitorKeys. A module declaration's body (D283)
// is TypeScript and converts as a .ts file's statements do. Scope analysis is
// @typescript-eslint/scope-manager's, resolved from the typescript-eslint the
// project installs. There is no TypeScript program, so rules that need type
// information do not run on .vibe files; `vibelang -p` type-checks them.
// typedProgram gives typed lint of a project's .ts files the types of the
// .vibe modules they import.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { findProject, nearestProject, packageRoot, workspaceProject } from "./project.mjs"

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))

export const meta = { name: "vibelang/eslint", version: manifest.version }

// Explicit JSX keys also cover hosts whose TypeScript visitor table omits JSX.
const jsxVisitorKeys = Object.freeze({
  JSXElement: ["openingElement", "children", "closingElement"],
  JSXOpeningElement: ["name", "typeArguments", "attributes"],
  JSXClosingElement: ["name"],
  JSXFragment: ["openingFragment", "children", "closingFragment"],
  JSXOpeningFragment: [],
  JSXClosingFragment: [],
  JSXAttribute: ["name", "value"],
  JSXSpreadAttribute: ["argument"],
  JSXExpressionContainer: ["expression"],
  JSXEmptyExpression: [],
  JSXSpreadChild: ["expression"],
  JSXText: [],
  JSXIdentifier: [],
  JSXMemberExpression: ["object", "property"],
  JSXNamespacedName: ["namespace", "name"]
})

// Stock typescript-estree can return these generic JSDoc type nodes.
const jsdocVisitorKeys = Object.freeze({
  TSJSDocAllType: [],
  TSJSDocNullableType: ["typeAnnotation"],
  TSJSDocNonNullableType: ["typeAnnotation"]
})

/** Child keys of the ESTree node types VibeLang adds. */
export const vibeVisitorKeys = Object.freeze({
  TopicReference: [],
  VibeCatchExpression: ["expression", "handler"],
  VibeEffectType: ["success", "failure", "requirements"],
  VibeInferType: [],
  VibeForConcurrentStatement: ["iterable", "concurrency", "body"],
  VibeIsExpression: ["callee", "arguments", "subject", "pattern"],
  VibeMaskStatement: ["body"],
  VibeModuleDeclaration: ["id", "body"],
  VibePatternAssignment: ["expression"],
  VibePatternTypeTest: ["argument"],
  VibePipeExpression: ["left", "right"],
  VibeProvideStatement: ["providers", "body"],
  VibeServiceProvider: ["key", "value"]
})

// nativeCompiler finds the compiler as bin/vibelang does, without starting
// Node for each file: VIBELANG_BINARY, then native/vibelang beside this
// package (a checkout build), then the installed platform package.
function nativeCompiler() {
  const found = resolveNativeBinary()
  if (found !== undefined) return found
  const target = `${process.platform}-${process.arch}`
  throw new Error(`vibelang/eslint: no native compiler is installed for ${target}. Reinstall vibelang without omitting optional dependencies, or set VIBELANG_BINARY.`)
}

// typescriptEslint loads scope analysis and visitor keys: beside this package
// when they are installed with it, else through the typescript-eslint the
// linted project installs, which depends on both.
const loaded = new Map()
function typescriptEslint(filePath) {
  const bases = [fileURLToPath(import.meta.url)]
  if (filePath) bases.push(resolve(filePath))
  bases.push(join(process.cwd(), "package.json"))
  for (const base of bases) {
    if (loaded.has(base)) return loaded.get(base)
    const found = tryLoad(createRequire(base))
    if (found) {
      loaded.set(base, found)
      return found
    }
  }
  throw new Error("vibelang/eslint needs typescript-eslint 8: install it beside eslint, as for TypeScript files.")
}

function tryLoad(require) {
  const attempt = (from) => {
    try {
      const scope = from.resolve("@typescript-eslint/scope-manager")
      const keys = from.resolve("@typescript-eslint/visitor-keys")
      const { analyze, Reference, Visitor } = from(scope)
      return { analyze, Reference, Visitor, visitorKeys: from(keys).visitorKeys }
    } catch {
      return undefined
    }
  }
  const direct = attempt(require)
  if (direct) return direct
  for (const chain of [["@typescript-eslint/parser"], ["typescript-eslint", "@typescript-eslint/parser"]]) {
    let from = require
    try {
      for (const name of chain) from = createRequire(from.resolve(`${name}/package.json`))
    } catch {
      continue
    }
    const found = attempt(from)
    if (found) return found
  }
  return undefined
}

/**
 * The compiler's ESTree Program for a .vibe file (`vibelang --estree`), each
 * node with its range and without loc: what vibelang/eslint and vibelang/knip
 * read. A syntax error throws a SyntaxError at its position.
 *
 * @param {string} code The file's text.
 * @param {string} filePath Its path, for the compiler's messages.
 */
export function parseESTree(code, filePath) {
  const result = spawnSync(nativeCompiler(), ["--estree", filePath], {
    input: code, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024
  })
  if (result.error) throw new Error(`vibelang: cannot run the compiler: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`vibelang: the compiler failed on ${filePath}: ${result.stderr.trim()}`)
  const { ast, error } = JSON.parse(result.stdout)
  if (error) {
    const failure = new SyntaxError(error.message)
    Object.assign(failure, { index: error.index, lineNumber: error.lineNumber, column: error.column })
    throw failure
  }
  return ast
}

/**
 * Parses a .vibe file for ESLint.
 *
 * @param {string} code The file's text.
 * @param {{ filePath?: string, sourceType?: "module" | "script", lib?: string[], jsxPragma?: string | null, jsxFragmentName?: string | null }} [options]
 */
export function parseForESLint(code, options = {}) {
  const ast = parseESTree(code, options.filePath ?? "file.vibe")
  unwrapSynthesizedLoopHeads(ast)
  finish(ast, code)
  ast.sourceType = options.sourceType ?? "module"
  const { analyze, Reference, Visitor, visitorKeys: typescriptKeys } = typescriptEslint(options.filePath)
  const visitorKeys = { ...typescriptKeys, ...jsxVisitorKeys, ...jsdocVisitorKeys, ...vibeVisitorKeys }
  const scopeManager = withModuleScopes(Visitor, () => analyze(ast, {
    childVisitorKeys: visitorKeys,
    globalReturn: false,
    jsxPragma: options.jsxPragma,
    jsxFragmentName: options.jsxFragmentName,
    lib: options.lib ?? ["esnext"],
    sourceType: ast.sourceType
  }))
  hideSynthesized(scopeManager)
  hideSynthesizedReads(scopeManager)
  markSchemaReads(ast, scopeManager, Reference)
  // As @typescript-eslint/parser reports for a file outside any TypeScript
  // program: a rule that needs type information says so instead of crashing.
  const services = {
    emitDecoratorMetadata: undefined,
    experimentalDecorators: undefined,
    isolatedDeclarations: undefined,
    program: null,
    esTreeNodeToTSNodeMap: new WeakMap(),
    tsNodeToESTreeNodeMap: new WeakMap()
  }
  return { ast, scopeManager, services, visitorKeys }
}

// withModuleScopes runs analyze so that each module declaration's body is a
// module scope of its own, a child of the global scope beside the file's: the
// body's names are not the file's, a name it reads from the file is
// undefined, and its imports are its own. analyze's Referencer finds the
// method for a node type on Visitor, which scope-manager exports and the
// Referencer extends; for as long as analyze runs, Visitor has one for
// VibeModuleDeclaration. A nested Program cannot do it: the Referencer opens
// a second global scope for it and asserts there is none, and ESLint runs
// every Program listener on it.
function withModuleScopes(Visitor, analyze) {
  Visitor.prototype.VibeModuleDeclaration = moduleDeclaration
  try {
    return analyze()
  } finally {
    delete Visitor.prototype.VibeModuleDeclaration
  }
}

// moduleDeclaration is the Referencer's method for module text { body }: it
// analyzes the body in a module scope whose upper scope is the global scope,
// then returns to the file's scope.
function moduleDeclaration(node) {
  const manager = this.scopeManager
  if (!manager) return this.visitChildren(node)
  const enclosing = manager.currentScope
  manager.currentScope = manager.globalScope
  manager.nestModuleScope(node.body)
  for (const statement of node.body.body) this.visit(statement)
  this.close(node.body)
  manager.currentScope = enclosing
}

// hideSynthesized removes the variables of names the parser wrote, such as a
// match's $match1 or a catch clause's $caught, so no rule reports a name the
// author never wrote. A reference to one resolves to nothing. A reference to
// a synthesized name nothing declares, such as try's $try, leaves each
// scope's through list, which no-undef reads.
function hideSynthesized(scopeManager) {
  const hidden = new Set()
  for (const scope of scopeManager.scopes) {
    const through = scope.through.filter((reference) => reference.identifier.synthesized !== true)
    scope.through.splice(0, scope.through.length, ...through)
    const kept = []
    for (const variable of scope.variables) {
      if (variable.identifiers.length !== 0 && variable.identifiers.every((identifier) => identifier.synthesized === true)) {
        hidden.add(variable)
        scope.set.delete(variable.name)
        for (const reference of variable.references) reference.resolved = null
      } else {
        kept.push(variable)
      }
    }
    scope.variables.splice(0, scope.variables.length, ...kept)
  }
  // Rules such as prefer-const also query declarations by AST node. Removing
  // a variable from scope lists does not remove it from that cached lookup.
  if (hidden.size !== 0) {
    const getDeclaredVariables = scopeManager.getDeclaredVariables.bind(scopeManager)
    scopeManager.getDeclaredVariables = (node) => getDeclaredVariables(node).filter((variable) => !hidden.has(variable))
  }
}

// Intrinsic reads must not make author bindings look used or report undefined.
// Keep this separate from synthesized-variable removal: a source binding can
// share the intrinsic's spelling, and remains available to real source reads.
function hideSynthesizedReads(scopeManager) {
  for (const scope of scopeManager.scopes) {
    for (const references of [scope.references, scope.through, ...scope.variables.map((variable) => variable.references)]) {
      const kept = references.filter((reference) => reference.identifier.synthesized !== true)
      references.splice(0, references.length, ...kept)
    }
  }
}

// markSchemaReads gives each variable a schema reads a value read outside
// any type. The tree writes a schema field's type reference as typeof Name,
// whose first name carries schemaValue (vibelangestree), since the schema's
// Schema.Struct reads the value Name; typescript-eslint counts typeof in a
// type as a type use. Without the read, no-unused-vars reports the codec that
// schema Locale { names: Names } reads in const Names = Schema.Tuple(…), and
// consistent-type-imports asks for import type on a codec the file imports,
// which the compiler then rejects (TS1361). The read's identifier is a copy
// of the written name whose parent is the node that holds the schema, its
// declarator or a schema error's field, where Schema.Struct reads the value.
// Only the variable lists the read: scopes' reference lists keep the written
// name alone, so no-undef and no-use-before-define see each name once.
function markSchemaReads(ast, scopeManager, Reference) {
  const reads = scopeManager.scopes.flatMap((scope) =>
    scope.references.filter((reference) => reference.identifier.schemaValue === true && reference.resolved))
  if (reads.length === 0) return
  const holders = schemaHolders(ast)
  for (const reference of reads) {
    const identifier = { ...reference.identifier, parent: holders.get(reference.identifier) }
    const read = new Reference(identifier, reference.from, REFERENCE_READ)
    read.resolved = reference.resolved
    reference.resolved.references.push(read)
  }
}

// ReferenceFlag.Read, which @typescript-eslint/scope-manager does not export.
const REFERENCE_READ = 1

// schemaHolders maps each name that carries schemaValue to the nearest node
// above it that is neither a type nor a name: the declarator of schema Name
// { … } or schema Name = …, or the field of schema error Name { … }.
function schemaHolders(ast) {
  const holders = new Map()
  const visit = (node, holder) => {
    if (Array.isArray(node)) {
      for (const item of node) if (item !== null && typeof item === "object") visit(item, holder)
      return
    }
    if (node.schemaValue === true) holders.set(node, holder)
    const below = typeof node.type === "string" && !node.type.startsWith("TS") && node.type !== "Identifier" ? node : holder
    for (const [key, value] of Object.entries(node)) {
      if (key === "range" || key === "loc" || value === null || typeof value !== "object") continue
      visit(value, below)
    }
  }
  visit(ast, ast)
  return holders
}

/** Parses a .vibe file to its ESTree Program. */
export function parse(code, options) {
  return parseForESLint(code, options).ast
}

// unwrapSynthesizedLoopHeads normalizes $doHead loop-head wrappers emitted by
// older native binaries (a synthesized `switch (0) { default: { ...; break; let x!; } }`)
// into a plain BlockStatement without the synthesized `break`, preventing
// ESLint `no-unreachable` false positives on the synthesized TDZ cells after
// `for try` loops.
function isSynthesizedLoopHeadSwitch(node) {
  if (node?.type !== "SwitchStatement" || node.discriminant?.synthesized !== true) return false
  if (!Array.isArray(node.cases) || node.cases.length !== 1) return false
  const clause = node.cases[0]
  if (clause?.type !== "SwitchCase" || clause.test !== null) return false
  if (!Array.isArray(clause.consequent) || clause.consequent.length !== 1) return false
  const block = clause.consequent[0]
  if (block?.type !== "BlockStatement" || !Array.isArray(block.body)) return false
  const breakIndex = block.body.findIndex((stmt) => stmt?.type === "BreakStatement" && stmt.label === null && stmt.synthesized === true)
  if (breakIndex < 0 || breakIndex === block.body.length - 1) return false
  return block.body.slice(breakIndex + 1).every((stmt) => stmt?.type === "VariableDeclaration" && stmt.synthesized === true)
}

function unwrapSynthesizedLoopHeads(node) {
  if (node === null || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const item = node[i]
      if (isSynthesizedLoopHeadSwitch(item)) {
        const block = item.cases[0].consequent[0]
        block.body = block.body.filter((stmt) => !(stmt?.type === "BreakStatement" && stmt.label === null && stmt.synthesized === true))
        node[i] = block
      }
      unwrapSynthesizedLoopHeads(node[i])
    }
    return
  }
  for (const key in node) {
    if (key === "range" || key === "loc") continue
    const value = node[key]
    if (value === null || typeof value !== "object") continue
    if (isSynthesizedLoopHeadSwitch(value)) {
      const block = value.cases[0].consequent[0]
      block.body = block.body.filter((stmt) => !(stmt?.type === "BreakStatement" && stmt.label === null && stmt.synthesized === true))
      node[key] = block
    }
    unwrapSynthesizedLoopHeads(node[key])
  }
}

// finish adds what JSON cannot carry: each node's loc, and the values of
// bigint, regular expression, and non-finite number literals.
function finish(ast, code) {
  const starts = [0]
  const codeLen = code.length
  for (let i = 0; i < codeLen; i++) {
    const ch = code.charCodeAt(i)
    if (ch === 10) starts.push(i + 1)
    else if (ch === 13) {
      if (i + 1 < codeLen && code.charCodeAt(i + 1) === 10) i++
      starts.push(i + 1)
    } else if (ch === 0x2028 || ch === 0x2029) {
      starts.push(i + 1)
    }
  }
  const startsLast = starts.length - 1
  const position = (offset) => {
    let low = 0
    let high = startsLast
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: offset - starts[low] }
  }
  const locate = (item) => {
    const range = item.range
    item.loc = { start: position(range[0]), end: position(range[1]) }
  }
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i]
        if (item !== null && typeof item === "object") visit(item)
      }
      return
    }
    if (typeof node.type !== "string") {
      for (const key in node) {
        const value = node[key]
        if (value !== null && typeof value === "object") visit(value)
      }
      return
    }
    locate(node)
    if (node.type === "Literal") literal(node)
    for (const key in node) {
      if (key === "range" || key === "loc") continue
      const value = node[key]
      if (value !== null && typeof value === "object") visit(value)
    }
  }
  visit(ast)
  const tokens = ast.tokens
  for (let i = 0; i < tokens.length; i++) locate(tokens[i])
  const comments = ast.comments
  for (let i = 0; i < comments.length; i++) locate(comments[i])
}

function literal(node) {
  if (node.regex) {
    try {
      node.value = new RegExp(node.regex.pattern, node.regex.flags)
    } catch {
      node.value = null
    }
  } else if (typeof node.bigint === "string") {
    node.value = BigInt(node.bigint)
    node.bigint = String(node.value)
  } else if (node.value === null && node.raw !== "null") {
    node.value = Number(node.raw.replaceAll("_", ""))
  }
}

/**
 * Builds the TypeScript program typed lint reads a project's `.ts` files
 * with, for typescript-eslint's `parserOptions.programs`. typescript-eslint
 * builds its program with the `typescript` it installs, which cannot read a
 * `.vibe` file: a type a `.ts` file imports from one, directly or through a
 * `.ts` barrel, is unresolved, so type-aware rules judge the code against
 * error types. This program reads each `.vibe` module's declaration instead,
 * as `vibelang` writes it, so a `.ts` file sees the types `vibelang -p` sees.
 *
 *     import { typedProgram } from "vibelang/eslint"
 *     parserOptions: { programs: [typedProgram({ project: "tsconfig.json", tsconfigRootDir: import.meta.dirname })] }
 *
 * The program is the project's own, from the `typescript` the project
 * resolves, as typescript-eslint's would be; only its `.vibe` imports differ.
 * A `.vibe` module's declaration stands at `x.d.vibe.ts` beside `x.vibe`,
 * where TypeScript looks for an arbitrary extension's declarations, and a
 * declaration's `./x.js` import of another `.vibe` module resolves to the
 * same file, so each module has one identity. As the loaders compile it
 * (project.mjs), a module compiles with its own package's project: the
 * linted project for its own files, the nearest tsconfig.json above it for
 * another workspace package's. Each project compiles once, when the program
 * first reads one of its modules.
 *
 * @param {{ project?: string, tsconfigRootDir?: string, compiler?: string }} [options]
 *   `project` is the tsconfig, relative to `tsconfigRootDir` (default: the
 *   working directory). Without it, discover the nearest `vibe.config.json`,
 *   `tsconfig.json` or `jsconfig.json`, in that order per directory. `compiler` is as for
 *   the loaders: a vibelang command, else VIBELANG_BINARY, else the installed
 *   compiler.
 */
export function typedProgram(options = {}) {
  const root = resolve(options.tsconfigRootDir ?? process.cwd())
  const project = options.project === undefined
    ? nearestProject(join(root, "tsconfig.json")) ?? join(root, "tsconfig.json")
    : resolve(root, options.project)
  const ts = projectTypeScript(project)
  const parsed = ts.getParsedCommandLineOfConfigFile(project, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(`vibelang/eslint: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`)
    }
  })
  const compiler = options.compiler ? resolve(root, options.compiler) : nativeCompiler()
  const projectRoot = dirname(project)
  const compiled = new Map() // tsconfig -> Set(source paths)
  const owners = new Map(), programs = new Map() // what findProject learned
  const declarations = (owner) => {
    if (!compiled.has(owner)) compiled.set(owner, vibeDeclarations(compiler, owner, owner === project ? projectRoot : packageRoot(owner)))
    return compiled.get(owner)
  }
  // The declaration of the .vibe module or module declaration at path, from
  // its own project's compile, or undefined.
  // A workspace package's file is asked for by its path through
  // node_modules; the compile names it by its real path.
  const virtual = (fileName) => {
    const path = resolve(fileName)
    const listed = vibeSourceOf(path)
    if (listed === undefined || !existsSync(listed)) return undefined
    const source = realpathSync(listed)
    const owner = owners.get(source) ?? workspaceProject(source, projectRoot, project)
    if (owner === undefined) return undefined
    const declaration = join(dirname(source), basename(path))
    if (declarations(owner).has(source) || owners.has(source)) return existsSync(declaration) ? readFileSync(declaration, "utf8") : undefined
    const other = findProject(source, { project, tried: owner, compiler, programs }).project
    if (other === undefined) return undefined
    owners.set(source, other)
    declarations(other)
    return existsSync(declaration) ? readFileSync(declaration, "utf8") : undefined
  }
  const compilerOptions = { ...parsed.options, allowArbitraryExtensions: true, noEmit: true }
  const host = ts.createCompilerHost(compilerOptions, true)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (fileName) => virtual(fileName) !== undefined || fileExists.call(host, fileName)
  host.readFile = (fileName) => virtual(fileName) ?? readFile.call(host, fileName)
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const text = virtual(fileName)
    return text === undefined
      ? getSourceFile.call(host, fileName, languageVersion, onError, shouldCreate)
      : ts.createSourceFile(fileName, text, languageVersion, true)
  }
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, compilerOptions)
  host.resolveModuleNameLiterals = (literals, containingFile, redirected, resolutionOptions, containingSourceFile) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(containingSourceFile, literal, resolutionOptions)
      const resolved = ts.resolveModuleName(literal.text, containingFile, resolutionOptions, host, cache, redirected, mode)
      if (resolved.resolvedModule !== undefined) return resolved
      // A declaration names another .vibe module by its JavaScript, ./x.js.
      const declaration = vibeDeclarationFor(literal.text, containingFile)
      return declaration !== undefined && host.fileExists(declaration)
        ? { ...resolved, resolvedModule: { resolvedFileName: declaration, extension: ts.Extension.Dts, isExternalLibraryImport: false } }
        : resolved
    })
  return ts.createProgram({ rootNames: parsed.fileNames, options: compilerOptions, host, projectReferences: parsed.projectReferences })
}

// projectTypeScript loads the typescript the project resolves, which is the
// one typescript-eslint loads for it.
function projectTypeScript(project) {
  for (const base of [project, join(process.cwd(), "package.json"), fileURLToPath(import.meta.url)]) {
    try {
      return createRequire(base)("typescript")
    } catch {
      continue
    }
  }
  throw new Error("vibelang/eslint: typedProgram needs typescript: install it beside typescript-eslint.")
}

// vibeSourceOf returns the .vibe file whose declaration the program reads at
// path: x.vibe for x.d.vibe.ts, and x.vibe for a module declaration's
// x.vibe.text.d.ts (D403). Anything else is undefined.
function vibeSourceOf(path) {
  const sidecar = /^(.*)\.d(\.vibex?)\.ts$/.exec(path)
  if (sidecar) return sidecar[1] + sidecar[2]
  return /^(.+\.vibex?)\.[^./\\]+\.d\.ts$/.exec(path)?.[1]
}

// Compile the owning project before TypeScript reads its compatibility
// sidecars. Public declarations can name a VibeLang dependency as x.ts;
// compatibility sidecars retain x.vibe, including beside an unrelated x.ts.
function vibeDeclarations(compiler, project, root) {
  const result = spawnSync(compiler, [
    "--project", project, "--loader-root", root, "--pretty", "false", "--noEmit", "true", "--listFiles"
  ], { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 })
  if (result.error) throw new Error("vibelang/eslint: cannot run the compiler: " + result.error.message)
  if (result.status !== 0) {
    throw new Error("vibelang/eslint: " + project + " did not compile, so typed lint has no types for its .vibe modules:\n" + (result.stdout + result.stderr).trim().slice(0, 4000))
  }
  const sources = new Set()
  for (const line of result.stdout.split("\n")) {
    const file = resolve(root, line.trim())
    if (/\.vibex?$/.test(file) && existsSync(file)) sources.add(realpathSync(file))
  }
  return sources
}

// vibeDeclarationFor returns the declaration path of the .vibe module that a
// relative specifier names by its JavaScript (./x.js) or without an
// extension, or undefined.
function vibeDeclarationFor(specifier, containingFile) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined
  const target = resolve(dirname(containingFile), specifier)
  const jsx = target.endsWith(".jsx")
  const base = target.replace(/\.jsx?$/, "")
  return vibeSidecar(base, jsx)
}

// Match source-extension priority: JSX specifiers prefer JSX sources.
function vibeSidecar(base, jsx = false) {
  for (const ext of jsx ? [".vibex", ".vibe"] : [".vibe", ".vibex"]) {
    if (existsSync(base + ext)) return base + ".d" + ext + ".ts"
  }
  return undefined
}

export default { meta, parse, parseForESLint }
