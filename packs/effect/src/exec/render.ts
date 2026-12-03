// The executable rendering (vibelangmapper render_exec.go): the plan rendered as the code that runs. Its semantics
// are the checking rendering's; only the way a call runs differs, so the JavaScript is fast where the virtual
// TypeScript only types. execText maps one edit to text and knows nothing of the file; the lowering pass before it
// (lowering.ts) makes the file-level decisions and records them as syntax edits of their own. ExecRendering resolves
// helper references to local names and writes the prefix that imports or defines each helper the text used.
import { helperRef, type Edit, type Part } from "../plan.ts"
import type { Names } from "../names.ts"

const pick = (p: Part, open: string, middle: string, close: string): string => p === "open" ? open : p === "middle" ? middle : close
const settledEffect = (e: Edit): string => e.fields.length ? e.fields[0] : helperRef("Effect")
/** The suffix of a contract arg whose edit runs over an arrow's => (lint projections). */
const LINT_ARROW = " arrow"

/** The generator an Effect body or program opens: one that receives the function's this when arg says self. */
export const generatorText = (arg: string): string =>
  arg.includes("self") ? helperRef("$gen") + "({ self: this }, function* () " : helperRef("$gen") + "(function* () "

/** The executable text of e with helper references unresolved, or undefined to leave e out (renderExec). */
export function execText(e: Edit): string | undefined {
  const t = helperRef("$t")
  switch (e.kind) {
    case "patternFlow": case "regionVar": return e.fields[1]
    case "hatch": return e.arg
    case "settledCall":
      return e.arg === "literal" ? pick(e.part, settledEffect(e) + ".all(", "", ", { concurrency: \"unbounded\" })")
        : pick(e.part, settledEffect(e) + ".all((", "", ").map(" + settledEffect(e) + ".exit), { concurrency: \"unbounded\" })")
    case "settledElement": return e.arg === "literal" ? pick(e.part, settledEffect(e) + ".exit(", "", ")") : undefined
    case "settledMap": case "witness": return undefined
    // A region, its completion records and their dispatch run as the checking rendering writes them: $end, $jump,
    // $returned and $jumped have run-time definitions (prologue), and $box and $unboxed are the identity.
    case "syntax": case "region": case "dispatch": case "scopeRegion": return e.text
    case "record":
      if (e.arg === "return value") return pick(e.part, "return ", "", "")
      if (e.arg === "return") return ""
      return e.text
    case "run":
      if (e.arg === "return") return pick(e.part, "(yield* " + helperRef("$returnRun") + "(", "", "))")
      // A written try runs its operand whatever it is: an Effect, a service key or a Config (VIP-5).
      if (e.arg === "service" || e.arg === "try") return pick(e.part, "(yield* ", "", ")")
      // L3: an Effect runs, any other value is the call's value.
      return pick(e.part, "((" + t + " = ", "", "), " + helperRef("$isRun") + "(" + t + ") ? (yield* " + t + ") : " + t + ")")
    case "effectBody": {
      const gen = generatorText(e.arg)
      if (e.arg.startsWith("expr")) return pick(e.part, gen + "{ return ", "", " })")
      if (e.arg.startsWith("block")) return pick(e.part, "() => " + gen, "", ")")
      return pick(e.part, " return " + gen + "{", "", "})")
    }
    case "contract": {
      // The contract's slots stay in a return annotation, which the transpiler erases.
      const arrow = e.arg.endsWith(LINT_ARROW)
      const gen = (arrow ? e.arg.slice(0, -LINT_ARROW.length) : e.arg) === "self"
        ? helperRef("$gen") + "({ self: this }, function* () " : helperRef("$gen") + "(function* () "
      return arrow ? pick(e.part, ": $Contract<", "> => { return " + gen, ")}") : pick(e.part, ": $Contract<", "> { return " + gen, ")}")
    }
    case "program":
      return e.arg.startsWith("expr") ? pick(e.part, generatorText(e.arg) + "{ return ", "", " })") : pick(e.part, generatorText(e.arg), "", ")")
    // L1's dual: the program, also a function that returns it.
    case "dual": return pick(e.part, helperRef("$dual") + "(", "", ")")
    // Only the fork sees the block's private Scope (D19); scoped operations in the block still belong to the caller.
    case "scoped": return pick(e.part, helperRef("$provideScope") + "(", "", ", " + helperRef("$scope") + ")")
    case "producer":
      // The local producer factory takes the body as a function that returns its Effect, run under its Yield handler.
      return pick(e.part, " return " + helperRef("$produce") + "(() => " + generatorText(e.arg).replace(helperRef("$gen"), helperRef("$producerGen")) + "{", "", "}))")
    case "emit":
      // yield x becomes yield* $yield(x), the runtime's Yield operation, and yield* p yield* $yieldAll(p).
      if (e.arg === "delegate") return pick(e.part, helperRef("$yieldAll") + "(", "", ")")
      if (e.arg === "undefined") return "* " + helperRef("$yield") + "(undefined)"
      return pick(e.part, "* " + helperRef("$yield") + "(", "", ")")
    case "each":
      return pick(e.part, "(yield* " + helperRef(e.arg === "stream" ? "$eachStream" : "$each") + "(", "", "))")
    case "fail":
      return e.arg === "void" ? pick(e.part, "return (yield* " + helperRef("$fail") + "(", "", "))")
        : pick(e.part, "return yield* " + helperRef("$fail") + "(", "", ")")
    case "serviceBase": {
      // D45: the key; D40: a reference passes its default.
      const [base, key, name] = e.fields
      if (e.part === "open") return base === "reference" ? helperRef("$reference") + "<" : helperRef("$service") + "<" + name + ", "
      if (e.part === "close") return base === "reference" ? ">(" + JSON.stringify(key) + ", () => " + name + ".defaultValue())" : ">(" + JSON.stringify(key) + ")"
      return base === "reference" ? helperRef("$reference") + "<" + name + ">(" + JSON.stringify(key) + ", () => " + name + ".defaultValue())"
        : helperRef("$service") + "<" + name + ">(" + JSON.stringify(key) + ")"
    }
    case "control": {
      // D2: a control registers its operations and their parameter counts.
      const operations: string[] = [], arities: string[] = []
      for (let i = 1; i + 1 < e.fields.length; i += 2) { operations.push(JSON.stringify(e.fields[i])); arities.push(e.fields[i + 1]) }
      return "\n" + helperRef("$control") + "(" + e.fields[0] + ", [" + operations.join(", ") + "], [" + arities.join(", ") + "]);"
    }
  }
}

/** Helpers that are the identity at run time: a region's boxed return value is the value. */
const IDENTITY = new Set(["$box", "$unboxed"])
/** Helper names that only appear in types; the transpiler erases them with the annotation they stand in. */
const TYPE_HELPERS = new Set(["$Infer", "$PreludeLoaded", "$Contract", "$Handoff"])
/** Prelude exports with no value. */
const TYPE_ONLY = new Set(["Resume", "$Infer", "$TagMatch", "$PreludeLoaded", "$Handoff"])

/** Helpers whose run-time source differs from their name or from the runtime: [module, export]. */
const SOURCES: Readonly<Record<string, readonly [string, string]>> = {
  $streamCallback: ["effect/Stream", "callback"], $producerAndThen: ["effect/Effect", "andThen"],
  $producerProvide: ["effect/Effect", "provideService"], $producerEnd: ["effect/Queue", "end"],
  $gen: ["effect/Effect", "gen"], $join: ["effect/Fiber", "join"], $fail: ["effect/Effect", "fail"],
  $plain: ["vibelang-runtime/internal", "$plainOf"], $promise: ["effect/Effect", "promise"], $sync: ["effect/Effect", "sync"],
  $resume: ["vibelang-runtime/internal", "resume"], $resumeWith: ["vibelang-runtime/internal", "resumeWith"],
  $onExit: ["effect/Effect", "onExit"], $map: ["effect/Effect", "map"], $fnUntraced: ["effect/Effect", "fnUntraced"],
  $scopedBody: ["effect/Effect", "scoped"], $suspend: ["effect/Effect", "suspend"],
  $runForEachWhile: ["effect/Stream", "runForEachWhile"], $runCollect: ["effect/Stream", "runCollect"],
  $isKey: ["effect/Context", "isKey"], $isEffect: ["effect/Effect", "isEffect"], $succeed: ["effect/Effect", "succeed"],
  $ScopeKey: ["effect/Scope", "Scope"], $provideScope: ["effect/Scope", "provide"],
}

/** Defined by the prefix of each file that uses them (prologue); temporaries are declared there too. */
const PROLOGUE = new Set(("$produce $end $Jump $jump $returned $jumped $value $acquire $returnRun $member $dual $asProgram $programs " +
  "$each $eachStream $iterateStream $t $s $scope $iterate $producerGen $adapt").split(" "))
/** D151's Effect functions, called without the Effect. prefix, imported from effect/Effect. */
const D151 = new Set("all die exit forEach interrupt yieldNow log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan".split(" "))
/** The runtime's prelude names and the runtime exports synthesized text names, imported from vibelang-runtime. */
const RUNTIME = new Set(("TaggedError pipe wire fork sync callback Resume runPromise runFork runSync runCallback detach forkIn " +
  "uninterruptible restore interruptible customMatcher Experimental Control handle resume resumeWith abandon").split(" "))
const PRODUCER_QUEUE_KEY = "vibelang-runtime/ProducerQueue"

/** The module and export the executable rendering imports name from, a prelude name or a helper. */
function sourceOf(name: string): readonly [string, string] {
  const known = SOURCES[name]
  if (known) return known
  if (RUNTIME.has(name) || name.startsWith("$")) return ["vibelang-runtime/internal", name]
  if (D151.has(name)) return ["effect/Effect", name]
  return ["effect", name]
}

/** Renders edits as executable text: helper references resolved to local names, and the prefix that provides them. */
export class ExecRendering {
  /** The helpers the rendering resolved, by name. */
  readonly used = new Set<string>()
  private readonly names: Names
  private readonly effectGlobals: ReadonlySet<string>

  constructor(names: Names, effectGlobals: ReadonlySet<string>) { this.names = names; this.effectGlobals = effectGlobals }

  text(e: Edit): string | undefined {
    const text = execText(e)
    return text === undefined ? undefined : this.resolve(text)
  }

  resolve(text: string): string {
    for (;;) {
      const start = text.indexOf("\x01")
      if (start < 0) return text
      const end = text.indexOf("\x02", start)
      if (end < 0) return text
      text = text.slice(0, start) + this.local(text.slice(start + 1, end)) + text.slice(end + 1)
    }
  }

  /** The local name of helper, recording its use; identity helpers resolve to nothing, type helpers to themselves. */
  local(helper: string): string {
    if (IDENTITY.has(helper)) return ""
    if (TYPE_HELPERS.has(helper)) return helper
    this.used.add(helper)
    return this.names.helper(helper)
  }

  /** The imports of the prelude names and helpers the file uses, then the temporaries and prologue helpers. */
  prefix(): string {
    const prologue = this.prologue()
    const byModule = new Map<string, string[]>()
    const add = (module: string, specifier: string): void => { byModule.set(module, [...byModule.get(module) ?? [], specifier]) }
    for (const [key, local] of this.names.imports) {
      const name = key.startsWith("\0") ? key.slice(1) : key
      if (TYPE_ONLY.has(name) || this.names.typeOnly.has(name) || TYPE_HELPERS.has(name) || PROLOGUE.has(name) || IDENTITY.has(name)) continue
      // A helper the checking rendering would use; this one does not.
      if (name.startsWith("$") && !this.used.has(name)) continue
      const [module, exported] = sourceOf(name)
      add(module, local !== exported ? exported + " as " + local : exported)
    }
    // VIP-6: an export of effect/Effect is a global of a .vibe file.
    for (const name of this.effectGlobals) add("effect/Effect", name)
    let out = ""
    for (const module of [...byModule.keys()].sort()) {
      out += "import { " + byModule.get(module)!.sort().join(", ") + " } from " + JSON.stringify(module) + "; "
    }
    out += prologue
    return out ? out + "\n" : ""
  }

  /**
   * The declarations of the temporaries and prologue helpers the rendering used. A region's completion is the
   * returned value itself, the unique $end for a normal end, or a $Jump for a break or continue that leaves it.
   */
  private prologue(): string {
    const used = this.used, l = (name: string): string => this.local(name)
    const returnRun = used.has("$returnRun") ? "const " + l("$returnRun") + " = (value: any): any => value; " : ""
    if (used.has("$produce")) for (const h of ["$streamCallback", "$producerAndThen", "$producerProvide", "$producerEnd", "$suspend"]) l(h)
    if (used.has("$producerGen")) for (const h of ["$gen", "$suspend", "$onExit"]) l(h)
    if (used.has("$iterate")) for (const h of ["$end", "$jump", "$Jump", "$map", "$forOf"]) l(h)
    if (used.has("$iterateStream")) for (const h of ["$end", "$Jump", "$map", "$runForEachWhile"]) l(h)
    if (used.has("$member")) l("$value")
    const parts: string[] = []
    const temps = ["$t", "$s"].filter(t => used.has(t)).map(t => this.names.helper(t))
    // var, not let: a module-level let costs a TDZ check at every use.
    if (temps.length) parts.push("var " + temps.join(", ") + ";")
    const needsJump = used.has("$jump") || used.has("$returned") || used.has("$jumped")
    if (used.has("$end") || used.has("$returned")) parts.push("const " + l("$end") + " = {};")
    if (needsJump) {
      const jump = l("$Jump")
      parts.push("class " + jump + " { constructor(k) { this.k = k } }")
      if (used.has("$jump")) parts.push("const " + l("$jump") + " = (k) => new " + jump + "(k);")
      if (used.has("$returned")) parts.push("const " + l("$returned") + " = (c) => c !== " + l("$end") + " && !(c instanceof " + jump + ");")
      if (used.has("$jumped")) parts.push("const " + l("$jumped") + " = (c, k) => c instanceof " + jump + " && c.k === k;")
    }
    // A Context key is a class, so a function that is a key runs too.
    if (used.has("$value")) parts.push("const " + l("$value") + " = (v) => typeof v === \"function\" && !" + l("$isKey") + "(v) ? v : () => " + l("$gen") + "(function* () { return yield* v });")
    if (used.has("$member")) parts.push("const " + l("$member") + " = (self, key) => { const v = self[key]; return " + l("$value") + "(typeof v === \"function\" ? v.bind(self) : v); };")
    // D14: the acquisition alone receives the region's Scope; the region never installs it in the surrounding Context.
    if (used.has("$acquire")) parts.push("const " + l("$acquire") + " = (scope, v) => " + l("$using") + "(scope, " + l("$isEffect") + "(v) ? v : " + l("$succeed") + "(v));")
    if (used.has("$adapt")) {
      // D268: the runtime marker alone selects the call; a value without one is called as it is.
      const direct = l("$direct")
      parts.push("const " + l("$adapt") + " = (f) => typeof f !== \"function\" ? f : (f[" + direct + "] ?? function (...args) { const d = f[" + direct + "]; " +
        "if (d !== undefined) return Reflect.apply(d, this, args); const result = Reflect.apply(f, this, args); const plain = result?.[Symbol.for(\"vibelang/plainForm\")]; return plain === undefined ? result : plain() });")
    }
    // The function takes the program's prototype and own properties, so it is that Effect too.
    if (used.has("$dual")) parts.push("const " + l("$dual") + " = (program) => { const f = () => program; Object.setPrototypeOf(f, Object.getPrototypeOf(program)); " +
      "for (const k of Reflect.ownKeys(program)) Object.defineProperty(f, k, Object.getOwnPropertyDescriptor(program, k)); return f };")
    if (used.has("$each")) parts.push("const " + l("$each") + " = " + l("$succeed") + ";")
    if (used.has("$eachStream")) parts.push("const " + l("$eachStream") + " = " + l("$runCollect") + ";")
    if (used.has("$iterate")) {
      // The runtime uses tagged loop completions; the checking rendering raw return values, the end sentinel and Jumps.
      const [end, jump, cls, map] = [l("$end"), l("$jump"), l("$Jump"), l("$map")]
      parts.push("const " + l("$iterate") + " = (xs, body, label) => " + map + "(" + l("$forOf") + "((function* () { for (const value of xs) yield value })(), (v) => " + map +
        "(body(v), (c) => c === " + end + " ? { kind: \"normal\" } : c instanceof " + cls + " ? { kind: c.k.slice(0, c.k.indexOf(\":\")), label: c.k.slice(c.k.indexOf(\":\") + 1) } : { kind: \"return\", value: c }), label), (c) => c.kind === \"normal\" ? " +
        end + " : c.kind === \"return\" ? c.value : " + jump + "(c.kind + \":\" + c.label));")
    }
    if (used.has("$iterateStream")) {
      const [end, cls, map] = [l("$end"), l("$Jump"), l("$map")]
      parts.push("const " + l("$iterateStream") + " = (xs, body, label) => " + map + "(" + l("$runForEachWhile") + "(xs, (v) => " + map + "(body(v), (c) => c === " + end +
        " || c instanceof " + cls + " && c.k.startsWith(\"continue:\"))), () => " + end + ");")
    }
    if (used.has("$produce")) {
      parts.push("const " + l("$produce") + " = (body) => " + l("$streamCallback") + "((queue) => " + l("$producerAndThen") + "(" + l("$producerProvide") + "(" + l("$suspend") +
        "(body), { key: " + JSON.stringify(PRODUCER_QUEUE_KEY) + " }, queue), " + l("$producerEnd") + "(queue)), { bufferSize: 1, strategy: \"suspend\" });")
    }
    if (used.has("$producerGen")) {
      // Effect.gen does not close a native generator when an Effect fails or a consumer abandons it. Drain return()
      // under onExit so native finally blocks can themselves yield their cleanup Effects.
      const gen = l("$gen")
      parts.push("const " + l("$producerGen") + " = (options, body) => " + l("$suspend") + "(() => { const it = body ? body.call(options.self) : options(); return " + l("$onExit") +
        "(" + gen + "(() => it), () => " + gen + "(function* () { let s = it.return(undefined); while (!s.done) { const v = yield s.value; s = it.next(v) } })); });")
    }
    if (used.has("$asProgram") || used.has("$programs")) {
      parts.push("const " + l("$asProgram") + " = (v) => typeof v === \"function\" && !" + l("$isEffect") + "(v) && !" + l("$isKey") + "(v) ? " + l("$suspend") +
        "(() => { const result = v(); return " + l("$isRun") + "(result) ? result : " + l("$succeed") + "(result); }) : v;")
    }
    if (used.has("$programs")) {
      parts.push("const " + l("$programs") + " = (xs) => Symbol.iterator in xs ? Array.from(xs, " + l("$asProgram") + ") : Object.fromEntries(Object.entries(xs).map(([k, v]) => [k, " + l("$asProgram") + "(v)]));")
    }
    return returnRun + parts.join(" ")
  }
}
