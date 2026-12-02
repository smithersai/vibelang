# `fork` and `join`

- **Plugin:** `effect`
- **Feature:** `fork` and `join`
- **Lowered via:** contentMapper (`Effect.forkChild` / `Effect.forkScoped` / `Fiber.join`)
- **Status:** Active
- **Origin:** migrated from VIP-17

## Specification

```ts
const f = fork worker()               // yield* Effect.forkChild(worker())       owned by the current fiber
const f = fork.in(scope) worker()     // yield* Effect.forkIn(worker(), scope)   owned by the given scope
const f = fork.scoped worker()        // yield* Effect.forkScoped(worker())      owned by the current Scope (adds Scope to R)
const f = fork.detached worker()      // yield* Effect.forkDetach(worker())      no owner
const r = join f                      // yield* Fiber.join(f)
```

- `fork` starts a fiber and yields its `Fiber`. The form names the owner, which is what interrupts the fiber. Each form is exact sugar for Effect's corresponding function, lowered through the `effect` plugin's `tsgo` `contentMapper` inside an `effect` function or block.
- `fork` keeps Effect's ownership semantics: a child fiber is interrupted when its parent ends. It is not implicitly awaited at the end of a scope (unlike Swift's or Kotlin's structured children).
- The owner forms use JavaScript's `keyword.name` shape, like `new.target` and `import.meta`. Bare modifier words are not used because forms such as `fork scoped(x)` would be syntactically ambiguous.

### Operands, evaluation order, and static checks

- `ForkOperand` is a `UnaryExpression`, matching `await`'s operand.
- `fork.in` evaluates `scope` first in source order: `fork.in(scope) e` lowers to `const $s = scope; yield* Effect.forkIn(e, $s)`.
- Static type checks (enforced via `checkFile` + `queryType`):
  - A `fork`, `fork.in(s)`, `fork.scoped`, or `fork.detached` operand must pass the operand test of `try` (assignable to `Effect.Effect<any, any, any>`); otherwise `EK1703`.
  - A `join` operand must be assignable to `Fiber.Fiber<any, any>`; otherwise `EK1704`.

### Interaction with `catch`

- `join f catch h` and `fork e catch h` report `EK0505`, just as `try x catch h` does (see [`try` runs Effects and `catch` handles typed errors](try-runs-effects.md)).
- The explicit forms are `Fiber.join(f) catch h` and `fork Effect.catch(e, ($e) => Effect.succeed(h($e)))`, or `fork Effect.catch(e, h)` for an `effect` handler, so `e` stays on the caller and the handler runs on the forked fiber.
- `fork (e catch h)` runs `e` on the caller and forks its result, reporting `EK1703` unless that result is an `Effect`.
- Parenthesized forms do not report `EK0505`; `(fork e) catch h` still reports `EK0506`, because a `Fiber` is not an `Effect` in Effect 4.

### Reservation and lexical boundaries

- **Reserved in effect code:** `fork` and `join` are reserved words inside effect code exactly as `await` is inside an `async` function body. They cannot name a variable, parameter, or label there (`EK1702`), and where an expression can start they begin a `fork` or `join` expression (so `join(parts)` joins).
- **Ordinary names elsewhere:** In `IdentifierName` positions (`parts.join(",")`, `{ join: 1 }`) they remain ordinary names, as `await` does. Outside effect code they are ordinary identifiers, and bindings named `fork` or `join` outside effect code produce no extra warning.
- **`effect` function expression names:** An `effect` function or producer expression's own name is reserved as its body is, matching how ECMAScript parses an `async` function expression's name with `+Await`: `(effect function join() { })` is `EK1702` (as `(async function await() { })` is a `SyntaxError`). A declaration's name takes the enclosing context, so `export effect function fork() { }` declares `fork` in plain code, and a method name is never reserved (`{ effect join() { } }` is valid).
- **Ordinary arrow heads:** A plain or `async` arrow head inherits the enclosing `fork`/`join` reservation through bindings, defaults, and destructuring, including in an `effect` callable's parameters. Its body has its own callable context; an ordinary `async` body uses native `await` and does not reserve `fork`/`join`. A nested ordinary function resets its head as well. Outside an enclosing Effect reservation these names remain ordinary identifiers, including in ordinary `async` parameters (native `async`'s `await` reservation adds no global ban on them). See [the source grammar](../../design/src/900-appendices.md#the-effect-parameter).
- **Class field, enum member, and service default initializers:** Class field and enum member initializers reset the enclosing Effect context, so `fork(...)` or `join(...)` there can call an ordinary identifier. A recognized execution operator (such as `try e` or an unambiguous fiber-operation form) still receives its outside-effect diagnostic (`EK0501`/`EK1701`); initialization is ordinary code. Heritage clauses and computed class element names retain the enclosing context, while a nested explicit `effect` callable or block creates its own normal Effect context. These boundaries follow TypeScript's field/enum parsing and native `async` boundaries. The service `static readonly defaultValue` initializer (see [`service` declarations](../service/service-declarations.md)) has the same class-field reset: it inherits neither enclosing Effect execution nor `fork`/`join` reservation, so `join(...)` can call an ordinary user helper there while explicit fiber execution retains `EK1701`; nested explicit `effect` callables keep their own context, and initializer timing, throw checks, and the service factory type remain unchanged.
- **Static blocks:** Static blocks cannot execute Effects. They inherit the enclosing Effect reservation: inside that reserved context, bare `fork`/`join` are recognized operations and receive `EK1701`. A plain class's static block keeps ordinary identifier calls under the outside-code identifier rule. This is deliberately contextual (unlike ECMAScript's unconditional `[+Await]` static-block grammar); module status does not globally reserve `fork` or `join`. Appendix A specifies reservation and execution permission separately.

## Prior art

| Language | Child of current | Given scope | Detached |
| --- | --- | --- | --- |
| Swift | `async let` | `group.addTask` | `Task.detached` |
| Kotlin | `launch` | `scope.launch` | `GlobalScope.launch` |
| Trio / Eio | — | `nursery.start_soon` / `Fiber.fork ~sw` | `Fiber.fork_daemon` |
| ZIO / Effect | `fork` / `forkChild` | `forkIn` | `forkDaemon` / `forkDetach` |
| Go | — | — | `go` |
