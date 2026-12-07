---
name: vibelang
description: Write, edit or review Vibe / VibeLang (.vibe files) to build domain languages on TypeScript and Effect. Use for any .vibe file or Vibe question.
---

# Vibe (VibeLang)

Vibe (`vibelang` on npm) is TypeScript with exact sugar for Effect 4: `effect` functions return Effects and `try` runs them; plain/`async` functions keep TS semantics. `vibe` (alias `vibelang`, TS 7 compiler) checks `.vibe`/`.ts` together and emits JS + `.d.ts`; `vibe run <file.vibe>` runs it in Node with source maps. No custom quick fixes/codemods before 1.0 (TS's own remain).

## The model

- `effect` goes wherever `async` goes: `effect function load(id: string) { … }`, `effect function (id) { … }`, `effect (id) => …`, method `effect find(id) { … }`. Plain functions use JS's stack; write deep recursion as `effect` with `try`. Outside a class/object literal, `effect f() { … }` is an error (write `effect function f() { … }`). Calling one returns an unrun Effect.
- In `effect` functions/blocks, `try e` yields `e`'s success (`yield*`) and propagates failures (even when `e` cannot fail).
- `e catch h` runs `e` and on failure calls literal handler `h(err)`:
  - Plain handler returns a success (`fetchUser(id) catch () => guest`, `fetchUser(id) catch (e) => e._tag`); `throw` inside it is an error (use `catch effect`).
  - Effect handler runs Effects and re-fails typed with `throw`: `fetchUser(id) catch effect (e) => match (e) { when NotFound: guest; default: throw e; }`.
  - Values/identifiers/`effect { }` after `catch` are syntax errors; write `try x` or `x catch h`, never both. No `try` statements in Effect code (use `ensuring`/`onExit`). `catch` binds like `??` (left-to-right); parenthesize with `??`/`||`/`&&`.
- Pass unrun Effects to combinators: `try timeout(retry(load(), policy), "1 second")`, or Hack pipe `try (load() |> retry(%, policy) |> timeout(%, "1 second"))`.
- `effect { … }` builds a cold Effect (`Effect.gen`). `do { … }` is a TC39 do-expression evaluating immediately to its completion value (`do { 7; {} }` is `7`).
- `async`/`await` are Promises only (`await` in `effect` or on Effects is an error); bridge via `try tryPromise(() => load())` and `await runPromise(program)`.
- `throw new NotFound({ id })` in `effect` fails typed (`Effect.fail`). Sync code outside `effect` never throws: `throw` in plain functions/methods/constructors/accessors/generators/initializers/handlers/top-level and throwing calls like `JSON.parse(s)` outside plain `try`/`catch` are errors; make the function `effect`, or isolate throws in a `module` block (VIP-40) with `/** @throws {T} */` and import it (`.ts` only when a tool needs a path). In `async`, `throw` rejects. Foreign JS/`.ts` throws are tracked (`@throws`, shipped annotations, else `unknown`): bridge in Effect code via `try Effect.try(() => parse(s))`. Plain `try`/`catch` catches all JS exceptions.

  ```vibe
  module check {
    /** @throws {RangeError} */
    export function port(raw: string): number { if (!/^\d+$/.test(raw)) throw new RangeError(raw); return Number(raw) }
  }
  import { port } from check
  export effect function loadPort(raw: string) { return try Effect.try(() => port(raw)) }
  ```

- `A!E!R` = `Effect.Effect<A, E, R>`. Omitted slots are `never`, not inferred (`User!!` = no error/services). Omit the annotation to infer.
- `Effect` exports (`retry`, `timeout`, `sleep`, `all`, `sync`, `tryPromise`, `scoped`, `acquireRelease`, `ensuring`, `runPromise`, …) and root `effect` modules (`Schema`, `Layer`, `Stream`, `Option`, `Console`, `Config`, `Brand`, …) are globals. Clashing names stay qualified: `Effect.{try, catch, match, provide, uninterruptible, interruptible}` and `Effect.Array`/`Effect.String` (need unshadowed implicit `Effect`; with explicit `Effect` import or `vibe.effectModules: false`, import e.g. `import { Array as Arr } from "effect"`).

## Forms

| Effect TypeScript | VibeLang |
| --- | --- |
| `Effect.gen` / `Effect.fn` | `effect function load(id) { … }` |
| `Effect.gen(function* () { … })` | `effect { … }` |
| `yield* e` | `try e` |
| `Effect.fail(err)` | `throw err` |
| `Effect.catch` / `orElseSucceed` | `e catch (err) => …`, `e catch () => v` |
| `Effect.catch(e, (err) => Effect.gen(…))` | `e catch effect (err) => { … }` |
| `Effect.catchTag(e, "NotFound", …)` / `catchTags` | `e catch { when NotFound: guest; when Slow(let s): try wait(s), "late" }`: effect arms, unmatched rethrow, `default:` takes rest |
| `Data.TaggedError("E")<{ readonly id: string }>` | `error E { id: string }`, `error Timeout` |
| `Schema.TaggedError<E>()("E", { id: Schema.String })` | `schema error E { id: string }` |
| `Context.Service<Users, {...}>()("app/Users")` | `service Users { find(id: string): User!NotFound }` (opt `static readonly key = "app/Users"`; `static readonly defaultValue = () => ({ … })` -> `Context.Reference`) |
| `yield* Users`, then member | `const users = try Users; try users.find(id)` or `try (try Users).find(id)` |
| `Layer.effect` / `Layer.succeed` | `Layer.effect(Users, effect { …; return { … } })`, `Layer.succeed(Users, impl)` |
| `Effect.provide(e, [AppLive, Layer.succeed(Users, u)])` | `provide AppLive, Users = u { try a(); try b() }` (effect stmt) |
| `Schema.Struct({ … })` + type | `schema User { id: string; nick?: string; role: "admin" \| "member"; home: Address }` |
| `Schema.Literals([...])` + type | `schema Code = "a" \| "b"` |
| `Schema.brand`, `Schema.check` | `schema Id = brand string`, `schema Port = int where 1..65535` (`0..<1`, `/re/`, `(s) => …`, `&&`; also fields; `Port.make(0)` -> `EK7704`) |
| `Brand.nominal`, `Brand.make`, `Brand.all` | `brand UserId = string` (nominal, pure), `brand Pos = number where (n) => n > 0` (`try Pos(n)`, `x is Pos`, `Pos.option(n)`, `Pos.result(n)`), `brand PosInt = Pos & Int`, `export global brand Hash = Uint8Array where (b) => b.length === 32` (`EK8301` to `EK8306`; VIP-83) |
| `Schema.TaggedUnion({ … })` + type | `schema data Shape { Empty; Circle { radius: number } }` |
| `HttpApi` + groups + endpoints | `api NotesApi { base "/api"; PUT "/notes/:id" as save (path: { id: Id }, body: Note) -> Note ! NotFound @ 404; group admin { … } }` (`path`/`query`/`headers`/`body`) |
| `Data.TaggedEnum` + `Data.taggedEnum` | `data Delivery { Waiting; Sent { tracking: string } }`; `Delivery.Waiting()`, `Delivery.Sent({ tracking })`; <=4 type params (`data Outcome<A, E> { … }`) |
| `Match.value(x)…Match.exhaustive` | `match (x) { when "a": 1; when { _tag: "Sent", let tracking }: tracking; default: 0; }` |
| `Effect.forkChild(w)`, `forkIn`, `forkScoped`, `forkDetach` | `fork w()`, `fork.in(scope) w()`, `fork.scoped w()` (+`Scope`), `fork.detached w()` |
| `Fiber.join(f)` | `join f` |
| `Effect.all([a, b], { concurrency: "unbounded" })` | `try.all [a(), b()]` (`try all([a(), b()])` sequential) |
| `Effect.raceAllFirst`, `Effect.raceAll` | `try.race [a(), b()]` (first finish), `try.any [a(), b()]` (first success) |
| `Effect.all([Effect.exit(a()), …], { concurrency: "unbounded" })` | `try.allSettled [a(), b()]`: `Exit` per item (defects, interruption too); infallible |
| `Effect.forEach(xs, f, { concurrency: 4, discard: true })` | `for concurrent(4) (const x of xs) { try f(x) }` (`for concurrent (…)` unbounded) |
| `Stream.runForEachWhile(s, …)` | `for try (const x of s) { … }` |
| `Stream.callback` producer | `effect function* ticks() { yield 1; try sleep("1 second"); yield 2 }` |
| `Effect.uninterruptibleMask` / `Effect.interruptible` | `uninterruptible { try a(); restore { try b() } }`, `interruptible { try poll() }` |
| `Effect.scoped` + `acquireRelease` | `try scoped(effect { const r = try acquireRelease(open(), (r) => close(r)); … })` |
| `Effect.addFinalizer` | `defer try orDie(close())`, `defer { … }`, `defer (exit) { … }`: effect only, LIFO, +`Scope`, infallible (`EK7903`) |
| `Effect.ensuring`, `Effect.onExit` | `try ensuring(effect { … }, cleanup)`, `try onExit(effect { … }, (exit) => …)` |
| `Effect.exit(e)` | `match (try exit(load())) { when Exit.Success(let v): v; when Exit.Failure(let cause): …; }` |
| `Effect.sync`, `Effect.promise` | `try sync(() => count * 2)`, `try promise(() => load())` |
| `Effect.try`, `Effect.tryPromise` | `try Effect.try({ try: () => JSON.parse(s), catch: (e) => new Bad({ e }) })`, `try tryPromise({ try: (signal) => sdk.get(id, { signal }), catch: (e) => new Bad({ e }) })` |
| `Effect.withSpan(e, "load")` | `try withSpan(effect { … }, "load")` |
| `@effect/sql` `sql<Row>` + row type | `schema database Db (dialect: "sqlite") { table notes: Note { primary key (id) } }`, then `` try Db.sql`SELECT id FROM notes WHERE id = ${id}` `` infers rows (`.one`: `Option`, `.oneOrFail`: row; exprs need `AS`); `${…}` binds values, `Db.sql.in(xs)` lists (`EK8001` to `EK8008`; VIP-80) |
| N-API, `bun:ffi` | `@repr("C") schema Hdr { readonly w: u32 }` (`Hdr.alloc()`, `Hdr.read(buf)`); `foreign "c" from "libimg" { pure fn area(h: ptr<Hdr>): u64; effect fn decode(src: slice<u8>, out: mut slice<u8>): void ! DecodeError }` (`slice<u32>`: `Uint32Array`); `import { add } from "./math.c" with { type: "ffi" }` (named) builds C/Zig/Rust/Go; `provide Capability.allowAll { … }` from `vibelang-runtime/ffi`; Bun/Node --experimental-ffi (`EK8101` to `EK8105`; VIP-81) |
| `NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)))` | `export effect function main() { … }` + top-level `NodeRuntime.runMain(Effect.provide(main(), NodeServices.layer))` or `await runPromise(main())` |

## Member readonlyness

- `schema` fields and `service` shape properties are writable unless `readonly` (mutable `schema` fields use `Schema.mutableKey`).
- `error`, `schema error`, `data` payloads are shallowly `readonly`.

## Rules

1. `try` runs Effects only inside `effect` functions/blocks; module top level is ordinary JS (top-level `await` works, `try` does not).
2. Platform access uses Effect services (`FileSystem`, `Path`, `HttpClient`, `ChildProcess`) from a platform layer; `.vibe` forbids `node:*` value imports and Node globals (`process`, `Buffer`), even in `Effect.try`/`tryPromise` arrows (use `.ts`). `Experimental` holds VIP-33 platform additions (no opt-in) and open builtins (`Durable`, `Human`, `Eval`, `Scorer`, `Memory`, `Fuzz`, `FuzzSimulation`, `Test`; need `"vibe": { "experimental": ["builtins"] }`, else `EK3013`). Platform additions: pure `Experimental.{Encoding, NetAddress}` (`decodeBase64Lenient`, no layer); `Experimental.Dns` (`ExperimentalNodeDns.layer`/`ExperimentalWorkerDns.layer`, else fails `Unsupported`); `Experimental{Node,Bun,Browser}Services.layer` (`vibelang-runtime/experimental/platform-{node,bun,browser}`) provide `Experimental.{Crypto, Request, Response, Headers}`, plus `{Process, FileSystem, Stdio, ChildProcess, NodeStream}` (Node/Bun) or `{Animations, AudioContext, BrowserInfo, Document, FileReader, IntersectionObserver, Locks, MediaQuery, MutationObserver, ResizeObserver, Window}` (browser; test `Window` via injected page `new page.KeyboardEvent(…)`, bare DOM globals -> `EK4402`).
3. `service` is a Context key, not a class: `class X extends Users` (`EK3002`), `new Users()` (`EK3003`), `x instanceof Users` (`EK3004`), `service Repo<T>` (`EK3005`) error; keys are unique (`EK3001`). `Users` is the R type, `Users.Shape` its shape.
4. `error` is a `Data.TaggedError` class (tag = name, readonly fields; body allows methods/getters, no constructor/`extends`/`_tag` override). Union errors; `when NotFound:` matches `_tag` across copies.
5. `match` is TC39 pattern matching; non-exhaustive finite unions without `default` error.
6. `using` keeps TS semantics; Effect resources use `scoped` + `acquireRelease`.
7. `for concurrent`: `continue` ends one item (`break`/`return` error); `for try`: `continue` skips, `break` stops (`return` errors). Producers (`effect function*`) may bare `return`, buffer <=2 items (unbounded in `for concurrent`), and supply their own `Scope`.
8. `restore { }` is valid only inside `uninterruptible { }`. `return`/`break`/`continue` in `provide`/`uninterruptible`/`restore`/`interruptible` target the enclosing function/loop.
9. Contextual keywords (`effect`, `error`, `schema`, `data`, `brand`, `service`, `provide`, `uninterruptible`, `interruptible`) need their name/block on the same line (and no line break before `is`); in effect code/params `fork`/`join` are reserved. `error`/`schema`/`service`/`data`/`brand` forbid Unicode escapes (`TS1260`). Export normally (`export effect function`, `export error`, `export schema`, `export [global] brand`). Use `provide` (not retired `with Provider { … }`). No trailing blocks: `f(x) { … }` is `EK1101` (pass `effect { … }`). Experimental `task`/`workflow` (VIP-55) need rule 2's `builtins` opt-in.
10. Compiler writes `x.d.vibe.ts` beside `x.vibe` (`vibe.sidecarDir` relocates; add to TS `rootDirs`). Sidecars emit `@throws {never}` on non-effectful VibeLang signatures (`.vibe` forbids `@throws`/`@rethrows`); unannotated foreign calls default to `unknown`. A callable returning an `Effect`, `Stream` or `Layer` is effectful: call it directly, regardless of `@throws`. (`Effect.try` around it returns the cold program.)
11. Configure in `vibe.config.json` or `"vibe"` in `tsconfig.json`/`jsconfig.json` (incl. `vibe.globalBrands`). `vibe.severities` sets warning/`EK38xx` codes to `"error" | "warning" | "suggestion" | "off"` (`EK3006` invalid, `EK3007` unknown key, `EK3009` legacy `vibelang.diagnostics`). VibeLang warnings exit 0 (set `"error"` for CI); imported Effect warnings affect exit status/`noEmitOnError` unless `@effect/language-service` sets `ignoreEffectWarningsInTscExitCode`.
12. Tests use `@effect/vitest`: `it.effect("loads", () => effect { const u = try load("1"); try Effect.try(() => expect(u.name).toBe("Ada")) })`. `it.effect` uses test clock (`try TestClock.adjust("1 second")`), `it.live` real time.

## Linting

`vibelang lint` adds Effect rules when `compilerOptions.plugins` has `@effect/language-service`. Oxlint uses ESLint for JS plugins + `node .vibelang/oxlint.mjs --vibe-native` on projected TS (drops generated reports; no native fixes). Inspect via `vibelang --ts-projection src/app.vibe < src/app.vibe`; `--fix` applies ESLint fixes.

## Idioms

Paths under `https://vibelang.sh/`:

- Errors: `error`, `throw`, `x catch () => v`, `match` (`error-management/014-expected-errors`, `error-management/016-fallback`, `error-management/017-matching`).
- Services: `service Name: Type { … }` uses the written shape (body allows only `static readonly key` / `defaultValue`); `service class` is `EK0909`, retired `layer` decl is `EK2121` (use `Layer.effect`/`Layer.succeed`); `provide` once in `main` (`requirements-management/025-services`, `requirements-management/027-layers`).
- Retries, timeouts, resources: pass/pipe Effects to `retry`/`timeout`; `scoped` + `acquireRelease` (`error-management/018-retrying`, `error-management/019-timing-out`, `resource-management/029-introduction`).
- Concurrency: `try.all`/`try.race`/`try.any`/`try.allSettled` take arrays; objects use `try all({ user: load() }, { concurrency: "unbounded" })`; `fork`/`join`, `for concurrent` (`concurrency/007-basic-concurrency`, `concurrency/047-fibers`).
- Data: mapped generic collections need unshadowed TS lib bindings (`EK2109`). `schema` declarations, fields of any schema (`Schema.NumberFromString`); `Schema.Struct` for struct checks and `optionalKey` (`schema/087-basic-usage`); standalone nominal/refined/global brands: `brand` (`code-style/066-branded-types`); tagged unions: `data` (`data-types/073-data`).
- Matching `vibelang-features/116-match-and-is`, producers `vibelang-features/112-producers`, handlers (open proposal) `vibelang-features/111-control-operations-and-handlers`.
- JSX: `.vibex` enables `.tsx` JSX, winning `<` conflicts in expressions (VIP-39).
- TSRX (VIP-76, `.vibex`): `@{ stmts; <jsx/> }` returns its last template; `@if`/`@else`, `@for (const x of xs; index i; key x.id)`/`@empty`, `@switch`/`@case`, `@try`/`@pending`/`@catch` are template flow. With `@effect/ui` + first param `h`, or `@(expr){}`, tags lower to typed builder calls; `s` binds only in direct `keepAlive((s) => …)`.
- Machine form (VIP-82): `ef f(){}` = `effect function f(){}`, `ef*` = `effect function*`, `ef m(){}` = effect method, `unint{}`/`intr{}` = `uninterruptible{}`/`interruptible{}` (same AST/emit/lines). Keep a file's form; `vibe convert --to=machine|human [--write|--check]` converts losslessly; `vibe.syntax: "human"|"machine"` rejects the other (`EK3014`) (`vibelang-features/machine-mode`).
- Platform, TS: `platform/105-introduction`, `platform/platform-globals`, `vibelang-features/114-vibelang-for-effect-users`, `vibelang-features/115-cheat-sheet`, `vips`.

```vibe
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"

export effect function main() {
  const name = try Config.withDefault(Config.String("NAME"), "stranger")
  const fs = try FileSystem.FileSystem
  const path = try Path.Path
  try scoped(effect {
    const directory = try fs.makeTempDirectoryScoped()
    const file = path.join(directory, "hello.txt")
    try fs.writeFileString(file, `Hello, ${name}!`)
    try Console.log(try fs.readFileString(file))
  })
}

NodeRuntime.runMain(Effect.provide(main(), NodeServices.layer))
```
