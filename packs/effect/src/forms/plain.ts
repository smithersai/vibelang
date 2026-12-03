// D282 and D296 (vibelangmapper plain_contract_effects.go, purity.go callObstacle, builtin_contracts.go,
// project.go mayBeServiceKey, value_calls.go pinnedContextKey): a plain return contract never fails and needs
// nothing, so it cannot run a named Effect operation, and a throw that can escape it is a failure it cannot have
// (EK9203). A generator with a JavaScript iterator annotation follows the same rule for throws.
import type { ts } from "vibelang-lang-mapper"
import { builtinGlobals, preludeNames } from "../names.ts"
import type { Projector } from "../projector.ts"
import { argument, holdsProgram } from "./argument.ts"
import { nameChain, Resolver, unwrapType } from "./resolve.ts"
import { declaredServices, isServiceClass, isServiceShapeClass } from "./services.ts"

const CodePlainContractEffect = 9203
const ThrowMessage = "A plain function can't throw: its return annotation makes it a plain function, which never fails. Make it an Effect function, A!E!; or fail with a defect instead, die(error), annotated A!!; or escape to TypeScript in a .ts file or a module block."
const EffectMessage = "A function with a plain return contract cannot run an Effect. Write an Effect return contract instead."
const GeneratorMessage = "A JavaScript generator can't throw: its iterator annotation makes it one, which never fails. Remove the annotation to make it a producer, a Stream whose throw fails the Stream, or escape to TypeScript in a module block or a .ts file."

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean))
/** The prelude names whose calls are Effect operations (purity.go effectOperations). */
const EFFECT_OPERATIONS = words(`all die exit forEach log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan
  fork handle resume resumeWith abandon sync callback runPromise runFork runSync runCallback detach forkIn interrupt yieldNow
  uninterruptible restore interruptible try attempt suspend handoff`)
/** effect's root modules with Effect-returning call signatures (purity.go effectModules). */
const EFFECT_MODULES = words(`Arbitrary Cache Cause Channel Clock ConfigProvider Console DateTime Deferred Effect Effectable
  ErrorReporter Fiber FiberHandle FiberMap FiberSet Filter Latch Layer LayerMap LayerRef LogLevel Logger Metric
  PartitionedSemaphore Pool PubSub Pull Queue Random RcMap RcRef Ref Request RequestResolver Resource Schedule Schema
  SchemaGetter SchemaParser Scope ScopedCache ScopedRef Semaphore Stream SubscriptionRef SynchronizedRef TxChunk
  TxDeferred TxHashMap TxHashSet TxPriorityQueue TxPubSub TxQueue TxReentrantLock TxRef TxSemaphore TxSubscriptionRef`)
const PURE_OBJECTS = words("Math Number JSON")
const PURE_FUNCTIONS = words("String Number Boolean parseInt parseFloat isNaN isFinite")
const PURE_MEMBERS: Readonly<Record<string, ReadonlySet<string>>> = { Object: words("keys values entries"), Array: words("isArray"), String: words("fromCharCode fromCodePoint") }
/** Global objects whose members are plain functions, never service keys. */
const JAVASCRIPT_GLOBALS = words("Math JSON Object Promise Date Reflect Proxy Map Set WeakMap WeakSet Error Intl Atomics ArrayBuffer Uint8Array TextEncoder TextDecoder URL Buffer")

type Obstacle = 0 | 1 | 2
const None = 0, Unknown = 1, Blocking = 2

class PlainCheck {
  readonly r: Resolver
  readonly p: Projector
  readonly t: typeof ts
  private servicesValue: ReadonlyMap<string, ts.ClassDeclaration> | undefined

  constructor(p: Projector) { this.p = p; this.t = p.t; this.r = new Resolver(p) }

  get services(): ReadonlyMap<string, ts.ClassDeclaration> { return this.servicesValue ??= declaredServices(this.r) }

  /** builtinFailure: an unshadowed shipped contract's failure class (JSON.parse: SyntaxError), or "". */
  builtinFailure(call: ts.CallExpression): string {
    const named = nameChain(this.t, call.expression)
    if (!named || call.questionDotToken || this.r.binding(named.root, named.root.text)) return ""
    return this.r.table.builtin([named.root.text, ...named.chain].join("."))
  }

  private isPreludeName(name: string): boolean {
    const n = this.p.names
    return preludeNames.has(name) && !n.declared.has(name) && !n.topLevel.has(name)
  }

  private isEffectImport(name: string): boolean {
    const from = this.p.names.importedFrom.get(name)
    return from !== undefined && (from === "effect" || from.startsWith("effect/") || from.startsWith("@effect/") || from === "vibelang-runtime") &&
      this.p.names.declarations.get(name) === 1
  }

  private isPureGlobal(call: ts.CallExpression): boolean {
    const t = this.t, declared = this.p.names.declared
    if (call.questionDotToken) return false
    const target = call.expression
    if (t.isIdentifier(target)) return PURE_FUNCTIONS.has(target.text) && !declared.has(target.text)
    if (t.isPropertyAccessExpression(target)) {
      const receiver = target.expression
      if (!t.isIdentifier(receiver) || target.questionDotToken || declared.has(receiver.text)) return false
      return PURE_OBJECTS.has(receiver.text) || !!(Object.hasOwn(PURE_MEMBERS, receiver.text) && PURE_MEMBERS[receiver.text].has(target.name.text))
    }
    return false
  }

  /** pinnedContextKey: a Context key export of the pinned declarations, through import aliases. */
  pinnedContextKey(receiver: ts.Node): boolean {
    const named = nameChain(this.t, receiver)
    return !!named && this.r.table.valueModule(this.r.calleeOf(named.root, named.chain, 0).canonical) === "effect/Context"
  }

  /** mayBeServiceKey: a pinned Context key, or a capitalized name that may hold a key. */
  mayBeServiceKey(receiver: ts.Node): boolean {
    if (this.pinnedContextKey(receiver)) return true
    if (!this.t.isIdentifier(receiver) || this.p.isSynthesizedNode(receiver)) return false
    const name = receiver.text
    if (name === "" || name[0] < "A" || name[0] > "Z") return false
    if (this.services.has(name)) return true
    const from = this.p.names.importedFrom.get(name)
    if (from !== undefined) return from !== "effect" && !from.startsWith("effect/")
    return !(preludeNames.has(name) || builtinGlobals.has(name) || JAVASCRIPT_GLOBALS.has(name)) || this.p.names.declared.has(name)
  }

  /** callObstacle with no same-file callee answers: what a call shows about how it runs. */
  callObstacle(call: ts.CallExpression): Obstacle {
    const t = this.t
    if (this.builtinFailure(call) !== "") return Blocking
    if (this.isPureGlobal(call)) return None
    const target = call.expression
    if (t.isIdentifier(target)) {
      const name = target.text
      if (call.arguments.length === 0 && this.mayBeServiceKey(target)) return Blocking
      if (EFFECT_OPERATIONS.has(name) && (this.isPreludeName(name) || this.isEffectImport(name))) return Blocking
    } else if (t.isPropertyAccessExpression(target) && t.isIdentifier(target.expression)) {
      const name = target.expression.text
      if (this.isEffectImport(name) || EFFECT_MODULES.has(name) && this.isPreludeName(name)) return Blocking
      if (this.mayBeServiceKey(target.expression)) return Blocking
    }
    return Unknown
  }

  /** plainContractEffectCall: a call that names an Effect operation, a service member, or a table Effect. */
  effectCall(call: ts.CallExpression): boolean {
    const t = this.t, r = this.r
    if (holdsProgram(r, call)) return false
    if (this.builtinFailure(call) !== "" || this.callObstacle(call) !== Blocking) return false
    if (r.callee(call).kind === "table") return r.returnsEffect(call)
    let receiver: ts.Node = call.expression
    if (t.isPropertyAccessExpression(receiver)) receiver = receiver.expression
    if (t.isIdentifier(receiver) && this.mayBeServiceKey(receiver)) {
      const declaration = r.binding(receiver, receiver.text)
      return this.pinnedContextKey(receiver) || !!declaration && (isServiceClass(r, declaration) || isServiceShapeClass(r, declaration))
    }
    return true
  }

  /** invokedForm: the arrow the parser writes for a form that runs where it stands, (() => { … })(). */
  invoked(node: ts.Node): boolean { return this.p.doArrow(node) }

  /** A throw: a throw statement, or the stand-in of a throw expression. */
  isThrow(node: ts.Node): boolean {
    return this.t.isThrowStatement(node) || this.t.isVoidExpression(node) && this.p.reading.throws.has(this.p.tokenStart(node))
  }

  /** throwCaught: a try block of fn, one of caught, encloses throw, through invoked forms. */
  private throwCaught(node: ts.Node, fn: ts.Node, caught: ReadonlySet<ts.Node>): boolean {
    const t = this.t
    for (let n = node.parent; n && n !== fn; n = n.parent) {
      if (caught.has(n)) return true
      if ((t.isFunctionLike(n) || t.isClassLike(n)) && !this.invoked(n)) return false
    }
    return false
  }

  private report(node: ts.Node, message: string): void {
    const start = this.p.tokenStart(node)
    this.p.diagnostics.push({ start, length: node.end - start, code: CodePlainContractEffect, message })
  }

  /** The walk of a plain body: the first escaping throw or Effect call ends it, as the mapper's ForEachChild does. */
  check(fn: ts.SignatureDeclaration, calls: boolean): void {
    const t = this.t
    const body = (fn as ts.FunctionLikeDeclaration).body
    if (!body) return
    const caught = new Set<ts.Node>()
    const visit = (node: ts.Node): boolean => {
      if (this.invoked(node)) return !!t.forEachChild((node as ts.ArrowFunction).body, visit)
      if (t.isFunctionLike(node) || t.isClassLike(node)) return false
      if (t.isTryStatement(node) && node.catchClause) caught.add(node.tryBlock)
      if (this.isThrow(node) && !this.throwCaught(node, fn, caught)) {
        this.report(node, calls ? ThrowMessage : GeneratorMessage)
        return true
      }
      if (calls && t.isExpression(node) && argument(this.r, node).byName && !holdsProgram(this.r, node)) return false
      if (calls && t.isCallExpression(node) && this.effectCall(node)) {
        this.report(node, EffectMessage)
        return true
      }
      return !!t.forEachChild(node, visit)
    }
    visit(body)
  }
}

const checks = new WeakMap<Projector, PlainCheck>()
const checkOf = (p: Projector): PlainCheck => {
  let c = checks.get(p)
  if (!c) { c = new PlainCheck(p); checks.set(p, c) }
  return c
}

/** checkPlainContractEffects (D282). */
export function checkPlainContract(p: Projector, fn: ts.SignatureDeclaration): void { checkOf(p).check(fn, true) }

/** checkPlainGeneratorThrows (D296): a throw that can escape a generator with a JavaScript iterator annotation. */
export function checkPlainGeneratorThrows(p: Projector, fn: ts.SignatureDeclaration): void { checkOf(p).check(fn, false) }

/** HasJavaScriptIteratorReturn: a return annotation naming a JavaScript iterator or iterable type (D271). */
export function hasJavaScriptIteratorReturn(t: typeof ts, fn: ts.SignatureDeclaration): boolean {
  const type = unwrapType(t, fn.type)
  if (!type || !t.isTypeReferenceNode(type)) return false
  const name = t.isQualifiedName(type.typeName) ? type.typeName.right : type.typeName
  return ["Generator", "Iterator", "IterableIterator", "Iterable", "AsyncGenerator", "AsyncIterator", "AsyncIterableIterator", "AsyncIterable"].includes(name.text)
}
