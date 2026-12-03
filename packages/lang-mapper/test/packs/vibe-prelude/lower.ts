// Test-only stand-in for the effect pack's prelude rule (vibelangmapper names.go): import every prelude name
// the stage input uses as a free identifier, then the $PreludeLoaded sentinel, on the first line.
import type { LowerContext } from "vibelang-lang-mapper"
import type ts from "typescript"

const PRELUDE = new Set("Arbitrary Array BigDecimal BigInt Boolean Brand Bytes ByteSize Cache Cause Channel ChannelSchema Chunk Clock Combiner Config ConfigProvider Console Context Cron Data DateTime Deferred Differ Duration Effect Effectable Equal Equivalence ErrorReporter ExecutionPlan Exit Fiber FiberHandle FiberMap FiberSet FileSystem Filter Formatter Function Glob Graph Hash HashMap HashRing HashSet HKT Inspectable Iterable JsonPatch JsonPointer JsonSchema Latch Layer LayerMap LayerRef Logger LogLevel ManagedRuntime Match Metric MutableHashMap MutableHashSet MutableList MutableRef Newtype NonEmptyIterable Number Optic Option Order Ordering PartitionedSemaphore Path Pipeable PlatformError Pool Predicate PrimaryKey PubSub Pull Queue Random RcMap RcRef Record Redactable Redacted Reducer Ref References RegExp Request RequestResolver Resource Result Runtime Schedule Scheduler Schema SchemaAST SchemaGetter SchemaIssue SchemaParser SchemaRepresentation SchemaTransformation Scope ScopedCache ScopedRef Semaphore SemVer SemVerRange Sink StandardSchema Stdio Stream String Struct SubscriptionRef Symbol SynchronizedRef Take Terminal TextDiff Tracer Trie Tuple TxChunk TxDeferred TxHashMap TxHashSet TxPriorityQueue TxPubSub TxQueue TxReentrantLock TxRef TxSemaphore TxSubscriptionRef Types UndefinedOr Unify Utils Version absurd cast flow hole identity all die exit forEach interrupt yieldNow log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan TaggedError pipe wire fork sync callback Resume runPromise runFork runSync runCallback detach forkIn uninterruptible restore interruptible customMatcher Experimental".split(" "))
const BUILTIN = new Set(["Array", "BigInt", "Boolean", "Function", "Number", "RegExp", "String", "Symbol", "Response",
  "Headers", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController", "AbortSignal", "Blob", "FormData",
  "structuredClone", "fetch"])
const TYPE_ONLY = new Set(["Resume", "$Infer", "$TagMatch", "$PreludeLoaded", "$Handoff"])

export function lower(ctx: LowerContext): void {
  const t = ctx.ts, K = t.SyntaxKind
  const file = ctx.ast
  const topLevel = new Set<string>()
  const named = (node: ts.Node | undefined): void => { if (node && t.isIdentifier(node)) topLevel.add(node.text) }
  const bindings = (name: ts.BindingName): void => {
    if (t.isIdentifier(name)) topLevel.add(name.text)
    else for (const element of name.elements) if (!t.isOmittedExpression(element)) bindings(element.name)
  }
  for (const statement of file.statements) {
    if (t.isImportDeclaration(statement)) {
      const clause = statement.importClause
      named(clause?.name)
      const b = clause?.namedBindings
      if (b && t.isNamespaceImport(b)) named(b.name)
      else if (b) for (const element of b.elements) named(element.name)
    } else if (t.isImportEqualsDeclaration(statement)) named(statement.name)
    else if (t.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) bindings(d.name)
    else if (t.isFunctionDeclaration(statement) || t.isClassDeclaration(statement) || t.isInterfaceDeclaration(statement) ||
      t.isTypeAliasDeclaration(statement) || t.isEnumDeclaration(statement) || t.isModuleDeclaration(statement)) named(statement.name)
  }
  const members = new Set([K.PropertyAssignment, K.MethodDeclaration, K.PropertyDeclaration, K.PropertySignature,
    K.MethodSignature, K.GetAccessor, K.SetAccessor, K.EnumMember])
  const declarations = new Set([K.VariableDeclaration, K.Parameter, K.BindingElement, K.FunctionDeclaration,
    K.FunctionExpression, K.ClassDeclaration, K.ClassExpression, K.InterfaceDeclaration, K.TypeAliasDeclaration,
    K.EnumDeclaration, K.ModuleDeclaration, K.ImportClause, K.ImportSpecifier, K.NamespaceImport,
    K.ImportEqualsDeclaration, K.TypeParameter, K.ExportSpecifier, K.NamespaceExport, K.NamespaceExportDeclaration])
  const imports = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (t.isIdentifier(node)) {
      const parent = node.parent as ts.Node & { name?: ts.Node }
      const name = node.text
      if ((t.isPropertyAccessExpression(parent) || t.isQualifiedName(parent) ? (t.isQualifiedName(parent) ? parent.right : parent.name) === node : false) ||
        members.has(parent.kind) && parent.name === node) { /* a member name */ }
      else if (declarations.has(parent.kind) && parent.name === node) { /* a declaration */ }
      else if (PRELUDE.has(name) && !BUILTIN.has(name) && !topLevel.has(name)) imports.add(name)
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(file, visit)
  const module = typeof ctx.options.module === "string" ? ctx.options.module : "vibelang-ts-mapper/prelude"
  // An earlier stage's ctx.prelude.use line from the same module (durable's helpers) joins this one, as the Go
  // mapper's one prelude line holds every helper; the effect pack's own prelude must do the same.
  const head = `} from ${JSON.stringify(module)};\n`, lineEnd = ctx.source.startsWith("import { ") ? ctx.source.indexOf(head) : -1
  const prior = lineEnd > 0 && !ctx.source.slice(0, lineEnd).includes("\n") ? [ctx.source.slice(0, lineEnd + head.length), ctx.source.slice(9, lineEnd - 1)] : undefined
  const joined = prior ? prior[1].split(", ") : []
  // A supplemental virtual (the proofs file) imports the prelude only when it uses a name of it.
  if (ctx.file.supplemental && !imports.size && !joined.length) return
  const loaded = ctx.scope.fresh("$PreludeLoaded")
  const specifiers = [...imports, "$PreludeLoaded"].map(name => {
    let spec = name === "$PreludeLoaded" ? (loaded === name ? name : `${name} as ${loaded}`) : name
    if (TYPE_ONLY.has(name)) spec = "type " + spec
    return spec
  }).concat(joined).sort((a, b) => { const x = a.replace(/^type /, ""), y = b.replace(/^type /, ""); return x < y ? -1 : x > y ? 1 : 0 })
  ctx.edit.replace(0, prior ? prior[0].length : 0, `import { ${specifiers.join(", ")} } from "${module}"; true satisfies ${loaded};\n`)
}
