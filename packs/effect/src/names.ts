// Names (vibelangmapper names.go): the prelude names a file uses as free identifiers, and hygienic local names
// for the helpers the projection writes. The projected file's first line imports both from the prelude module.
import type { ts } from "vibelang-lang-mapper"

const ROOT_MODULES = `Arbitrary Array BigDecimal BigInt Boolean Brand Bytes ByteSize Cache Cause Channel ChannelSchema Chunk Clock Combiner
Config ConfigProvider Console Context Cron Data DateTime Deferred Differ Duration Effect Effectable Equal
Equivalence ErrorReporter ExecutionPlan Exit Fiber FiberHandle FiberMap FiberSet FileSystem Filter Formatter
Function Glob Graph Hash HashMap HashRing HashSet HKT Inspectable Iterable JsonPatch JsonPointer JsonSchema Latch Layer
LayerMap LayerRef Logger LogLevel ManagedRuntime Match Metric MutableHashMap MutableHashSet MutableList MutableRef
Newtype NonEmptyIterable Number Optic Option Order Ordering PartitionedSemaphore Path Pipeable PlatformError Pool
Predicate PrimaryKey PubSub Pull Queue Random RcMap RcRef Record Redactable Redacted Reducer Ref References RegExp
Request RequestResolver Resource Result Runtime Schedule Scheduler Schema SchemaAST SchemaGetter SchemaIssue
SchemaParser SchemaRepresentation SchemaTransformation Scope ScopedCache ScopedRef Semaphore SemVer SemVerRange Sink StandardSchema
Stdio Stream String Struct SubscriptionRef Symbol SynchronizedRef Take Terminal TextDiff Tracer Trie Tuple TxChunk
TxDeferred TxHashMap TxHashSet TxPriorityQueue TxPubSub TxQueue TxReentrantLock TxRef TxSemaphore
TxSubscriptionRef Types UndefinedOr Unify Utils Version absurd cast flow hole identity`
/** Effect functions a file calls without the Effect. prefix (D151). */
const D151 = "all die exit forEach interrupt yieldNow log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan"
/** The runtime's prelude names (D4, D48); Experimental is D313's namespace. */
const RUNTIME = `TaggedError pipe wire fork sync callback Resume runPromise runFork
runSync runCallback detach forkIn uninterruptible restore interruptible customMatcher Experimental`

export const preludeNames: ReadonlySet<string> = new Set([ROOT_MODULES, D151, RUNTIME].join(" ").split(/\s+/).filter(Boolean))

/** ECMAScript and web-standard globals that keep their meaning although effect exports a module of the name (D264). */
export const builtinGlobals: ReadonlySet<string> = new Set(["Array", "BigInt", "Boolean", "Function", "Number", "RegExp",
  "String", "Symbol", "Response", "Headers", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController",
  "AbortSignal", "Blob", "FormData", "structuredClone", "fetch"])

/** Modules the implicit Effect carries as members (VIP-14). */
export const effectQualifiedModules: ReadonlySet<string> = new Set(["Array", "String", "Number", "Boolean", "BigInt",
  "Symbol", "Function", "RegExp", "Record", "Iterable"])

const TYPE_ONLY = new Set(["Resume", "$Infer", "$TagMatch", "$PreludeLoaded", "$Handoff"])
const PRELUDE_TYPES = new Set(["Effect", "Scope"])

/** Every maximal run of identifier characters (ASCII word characters, $, and any non-ASCII). */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>()
  for (const match of text.matchAll(/[\w$\u0080-￿]+/g)) words.add(match[0])
  return words
}

/** A member name: of an access, a qualified name, or an object, class, interface or enum member. */
export function isMemberName(t: typeof ts, id: ts.Node): boolean {
  const parent = id.parent
  const K = t.SyntaxKind
  switch (parent.kind) {
    case K.PropertyAccessExpression: return (parent as ts.PropertyAccessExpression).name === id
    case K.QualifiedName: return (parent as ts.QualifiedName).right === id
    case K.PropertyAssignment: case K.MethodDeclaration: case K.PropertyDeclaration: case K.PropertySignature:
    case K.MethodSignature: case K.GetAccessor: case K.SetAccessor: case K.EnumMember:
    case K.JsxAttribute:
      return (parent as ts.NamedDeclaration).name === id
  }
  return false
}

/** Whether id is the name of a declaration (ast.IsDeclarationName). */
export function isDeclarationName(t: typeof ts, id: ts.Node): boolean {
  const parent = id.parent as ts.Node & { name?: ts.Node }
  if (!parent || parent.name !== id) return false
  const internal = t as unknown as { isDeclaration(node: ts.Node): boolean }
  return internal.isDeclaration(parent)
}

/** Calls fn with each identifier a binding name declares. */
export function forEachBindingName(t: typeof ts, name: ts.BindingName | undefined, fn: (name: string) => void): void {
  if (!name) return
  if (t.isIdentifier(name)) { fn(name.text); return }
  for (const element of name.elements) if (t.isBindingElement(element)) forEachBindingName(t, element.name, fn)
}

/** Calls fn with each name a top-level statement declares or imports. */
export function forEachTopLevelName(t: typeof ts, statement: ts.Statement, fn: (name: string) => void): void {
  const named = (node: ts.Node | undefined): void => { if (node && t.isIdentifier(node)) fn(node.text) }
  if (t.isImportDeclaration(statement)) {
    const clause = statement.importClause
    if (!clause) return
    named(clause.name)
    const bindings = clause.namedBindings
    if (bindings && t.isNamespaceImport(bindings)) named(bindings.name)
    else if (bindings) for (const element of bindings.elements) named(element.name)
  } else if (t.isImportEqualsDeclaration(statement)) named(statement.name)
  else if (t.isVariableStatement(statement)) {
    for (const d of statement.declarationList.declarations) forEachBindingName(t, d.name, fn)
  } else if (t.isFunctionDeclaration(statement) || t.isClassDeclaration(statement) || t.isInterfaceDeclaration(statement) ||
    t.isTypeAliasDeclaration(statement) || t.isEnumDeclaration(statement) || t.isModuleDeclaration(statement)) {
    named(statement.name)
  }
}

export class Names {
  readonly words: Set<string>
  readonly declared = new Set<string>()
  readonly declarations = new Map<string, number>()
  readonly topLevel = new Set<string>()
  readonly importedFrom = new Map<string, string>()
  /** Imported prelude export (or "\0name" for an alias of a declared name) to its local name, in first-use order. */
  readonly imports = new Map<string, string>()
  /** Exports an earlier stage imported type-only. */
  readonly typeOnly = new Set<string>()

  constructor(t: typeof ts, file: ts.SourceFile, text: string, synthesized: (node: ts.Node) => boolean, children: (node: ts.Node) => readonly ts.Node[] = () => []) {
    this.words = wordsOf(text)
    for (const statement of file.statements) {
      forEachTopLevelName(t, statement, name => {
        this.topLevel.add(name)
        if (t.isImportDeclaration(statement) && t.isStringLiteral(statement.moduleSpecifier)) {
          this.importedFrom.set(name, statement.moduleSpecifier.text)
        }
      })
    }
    const visit = (node: ts.Node): void => {
      if (t.isIdentifier(node) && !synthesized(node)) {
        const name = node.text
        if (isMemberName(t, node)) { /* a member */ }
        else if (isDeclarationName(t, node) && node.parent.kind !== t.SyntaxKind.ShorthandPropertyAssignment) {
          this.declared.add(name)
          this.declarations.set(name, (this.declarations.get(name) ?? 0) + 1)
        } else if (preludeNames.has(name) && !builtinGlobals.has(name) && !this.topLevel.has(name)) {
          this.imports.set(name, name)
        }
      }
      t.forEachChild(node, visit)
      for (const child of children(node)) visit(child)
    }
    t.forEachChild(file, visit)
  }

  /** A free identifier the walk's tree does not hold: imported as the walk's own would be. */
  useFree(name: string): void {
    if (preludeNames.has(name) && !builtinGlobals.has(name) && !this.topLevel.has(name)) this.imports.set(name, name)
  }

  /** name, or name with the first numeric suffix, that is no word of the text and no other import's local name. */
  fresh(name: string): string {
    const taken = (candidate: string): boolean => {
      if (this.words.has(candidate)) return true
      for (const [exported, local] of this.imports) if (local === candidate && exported !== name) return true
      return false
    }
    if (!taken(name)) return name
    for (let i = 1; ; i++) {
      const candidate = `${name}_${i}`
      if (!taken(candidate)) return candidate
    }
  }

  /** The local name of a projection helper ($gen, $run, ...), recording its import. */
  helper(name: string): string {
    const local = this.imports.get(name)
    if (local !== undefined) return local
    const fresh = this.fresh(name)
    this.imports.set(name, fresh)
    return fresh
  }

  /** The name synthesized text uses for a prelude export: the name itself unless the file declares it. */
  prelude(name: string): string {
    if (!this.declared.has(name) && !this.topLevel.has(name)) {
      this.imports.set(name, name)
      return name
    }
    const key = "\0" + name
    const local = this.imports.get(key)
    if (local !== undefined) return local
    const fresh = this.fresh(name)
    this.imports.set(key, fresh)
    return fresh
  }

  /** The always-aliased local name of effect's root module for Effect.<module> (VIP-14). */
  qualifiedModule(module: string): string {
    const key = "\0" + module
    const existing = this.imports.get(key)
    if (existing !== undefined) return existing
    let local = this.fresh(module)
    if (local === module) local = this.fresh(module + "_")
    this.imports.set(key, local)
    return local
  }

  /** A type reference to Effect or Scope means the prelude's type although an effect module import binds the name. */
  shadowsPreludeType(name: string): boolean {
    const from = this.importedFrom.get(name)
    return PRELUDE_TYPES.has(name) && from !== undefined && (from === "effect" || from.startsWith("effect/")) &&
      this.declarations.get(name) === 1
  }

  /** The projected file's first line: the prelude import and its $PreludeLoaded sentinel, names sorted. */
  importLine(module: string): string {
    const loaded = this.helper("$PreludeLoaded")
    const specifiers: string[] = []
    for (const [key, local] of this.imports) {
      const exported = key.startsWith("\0") ? key.slice(1) : key
      let specifier = local !== exported ? `${exported} as ${local}` : exported
      if (TYPE_ONLY.has(exported) || this.typeOnly.has(exported)) specifier = "type " + specifier
      specifiers.push(specifier)
    }
    const bare = (s: string): string => s.startsWith("type ") ? s.slice(5) : s
    specifiers.sort((a, b) => compareBytes(bare(a), bare(b)))
    return `import { ${specifiers.join(", ")} } from "${module}"; true satisfies ${loaded};\n`
  }
}

/** Go's strings.Compare: byte order of the UTF-8 encodings. */
export function compareBytes(a: string, b: string): number {
  if (a === b) return 0
  const x = Buffer.from(a), y = Buffer.from(b)
  return Buffer.compare(x, y)
}
