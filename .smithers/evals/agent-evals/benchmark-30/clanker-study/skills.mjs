// 5 balanced, comprehensive cached language skills for fair benchmarking.
// Every skill covers the exact Effect 4.1.6 semantics and export contract (`run()`).

export const SKILLS = {
  "effect-ts": `# Effect 4.1 TypeScript Skill (strict: true, effect@4.1.6)

Write strict TypeScript using Effect 4.1.6. Export \`export const run = () => ...\` (or \`export const run: Effect.Effect<...>\`) returning an Effect that produces the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`ts code block with no commentary.

## Effect 4.1 API Reference (Note Effect 4 changes from Effect 3!)
- Imports: \`import { Clock, Config, ConfigProvider, Context, Data, Deferred, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"\` (import only what you use).
- **Tagged Errors**: \`class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}\`
  - Fail: \`Effect.fail(new NotFound({ id }))\` (inside \`Effect.gen\`, write \`return yield* Effect.fail(...)\`).
  - Recover all errors: \`.pipe(Effect.catch((e) => Effect.succeed(fallback)))\` — **NOTE: Effect 4 uses \`Effect.catch\`, NOT \`Effect.catchAll\`!**
  - Selective recovery: \`eff.pipe(Effect.catch((e) => e._tag === "NotFound" ? Effect.succeed("missing") : Effect.fail(e)))\` (re-failing narrows the error channel).
  - Retry selectively: \`Effect.retry(eff, { times: 3, while: (e) => e instanceof Unavailable })\`. Wrap stateful thunks with \`Effect.suspend(() => ...)\` or \`Effect.gen(function* () { ... })\` so each retry re-executes!
  - Exit inspection: \`const ex = yield* Effect.exit(eff)\`; \`if (Exit.isSuccess(ex)) { ex.value } else { ex.cause.reasons }\` — **NOTE: Effect 4 Cause has \`.reasons\` array (empty check: \`ex.cause.reasons.length === 0\`)!**
- **Services & Layers (Effect 4)**:
  - Service declaration: \`class Store extends Context.Service<Store, { get(id: string): Effect.Effect<string, Missing> }>()("app/Store") {}\` — **NOTE: Effect 4 uses \`Context.Service\`, NOT \`Context.Tag\`!**
  - Reference with default: \`const Flags = Context.Reference<{ readonly beta: boolean }>("app/Flags", { defaultValue: () => ({ beta: false }) })\`
  - Lookup: \`const store = yield* Store\`
  - Layers: \`Layer.succeed(Store, impl)\`, \`Layer.effect(Fmt, Effect.gen(function* () { const p = yield* Prefix; return { ... } }))\`, \`Layer.provideMerge(FmtLive, PrefixLive)\`, \`Layer.merge(L1, L2)\`.
  - Provide: \`eff.pipe(Effect.provide(layer))\` or \`eff.pipe(Effect.provideService(Flags, { beta: true }))\`.
- **Structured Concurrency**:
  - Parallel tuple/array: \`yield* Effect.all([a(), b()], { concurrency: "unbounded" })\`
  - Race (first finish, interrupts losers): \`yield* Effect.raceAllFirst([fast, slow])\` — **NOTE: Effect 4 uses \`Effect.raceAllFirst\`!**
  - All settled: \`yield* Effect.all([Effect.exit(a()), Effect.exit(b())], { concurrency: "unbounded" })\`
  - Bounded parallel loop: \`yield* Effect.forEach(items, (x) => Effect.gen(function* () { ... }), { concurrency: 2, discard: true })\`
  - Fibers & Deferred: \`const gate = yield* Deferred.make<string>()\`; \`const f = yield* Effect.forkChild(work)\` (**Effect 4 uses \`Effect.forkChild\`**); \`yield* Deferred.succeed(gate, "go")\`; \`const r = yield* Fiber.join(f)\`; \`yield* Effect.sleep("5 millis")\`.
  - Interruption hook: \`eff.pipe(Effect.onInterrupt(() => Effect.sync(() => { ... })))\`.
- **Resources & Streams**:
  - Scoped resource: \`Effect.scoped(Effect.gen(function* () { const h = yield* Effect.acquireRelease(acquireEff, (h) => releaseEff); ... }))\` (releases in LIFO order on success or failure).
  - Uninterruptible with restore: \`yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () { ...; yield* restore(inner); ... }))\`.
  - Guaranteed finalizer: \`eff.pipe(Effect.ensuring(Effect.sync(() => { ... })))\`.
  - Streams: \`Stream.fromIterable(arr)\` or \`Stream.make(...)\`; consume with early stop: \`yield* Stream.runForEachWhile(stream, (n) => Effect.sync(() => { ...; return shouldContinue }))\`.
- **Boundaries & Config**:
  - Throwing sync code: \`Effect.try({ try: () => JSON.parse(raw) as unknown, catch: (e) => new BadJson({ raw }) })\`.
  - Promise bridge: \`Effect.tryPromise({ try: () => fn(id), catch: (e) => new UpstreamErr({ ... }) })\`.
  - Config (Effect 4): \`Config.withDefault(Config.String("APP_ENV"), "dev")\` (**capitalized \`Config.String\`, \`Config.Number\`**), provided with \`ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))\`.
- **Schema & Tagged Unions**:
  - \`const ModelSchema = Schema.Struct({ count: Schema.Number }); type Model = typeof ModelSchema.Type\`
  - \`type Msg = Data.TaggedEnum<{ Inc: {}; Add: { readonly title: string } }>; const Msg = Data.taggedEnum<Msg>()\` -> \`Msg.Inc()\`, \`Msg.Add({ title: "a" })\`, discriminate via \`switch (msg._tag)\`.

## Worked Examples
\`\`\`ts
import { Context, Data, Effect, Layer } from "effect"
class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}
class Users extends Context.Service<Users, { find(id: string): Effect.Effect<string, NotFound> }>()("app/Users") {}
const UsersLive = Layer.succeed(Users, {
  find: (id) => id === "1" ? Effect.succeed("Ada") : Effect.fail(new NotFound({ id })),
})
export const run = () =>
  Effect.gen(function* () {
    const u = yield* Users
    const name = yield* u.find("99").pipe(Effect.catch(() => Effect.succeed("Guest")))
    return { name }
  }).pipe(Effect.provide(UsersLive))
\`\`\`
`,

  "vibe-human": `# Vibe (VibeLang) Skill

Write idiomatic VibeLang (\`.vibe\`). Export \`export effect function run() { ... }\` returning the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`vibe code block with no commentary.

## Core Model & Globals
- \`effect\` goes where \`async\` goes: \`effect function load(id: string) { ... }\`, \`effect (id: string) => ...\`, \`effect { ... }\` (cold Effect), \`effect function* gen() { yield x }\` (Stream producer).
- Inside \`effect\` functions/blocks, \`try e\` runs an Effect and yields its value (like \`yield*\`). \`throw new Err({ ... })\` fails typed (\`Effect.fail\`).
- Synchronous plain functions CANNOT \`throw\` or call throwing JS APIs like \`JSON.parse\`. Make them \`effect\` or wrap throwing calls with \`try Effect.try({ try: () => JSON.parse(s), catch: (e) => ... })\`.
- \`A!E!R\` means \`Effect.Effect<A, E, R>\`. Omitted slots are \`never\`: \`string!!\` = infallible/no services, \`string!NotFound\` = fails with \`NotFound\`, \`FormMsg!!SubmitApi\` = infallible requiring \`SubmitApi\`. Omit return type to infer.
- All \`Effect\` exports (\`retry\`, \`timeout\`, \`sleep\`, \`all\`, \`sync\`, \`tryPromise\`, \`scoped\`, \`acquireRelease\`, \`ensuring\`, \`onInterrupt\`, \`exit\`, ...) and root \`effect\` modules (\`Schema\`, \`Layer\`, \`Stream\`, \`Config\`, \`ConfigProvider\`, \`Clock\`, \`Deferred\`, \`Exit\`, ...) are **globals** (no imports needed!). Clashing names stay qualified: \`Effect.try\`, \`Effect.succeed\`, \`Effect.void\`.
- No \`await\` or JS \`try { } catch/finally { }\` statements inside \`effect\` code. No \`node:*\` imports or \`process.env\`.

## Exact Syntax Forms
- **Errors**: \`error NotFound { id: string }\`, \`error Timeout\`. Throw: \`throw new NotFound({ id })\`.
- **Recovery**:
  - Plain handler (returns success value, CANNOT \`throw\`): \`e catch (err) => fallback\` or \`e catch () => fallback\`. Note: parenthesize effect blocks before catch: \`(effect { ... }) catch (e) => ...\`.
  - Effect handler (can \`try\` and \`throw\`): \`e catch effect (err) => { ... }\` or \`e catch effect (err) => match (err) { when NotFound: "missing"; default: throw err; }\`.
  - Never combine \`try\` and \`catch\` on the same expression: write \`e catch () => x\`, NOT \`try e catch () => x\`.
- **Retry**: \`try retry(flaky, { times: 3, while: (e) => e instanceof Unavailable })\`.
- **Services & Layers**:
  - \`service Users { find(id: string): string!NotFound }\` (optional \`static readonly defaultValue = () => ({ ... })\` for \`Context.Reference\`).
  - Lookup: \`const u = try Users\` or \`(try Users).prop\`. Never \`new Users()\` or \`extends Users\`.
  - Layer: \`Layer.succeed(Users, { find: effect (id: string) => ... })\`, \`Layer.effect(Fmt, effect { const p = try Prefix; return { ... } })\`, \`Layer.provideMerge(A, B)\`, \`Layer.merge(A, B)\`.
  - Provide statement: \`provide AppLive { ... }\` or \`provide Tenant = { name: "prod" } { ... }\`.
- **Concurrency**:
  - \`const [a, b] = try.all [f(), g()]\` (parallel)
  - \`const w = try.race [fast, slow]\` (first finish, interrupts losers)
  - \`const exits = try.allSettled [a(), b()]\` (array of \`Exit\`)
  - \`for concurrent(2) (const x of xs) { try work(x) }\` (bounded parallel loop; \`continue\` ok, no \`break\`/\`return\`)
  - \`const f = fork effect { ... }\`; \`const r = join f\`; \`const g = try Deferred.make<string>()\`; \`try Deferred.succeed(g, "go")\`; \`try Deferred.await(g)\`.
- **Resources & Streams**:
  - \`try scoped(effect { const h = try acquireRelease(acquireEff, (h) => releaseEff); ... })\`
  - \`uninterruptible { ...; restore { ... }; ... }\`
  - \`ensuring(effect { ... }, sync(() => { ... }))\`
  - \`onInterrupt(effect { ... }, () => sync(() => { ... }))\`
  - Producer & consumer: \`effect function* nums(n: number) { for (let i = 1; i <= n; i++) yield i }\` (cannot \`return value\`); \`for try (const x of nums(20)) { if (...) continue; if (...) break; }\`.
- **Data, Schema & Pattern Matching**:
  - \`schema Model { readonly count: number }\`
  - \`data Msg { Inc; Add { title: string } }\` -> \`Msg.Inc()\`, \`Msg.Add({ title: "x" })\`
  - Exhaustive \`match\`:
    \`\`\`vibe
    match (msg) {
      when { _tag: "Inc" }: count + 1;
      when { _tag: "Add", let title }: title.length;
    }
    match (outcome) {
      when Exit.Success(let v): { status: "ok", value: v };
      when Exit.Failure(let cause): { status: "failed", empty: cause.reasons.length === 0 };
    }
    \`\`\`
  - Note: matching error instances in \`catch effect\`: \`when NotFound: "missing"; default: throw e;\`.
- **Boundaries & Config**:
  - \`try Effect.try({ try: () => JSON.parse(raw) as unknown, catch: () => new InvalidJson({ raw }) })\`
  - \`try tryPromise({ try: () => fetchToken(id), catch: (c) => new UpstreamError({ id, message: String(c) }) })\`
  - \`ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))\` + \`try Config.withDefault(Config.String("APP_ENV"), "dev")\`.

## Worked Example
\`\`\`vibe
error NotFound { id: string }
service Users { find(id: string): string!NotFound }
const UsersLive = Layer.succeed(Users, {
  find: effect (id: string) => { if (id === "1") return "Ada"; throw new NotFound({ id }) }
})
export effect function run() {
  provide UsersLive {
    const u = try Users
    const name = u.find("99") catch () => "Guest"
    return { name }
  }
}
\`\`\`
`,

  "vibe-micro": `# Vibe-Micro Skill (Token-Aligned Compact VibeLang)

Vibe-Micro is a maximally token-efficient dialect of VibeLang that compiles 1:1 to VibeLang (\`.vibe\`). Export \`pub ef run() { ... }\` returning the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`vmicro code block with no commentary. Prefer 1-space indentation (minimizes BPE tokens).

## Vibe-Micro Syntax (All Effect globals like \`retry\`, \`sleep\`, \`scoped\`, \`acquireRelease\`, \`ensuring\`, \`onInterrupt\`, \`exit\`, \`sync\`, \`Layer\`, \`Config\`, \`ConfigProvider\`, \`Deferred\`, \`Exit\`, \`Effect\` are built-in — NO imports needed!)

- **Functions & Effects**:
  - \`ef name(p: T): Ret { ... }\` = effect function
  - \`pub ef run() { ... }\` = exported effect function
  - \`ef* name(p: T) { yield x }\` = effect stream producer (cannot return a value)
  - \`fn name(p: T): Ret { ... }\` = pure sync function (cannot \`throw\` or call throwing JS APIs)
  - \`ef (x: T) => ...\` / \`ef { ... }\` = effect arrow / cold effect block
  - \`try e\` runs an Effect inside \`ef\` code. Return type \`A!E!R\` (e.g. \`string!NotFound\`, \`string!!\`, \`FormMsg!!Api\`). Omit return type to infer.
- **Positional Errors & \`fail\`**:
  - Declare: \`err NotFound(id: string)\`, \`err ConfigError(key: string, detail: string)\` (fields are positional AND named!).
  - Fail: \`fail NotFound(id)\`, \`fail ConfigError(key, "bad")\` (positional args auto-map to declared field names!), or \`fail e\` to re-throw caught error variable \`e\`.
- **Records, Enums & Services**:
  - \`rec Model { count: number; name: string }\` = readonly schema (fields are automatically \`readonly\`).
  - \`enum Msg { Inc; Add(title: string); Loaded(items: readonly string[]) }\` = tagged union.
    - Construct positionally: \`Msg.Inc()\`, \`Msg.Add("write")\`, \`Msg.Loaded(items)\`!
  - \`svc Store { get(id: string): string!Missing }\` = service (supports \`static readonly defaultValue = () => ({ ... })\`).
    - Lookup: \`const s = try Store\`. Layers: \`Layer.succeed(Store, { get: ef (id: string) => ... })\`, \`Layer.effect(Fmt, ef { ... })\`, \`Layer.provideMerge(A, B)\`, \`Layer.merge(A, B)\`.
    - Provide: \`provide LayerExpr { ... }\` or \`provide Tenant = { name: "prod" } { ... }\`.
- **Compact Exhaustive \`match\`** (use \`=>\`, NO \`when { _tag }\` boilerplate!):
  - \`match msg { Inc => { count: m.count + 1 }; Add(title) => ... }\` (positional bindings auto-bind declared variant fields!)
  - \`match outcome { Exit.Success(v) => { status: "ok", value: v }; Exit.Failure(c) => { status: "failed", empty: c.reasons.length === 0 } }\` (or \`Exit.Failure => failures++\`)
  - Error match: \`match e { NotFound => "missing"; RateLimited => \`retry:\${e.retryAfter}\`; _ => fail e }\`
- **Recovery & Bridges**:
  - Plain catch (cannot fail): \`expr catch (e) => val\` or \`expr catch () => val\`. Parenthesize \`(ef { ... }) catch (e) => ...\`! Never write \`try expr catch ...\`.
  - Effect catch (can \`try\` / \`fail\`): \`expr catch! (e) => { ... }\` or \`expr catch! (e) => match e { ... }\`.
  - Throwing JS bridge: \`try try!(() => JSON.parse(raw) as unknown, (e) => new InvalidJson({ raw }))\`
  - Promise bridge: \`try tryP(() => fetchToken(id), (e) => new UpstreamError({ id, message: String(e) }))\`
- **Concurrency, Resources & Streams**:
  - \`try.all [a(), b()]\`, \`try.race [fast, slow]\`, \`try.allSettled [a(), b()]\`
  - \`for par(2) (const x of xs) { ... }\` (bounded concurrent loop)
  - \`for try (const n of gen(20)) { if (...) continue; if (...) break; }\`
  - \`const f = fork ef { ... }\`; \`const r = join f\`
  - \`try scoped(ef { const h = try acquireRelease(acq, (h) => rel); ... })\`
  - \`unint { ...; restore { ... }; ... }\`
  - \`ensuring(ef { ... }, sync(() => { ... }))\`; \`onInterrupt(ef { ... }, () => sync(() => { ... }))\`
  - \`try retry(flaky, { times: 3, while: (e) => e instanceof Unavailable })\`
  - \`ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))\` + \`try Config.withDefault(Config.String("APP_ENV"), "dev")\`

## Worked Examples
\`\`\`vmicro
err NotFound(id: string)
err RateLimited(retryAfter: number)
svc Users { find(id: string): string!(NotFound | RateLimited) }
enum Status { Idle; Ready(name: string) }
ef load(id: string) {
 const u = try Users
 return u.find(id) catch! (e) => match e {
  NotFound => "guest"
  RateLimited => fail e
 }
}
pub ef run() {
 const live = Layer.succeed(Users, { find: ef (id: string) => { if (id === "1") return "Ada"; fail NotFound(id) } })
 provide live {
  const [a, b] = try.all [load("1"), load("9")]
  const st = Status.Ready(a)
  const label = match st { Idle => "idle"; Ready(name) => name }
  return { label, b }
 }
}
\`\`\`
`,

  "vibe-toon": `# Vibe-TOON Skill (Brace-Free Tabular/Indent VibeLang)

Vibe-TOON is a brace-free, indentation-structured, tabular dialect of VibeLang (inspired by TOON + Python + ML) that compiles 1:1 to VibeLang (\`.vibe\`). Export \`pub run()\` returning the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`vtoon code block with no commentary. Use 1-space indentation for nested blocks.

## Vibe-TOON Grammar (All Effect globals: \`retry\`, \`sleep\`, \`scoped\`, \`acquireRelease\`, \`ensuring\`, \`onInterrupt\`, \`exit\`, \`sync\`, \`Layer\`, \`Config\`, \`ConfigProvider\`, \`Deferred\`, \`Exit\`, \`Effect\` are built-in — NO imports!)

- **Tabular Declarations**:
  - Errors (grouped with \`|\`, positional fields): \`err NotFound(id:string) | RateLimited(retryAfter:number) | Empty\`
  - Records (readonly schema): \`rec TodoItem: title:string, done:boolean\` (or indented lines)
  - Enums (tagged union, positional constructors \`Msg.Add("x")\`, \`Msg.Inc()\`):
    \`enum LoadState: Idle | Loading(query:string) | Ready(items:readonly string[]) | Errored(message:string)\`
  - Services:
    - Single-member: \`svc Cache: get(id:string): string!CacheMiss\`
    - Multi-member / Reference:
      \`\`\`vtoon
      svc FeatureFlags:
       ro beta:boolean
       default: () => ({ beta: false })
      \`\`\`
- **Functions (default-effectful, implicit return of final expression!)**:
  - \`def name(p:T): Ret\` + indented body = effect function. One-liner: \`def fetchUser() => "Ada"\`.
  - \`pub run()\` + indented body = exported effect function.
  - \`gen name(p:T)\` + indented body = effect stream producer (\`yield x\`; cannot return a value).
  - \`pure name(p:T): Ret\` + indented body (or \`=> expr\`) = pure sync function (cannot \`throw\` or call throwing JS APIs).
  - Inline effect lambdas/blocks inside expressions: \`ef (x:string) => ...\` or \`ef { ... }\`, or block assignment:
    \`\`\`vtoon
    flaky = ef:
     attempts++
     if attempts < 3: fail Unavailable(attempts)
     "ok"
    \`\`\`
- **Bindings & Statements (NO \`const\`/\`let\` keywords needed; auto-tracked!)**:
  - \`x = expr\`, \`x: string[] = []\`, \`[a, b] = try.all [f(), g()]\`. Reassigning an already-bound variable updates it cleanly.
  - \`if cond: stmt\` (single line) OR \`if cond:\` + indented block.
  - \`for par(2) item in items:\` + indented body (bounded concurrent loop).
  - \`for try n in stream:\` + indented body (stream consumer; \`continue\`/\`break\` ok).
  - \`for i in 1..max:\` + indented body (inclusive numeric loop).
  - \`for x in xs:\` + indented body.
  - \`provide LayerExpr:\` or \`provide Tenant = { name: "prod" }:\` + indented body.
  - \`unint:\` + indented body, containing \`restore:\` + indented body.
  - \`try scoped:\` or \`work = scoped:\` + indented body (auto-wraps \`scoped(effect { ... })\`).
  - \`FmtLive = Layer.effect(Fmt):\` + indented body (auto-wraps \`Layer.effect(Fmt, effect { ... })\`).
- **Effects, Errors, Recovery & Matching**:
  - Run effect: \`try expr\`. Fail typed: \`fail ErrName(arg1, arg2)\` or \`fail e\`.
  - Plain catch: \`expr catch e => val\` or \`expr catch _ => val\`. (Never write \`try expr catch ...\`; parenthesize inline \`(ef { ... }) catch e => ...\`!)
  - Effect catch (can \`try\`/\`fail\`):
    - Single expr: \`cache.get(id) catch! _ => try db.get(id)\`
    - Block: \`parse(raw) catch! e:\` + indented statements (e.g. \`fail ConfigError(key, e.raw)\`)
    - **Fused catch + match**:
      \`\`\`vtoon
      callApi(kind) catch! e:
       NotFound: "missing"
       RateLimited: \`retry:\${e.retryAfter}\`
       _: fail e
      \`\`\`
  - Exhaustive \`match expr:\` + indented \`Pattern: resultExpr\` arms:
    - Enum: \`Idle: "Idle"\`, \`Loading(query): \`Loading:\${query}\`\`, \`Add(title): { ...model, items: [...model.items, { title, done: false }] }\`
    - Exit: \`Exit.Success(v): { status: "ok", value: v }\`, \`Exit.Failure(cause): { status: "failed", empty: cause.reasons.length === 0 }\`, \`Exit.Failure: failures++\`
    - Wildcard: \`_: ...\`
  - Bridges:
    - Sync throwing: \`try try!(() => JSON.parse(raw) as unknown, () => new InvalidJson({ raw }))\`
    - Promise: \`try tryP(() => fetchToken(id), (c) => new UpstreamError({ id, message: String(c) }))\`
  - Concurrency helpers: \`try.all [...]\`, \`try.race [...]\`, \`try.allSettled [...]\`, \`fiber = fork ef { ... }\`, \`result = join fiber\`, \`try retry(flaky, { times: 3, while: (e) => e instanceof Unavailable })\`, \`ensuring(ef { ... }, sync(() => { ... }))\`, \`onInterrupt(ef { ... }, () => sync(() => { ... }))\`, \`ConfigProvider.layer(ConfigProvider.fromUnknown({ ... }))\`, \`try Config.withDefault(Config.String("K"), "d")\`.
- **IMPORTANT**: Inside multi-line JS object literals like \`{ a: 1, b: 2 }\`, use standard JS syntax. For single-line returning an object literal from an arrow function, wrap in parens: \`catch e => ({ key: e.key })\`. Never put a trailing \`:\` on lines that aren't starting an indented block!

## Worked Example
\`\`\`vtoon
err NotFound(id:string) | RateLimited(retryAfter:number)
svc Users: find(id:string): string!(NotFound|RateLimited)
enum Status: Idle | Ready(name:string)
def load(id:string)
 u = try Users
 u.find(id) catch! e:
  NotFound: "guest"
  RateLimited: fail e
pub run()
 live = Layer.succeed(Users, { find: ef (id:string) => { if (id === "1") return "Ada"; fail NotFound(id) } })
 provide live:
  [a, b] = try.all [load("1"), load("9")]
  st = Status.Ready(a)
  label = match st:
   Idle: "idle"
   Ready(name): name
  { label, b }
\`\`\`
`,

  "vibe-sexpr": `# Vibe-SExpr Skill (Typed Effect Lisp / S-Expressions)

Vibe-SExpr is a uniform typed S-expression Lisp dialect of VibeLang that compiles 1:1 to VibeLang (\`.vibe\`). Export \`(pub run () ...)\` returning the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`lisp code block with no commentary.

## Vibe-SExpr Grammar (All Effect globals: \`retry\`, \`sleep\`, \`acquireRelease\`, \`ensuring\`, \`onInterrupt\`, \`exit\`, \`sync\`, \`Layer\`, \`Config\`, \`ConfigProvider\`, \`Deferred\`, \`Exit\`, \`Effect\` are built-in — NO imports!)

- **Literals & Types**:
  - Vectors: \`[a b c]\` (space-separated, emits \`[a, b, c]\`). Concat/append: \`(cat arr x)\` -> \`[...arr, x]\`.
  - Objects: \`{:key val :k2 v2}\` (explicit keys) or \`{a b}\` (shorthand \`{ a, b }\`). Spread update: \`(spread obj :k newVal)\` -> \`{ ...obj, k: newVal }\`.
  - Strings \`"..."\`, template strings \`\\\`hi:\${x}\\\`\`, regexes \`#/^\\d+$/\`, numbers \`42\`, booleans \`true\`/\`false\`.
  - Types: atoms \`string\`, \`number\`, \`boolean\`, \`unknown\`, \`string[]\`, \`string!NotFound\`, \`string!!\`, \`FormMsg!!Api\`, or compound: \`(! A E)\`, \`(! A E R)\`, \`(| T1 T2)\`, \`(ro-arr T)\`, \`(arr T)\`, \`(ro T)\`, \`(obj (ro a string) (ro b number))\`, \`Promise<string>\`.
- **Declarations**:
  - Error: \`(err NotFound (id string))\` -> positional \`(fail NotFound id)\` (or \`(fail e)\` to re-throw var \`e\`).
  - Record (readonly schema): \`(rec Model (count number) (items (ro-arr Item)))\`.
  - Enum (tagged union): \`(enum Msg Inc (Add (title string)))\` -> positional calls \`(Msg.Inc)\`, \`(Msg.Add "x")\`.
  - Service: \`(svc Store (get ((id string)) string!Missing) (ro value string) (default (lam () {:beta false})))\`.
  - Type alias: \`(type Badge (obj (ro tag string) (ro text string)))\`.
- **Functions (implicit return of final expression!)**:
  - \`(ef name ((p1 T1) (p2 T2)) [RetType] body...)\` = effect function. (Omit \`RetType\` to infer, or write \`-> RetType\`.)
  - \`(pub run () body...)\` = exported effect function.
  - \`(gen name ((max number)) body...)\` = effect stream producer (\`(yield i)\`; cannot return value).
  - \`(fn name ((p T)) [RetType] body...)\` = pure sync function (cannot \`fail\` or call throwing JS APIs).
  - Lambdas & blocks: \`(efn ((x string)) body...)\` (effect arrow), \`(eblock body...)\` (cold \`effect { ... }\`), \`(lam (x) body)\` (plain arrow; for multi-stmt returning value use \`(ret val)\`).
- **Bindings & Control Flow**:
  - \`(let x val)\`, \`(let [a b] val)\`, \`(let (xs string[]) [])\` = \`const\`.
  - \`(var x 0)\`, \`(var (m Model) {:count 0})\` = \`let\`. Mutate with \`(set x v)\`, \`(inc x)\`, \`(dec x)\`, \`(add= x v)\`, \`(sub= x v)\`.
  - \`(if cond then)\` (statement) or \`(if cond then else)\` (expression or statement).
  - Loops: \`(for-of x xs body...)\`, \`(for-range i 1 max body...)\`, \`(for-par 2 x xs body...)\` (bounded concurrent), \`(for-try n stream body...)\` (stream consumer with \`(continue)\` / \`(break)\`).
- **Effect Operations**:
  - Run effect: \`(! expr)\` (same as \`try expr\`; e.g. \`(! Store)\`, \`(! (store.get id))\`, \`(! (sleep "5 millis"))\`).
  - Recovery (NEVER wrap \`catch\` in \`!\`):
    - Plain catch: \`(catch expr e fallbackExpr)\` or \`(catch expr _ fallbackExpr)\`.
    - Effect catch: \`(catch! expr e body...)\` or \`(catch! expr _ body...)\`.
  - Exhaustive \`match\`:
    \`\`\`lisp
    (match msg
     (Inc {:count (+ m.count 1)})
     ((Add title) (spread m :items (cat m.items {:title title :done false})))
     (_ defaultExpr))
    (match outcome
     ((Exit.Success v) {:status "ok" :value v})
     ((Exit.Failure c) {:status "failed" :empty (== c.reasons.length 0)}))
    \`\`\`
    (Error names match directly: \`(NotFound "missing")\`, \`(_ (fail e))\`.)
  - Provide: \`(provide AppLive body...)\` or \`(provide (= Tenant {:name "prod"}) body...)\`.
  - Concurrency: \`(all e1 e2)\` (\`try.all\`), \`(race e1 e2)\` (\`try.race\`), \`(settled e1 e2)\` (\`try.allSettled\`), \`(fork (eblock ...))\`, \`(join fiber)\`.
  - Resources: \`(! (scoped body...))\` (or \`(let w (scoped body...))\`), \`(unint ... (restore ...) ...)\`, \`(ensuring (eblock ...) (sync (lam () ...)))\`, \`(onInterrupt (eblock ...) (lam () (sync (lam () ...))))\`.
  - Bridges: \`(! (try-sync (lam () (as (JSON.parse raw) unknown)) (lam () (new BadJson {:raw raw}))))\`, \`(! (try-prom (lam () (fetch id)) (lam (c) (new Err {:msg (String c)}))))\`.
  - Operators & methods: \`(== a b)\`, \`(!= a b)\`, \`(< a b)\`, \`(<= a b)\`, \`(> a b)\`, \`(>= a b)\`, \`(+ a b)\`, \`(- a b)\`, \`(* a b)\`, \`(% a b)\`, \`(&& a b)\`, \`(|| a b)\`, \`(not a)\`, \`(is e Err)\`, \`(as x Type)\`, \`(new Ctor args...)\`, \`(get expr prop)\`, \`(obj.method args...)\`, \`(.method expr args...)\` (e.g. \`(.test #/^\\d+$/ raw)\`, \`(.map (xs.filter fn) fn2)\`).

## Worked Example
\`\`\`lisp
(err NotFound (id string))
(err RateLimited (retryAfter number))
(svc Users (find ((id string)) (! string (| NotFound RateLimited))))
(enum Status Idle (Ready (name string)))
(ef load ((id string))
 (let u (! Users))
 (catch! (u.find id) e
  (match e (NotFound "guest") (RateLimited (fail e)))))
(pub run ()
 (let live (Layer.succeed Users {:find (efn ((id string)) (if (== id "1") "Ada" (fail NotFound id)))}))
 (provide live
  (let [a b] (all (load "1") (load "9")))
  (let st (Status.Ready a))
  (let label (match st (Idle "idle") ((Ready name) name)))
  {label b}))
\`\`\`
`,

  "vibe-prime": `# Vibe-Prime Skill (Benchmark-Evolved Clanker VibeLang v2)

Vibe-Prime is a benchmark-evolved compact dialect of VibeLang designed for maximum Pass@1 reliability AND minimal tokens. Export \`pub ef run() { ... }\` returning the exact required JSON-serializable output value. Output ONLY a single fenced \`\`\`vprime code block with no commentary. Use 1-space indentation.

## Vibe-Prime Rules (All Effect globals: \`retry\`, \`sleep\`, \`scoped\`, \`acquireRelease\`, \`ensuring\`, \`onInterrupt\`, \`exit\`, \`sync\`, \`Layer\`, \`Config\`, \`ConfigProvider\`, \`Deferred\`, \`Exit\`, \`Effect\` are built-in — NO imports!)

- **Functions & Return Types (ZERO \`!!\` or union-paren traps!)**:
  - \`ef name(p: T): Ret { ... }\` = effect function. Return type \`Ret\` can be plain \`string\` (infallible!), \`string!NotFound\`, \`string!A | B\` (no parens needed!), or \`FormMsg!!Api\` — or omit return type to infer!
  - \`pub ef run() { ... }\` = exported effect function.
  - \`ef* name(p: T) { yield x }\` = effect stream producer (cannot return a value).
  - \`fn name(p: T): Ret { ... }\` = pure sync function (cannot fail or call throwing JS APIs).
  - \`ef (x: T) => ...\` / \`ef { ... }\` = effect arrow / cold effect block.
  - Run effects with \`try e\`.
- **Grouped Positional Errors, Records, Enums & Services**:
  - Grouped errors: \`err NotFound(id: string) | RateLimited(retryAfter: number) | Empty\`
  - Fail positionally: \`fail NotFound(id)\`, \`fail RateLimited(5)\`, or \`fail e\` to re-throw var \`e\`.
  - Records (readonly by default): \`rec Model { count: number; name: string }\`
  - Enums (positional constructors \`Msg.Inc()\`, \`Msg.Add("x")\`): \`enum Msg { Inc; Add(title: string); Loaded(items: readonly string[]) }\`
  - Services: \`svc Store { get(id: string): string!Missing }\`, \`svc Fmt { format(msg: string): string }\` (supports \`static readonly defaultValue = () => ({ ... })\`). Lookup: \`const s = try Store\`. Layers: \`Layer.succeed\`, \`Layer.effect\`, \`Layer.provideMerge\`, \`Layer.merge\`. Provide: \`provide LayerExpr { ... }\` or \`provide Tenant = { name: "prod" } { ... }\`.
- **Compact Exhaustive \`match\`**:
  - \`match msg { Inc => { count: m.count + 1 }; Add(title) => ... }\`
  - \`match outcome { Exit.Success(v) => { status: "ok", value: v }; Exit.Failure(c) => { status: "failed", empty: c.reasons.length === 0 } }\` (or \`Exit.Failure => failures++\`)
  - Error match: \`match e { NotFound => "missing"; RateLimited => \`retry:\${e.retryAfter}\`; _ => fail e }\`
- **Recovery & Bridges**:
  - Plain catch (cannot fail): \`expr catch e => val\` or \`expr catch _ => val\`. Parenthesize inline blocks: \`(ef { ... }) catch e => ...\`.
  - Effect catch (can \`try\`/\`fail\`): \`expr catch! e => { ... }\` or \`expr catch! e => match e { ... }\`.
  - Sync throwing JS: \`try try!(() => JSON.parse(raw) as unknown, () => new InvalidJson({ raw }))\`
  - Promise bridge: \`try tryP(() => fetchToken(id), c => new UpstreamError({ id, message: String(c) }))\`
- **Concurrency, Resources & Streams**:
  - \`try.all [a(), b()]\`, \`try.race [fast, slow]\`, \`try.allSettled [a(), b()]\`
  - \`for par(2) (const x of xs) { ... }\` (bounded parallel loop)
  - \`for try (const n of gen(20)) { if (...) continue; if (...) break; }\`
  - \`const f = fork ef { ... }\`; \`const r = join f\`
  - \`try scoped(ef { const h = try acquireRelease(acq, h => rel); ... })\`
  - \`unint { ...; restore { ... }; ... }\`
  - \`ensuring(ef { ... }, sync(() => { ... }))\`; \`onInterrupt(ef { ... }, () => sync(() => { ... }))\`
  - \`try retry(flaky, { times: 3, while: e => e instanceof Unavailable })\`
  - \`ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))\` + \`try Config.withDefault(Config.String("APP_ENV"), "dev")\`

## Worked Example
\`\`\`vprime
err NotFound(id: string) | RateLimited(retryAfter: number)
svc Users { find(id: string): string!NotFound | RateLimited }
enum Status { Idle; Ready(name: string) }
ef load(id: string): string!RateLimited!Users {
 const u = try Users
 return u.find(id) catch! e => match e {
  NotFound => "guest"
  RateLimited => fail e
 }
}
pub ef run() {
 const live = Layer.succeed(Users, { find: ef (id: string) => { if (id === "1") return "Ada"; fail NotFound(id) } })
 provide live {
  const [a, b] = try.all [load("1"), load("9")]
  const st = Status.Ready(a)
  const label = match st { Idle => "idle"; Ready(name) => name }
  return { label, b }
 }
}
\`\`\`
`,
}
