# `A!E!R` Effect type shorthand

- **Plugin:** `effect`
- **Feature:** `A!E!R` Effect type shorthand
- **Lowered via:** contentMapper (`A!E!R` -> `Effect.Effect<A, E, R>`)
- **Status:** Active
- **Origin:** migrated from VIP-3

## Specification

| Written | Means exactly |
| --- | --- |
| `User!NotFound!Users` | `Effect.Effect<User, NotFound, Users>` |
| `User!NotFound` | `Effect.Effect<User, NotFound>`, that is `Effect.Effect<User, NotFound, never>` |
| `User!!Users` | `Effect.Effect<User, never, Users>` |
| `User!!` | `Effect.Effect<User>`, that is `Effect.Effect<User, never, never>` |

```ts
effect function load(id): User!NotFound!Users { … }
interface Users { find(id: string): User!NotFound }
```

### Semantics

- `A!E!R` is pure type shorthand for `Effect.Effect<A, E, R>`, lowered via `contentMapper`. It behaves identically wherever a type can be written.
- An omitted slot is always `never`, matching Effect's default type parameters. Its meaning never depends on where the type is written: in particular, an omitted slot is never inferred, so `User!NotFound` means `Effect.Effect<User, NotFound, never>` even on a function with a body.
- To infer an Effect function's type, omit the return annotation entirely (see [`effect` and `async` functions](effect-and-async-functions.md)).
- **Durable `task` and `workflow` boundary:** In [tasks and workflows](../durable/tasks-and-workflows.md), a `task`'s `effect call(…): A!E` uses the written `A` and `E` as the step's caller-visible success and error types, while services needed by the body become requirements of `T.layer` instead of being checked against the omitted `R` (which `call` never writes; see [Durable static rules](../../design/src/005-services.md#durable-static-rules)). A `workflow`'s written `A!E` similarly leaves `R` unchecked because its body is a plan. Everywhere else, including plain `effect function` declarations, `A!E` means `Effect.Effect<A, E, never>`, and requiring a service in the body is a compile error.
- Before its first release, VibeLang ships no custom quick fixes or codemods; TypeScript's built-in code fixes remain available.

### Grammar, precedence, and operand boundaries

- **Mixing with other type operators:** `!` does not mix with `|`, `&`, or conditional types without parentheses: `type T = A | B!E` is a syntax error; group explicitly as `(A | B)!E` (`Effect.Effect<A | B, E>`) or `A | (B!E)` (`A | Effect.Effect<B, E>`).
- **Function and constructor return types:** `(id: string) => User!NotFound` parses as `(id: string) => (User!NotFound)`, just as `() => A | B` parses as `() => (A | B)`; likewise for constructor types. `!` still does not mix with `|` or `&`, and a conditional type's parts still require parentheses.
- **Line breaks terminate Effect types:** Each `!` and the slot after it must start on the same line where the previous slot ends; a slot in parentheses may span lines. Because TypeScript stops postfix type operators at a preceding line break and a slot has no closing token, `now(): number!!` followed by `later(): number!!` remain two members, and a `!` with no slot on its line reports `TS17019`.
- **Ordinary source operand boundaries:**
  - An Effect slot accepts ordinary TypeScript source types at the type-operator level.
  - At the optional `R` slot after `!!`, prefer present `R` when same-line tokens start such an operand, excluding an unparenthesized `{` (required slots admit an unparenthesized object type).
  - Negative literal types are admitted: `number!!-1` means `Effect.Effect<number, never, -1>`, and `x as number!! - 1` consumes `-1` as the requirement. Parenthesize the assertion—`(x as number!!) - 1`—to select subtraction; its operands receive ordinary TypeScript checking. This rule is purely syntactic, independent of symbol lookup and spacing.
  - Parser-only JSDoc forms (`?T`, `T?`, `!T`, `*`) are not source type operands, even inside parentheses: `?` and `*` at an optional-slot boundary remain expression operators where admitted, while an additional `!` follows the bang/non-null rules.
- **Surrounding type and expression punctuation:**
  - An optional tuple element marks the completed Effect type, keeping omission and indexed `undefined`.
  - At the optional-`R` boundary, `<` continues a comparison and `[` starts a tuple requirement; a generic function requirement requires parentheses.
  - Existing `as`/`satisfies` expression continuations and contextual type aliases keep their ordinary roles.
  - Prefer present `R` between complete source parses, with no symbol lookup; a recovery tree that strands the rest of the expression does not compete. A complete parse includes TypeScript's automatic semicolon insertion: `x as A!!as` at the end of a line followed by `B` on the next line is two statements with `R = as`, whereas `x as A!! as B` on one line is one chained assertion. See [Appendix A](../../design/src/900-appendices.md#effectoperand).

### Migration diagnostics

- **Omitted-slot requirement migration (`EK4853`):** Reported as a transitional warning when a repair can preserve requirements that a retired omitted-slot rule previously inferred by writing them explicitly. An omitted slot still means `never`; omitting the entire return annotation infers the complete contract.
- **Retired bare global `Effect<A, E, R>` alias (`EK4856`):** The shorthand `A!E!R` expands to `Effect.Effect<A, E, R>`; no normative global `Effect<A, E, R>` type alias exists. While the legacy prelude alias remains temporarily accepted, uses resolving to it report migration warning `EK4856`. Write `A!E!R` where it means the same type (`Effect<number>` becomes `number!!`), or `Effect.Effect<A, E, R>` through the `Effect` namespace binding where grouping, postfix array syntax, or `extends`/`implements` heritage clauses require the qualified form (`Effect<A | B, E>`, `Effect<A, E>[]`, etc.). Emitted declarations always print `Effect.Effect<…>`. Imported or local types named `Effect` retain their ordinary meanings. Once removed, a namespace-as-type use is TypeScript's `TS2709`, and an absent binding follows native name resolution.
- **Retired written `infer` slots (`EK4857`):** There is no one-slot inference form inside `A!E!R` or `Effect.Effect<A, E, R>` return annotations; ordinary conditional-type `infer` remains as in TypeScript. For an immediate written `infer` channel in the [legacy return-slot set](../../design/src/001-functions.md#legacy-written-infer-return-slots) (including an unmarked body-bearing callable using the legacy form), `EK4857` replaces `TS1338` while migration is active (under the [specific-diagnostic rule](../tooling/compiler-and-tooling.md)), while independent native errors remain. Replace with the checker's inferred channel types, or omit the entire annotation on an explicitly `effect`-marked callable if the declaration type stays the same. After retirement, `TS1338` applies wherever TypeScript rejects that occurrence.

## Prior art

Zig's error unions write `NotFound!User`, error first. VibeLang writes the success type first because `Effect.Effect<A, E, R>` lists it first.
