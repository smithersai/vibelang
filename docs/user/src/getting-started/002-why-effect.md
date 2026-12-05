# Why VibeLang?

Vibe lets you **vibe your own language on TypeScript**, so domain code reads like a concise spec, runs on [Effect](https://effect.website), and keeps the TypeScript ecosystem intact. Its built-in `.vibe` language is the first DSL in that stack: typed errors, services, `brand` types, structured concurrency, and experimental durable workflows in TypeScript syntax. The compiler turns each form into ordinary Effect code that your team can read and ship, and `.ts` files, npm packages, and the rest of the TypeScript ecosystem stay one import away.

This page makes the case in five steps: why Vibe sits between Effect and your own domain languages, what Effect adds to TypeScript, what writing Effect as a library costs, what Effect's own docs say against a language, and what VibeLang costs you. Before the costs, [one use case](#use-case-a-domain-model-that-typescript-imports) shows a business domain model that TypeScript imports.

## Why Vibe builds on Effect as its first language

Every team invents vocabulary for its domain, and coding agents make maintaining a tailored domain language cheap while raising the value of ~120 ms compile-time feedback over prose conventions. Rather than asking every domain language to reinvent typed errors, dependency injection, structured concurrency, resource cleanup, and TypeScript interop from scratch, Vibe solves those universal engineering invariants once in `.vibe` on top of Effect — so your own domain language (`TypeScript -> Effect -> Vibe -> Your Lang`) can spend its syntax purely on your domain ([Vibe a Lang](../vibelang-features/vibe-a-lang.md)).

## What Effect adds to TypeScript

A TypeScript function signature tells you what comes back when things go right. It is silent about what can fail and what dependencies the function secretly reads.

Effect puts all three into one compiler-checked type — `Effect<Success, Error, Requirements>` — and ships one integrated library around it: typed errors, dependency injection, retries, timeouts, structured concurrency, resource cleanup, schemas, and tracing. Effect makes that full case in [Why Effect?](https://effect.website/docs/getting-started/why-effect/).

## What writing it as a library costs

Because Effect is a library, it builds every construct out of existing TypeScript syntax: generators and `yield*` to sequence work, `pipe` to wire combinators, and boilerplate class declarations for errors and services.

Here is a function that looks up a user's name, falls back to `"guest"`, and depends on a `Users` service — first in Effect TypeScript, then in VibeLang:

```ts effect
import { Context, Data, Effect } from "effect"

class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}

class Users extends Context.Service<Users, {
  name(id: string): Effect.Effect<string, NotFound>
}>()("app/Users") {}

const greet = (id: string): Effect.Effect<string, never, Users> =>
  Effect.gen(function* () {
    const users = yield* Users
    const name = yield* users.name(id).pipe(Effect.orElseSucceed(() => "guest"))
    return `Hello, ${name}`
  })
```

```vibe
error NotFound { id: string }

service Users {
  static readonly key = "app/Users"
  name(id: string): string!NotFound
}

effect function greet(id: string): string!!Users {
  const users = try Users
  const name = users.name(id) catch () => "guest"
  return `Hello, ${name}`
}
```

Every VibeLang form is exact sugar for the Effect code beside it:

| VibeLang | Compiles to |
| --- | --- |
| `error NotFound { id: string }` | `class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}` |
| `service Users { ... }` | `class Users extends Context.Service<Users, { ... }>()(...) {}` |
| `effect function greet(id)` | `Effect.gen(function* () { ... })` |
| `try expr` | `yield* expr` |
| `expr catch () => "guest"` | `yield* expr.pipe(Effect.orElseSucceed(() => "guest"))` |
| `string!!Users` | `Effect.Effect<string, never, Users>` |

Leave off the return annotation and the compiler infers all three channels from the body. Supply the service with a layer and a `provide` block:

```vibe
// run: try main()
const UsersLive = Layer.succeed(Users, {
  effect name(id: string) {
    if (id !== "42") throw new NotFound({ id })
    return "Ada"
  }
})

effect function main() {
  provide UsersLive {
    try Console.log(try greet("42"))
    try Console.log(try greet("7"))
  }
}
// Output: Hello, Ada
// Output: Hello, guest
```

See the [cheat sheet](../vibelang-features/115-cheat-sheet.md) for every form side by side, and [A real provider, before and after](real-provider-before-after.md) for a real production module in both languages.

## Effect's answer: it should not be a language

Effect's documentation lists ["Effect should be a language or use a different language"](https://effect.website/docs/additional-resources/myths/#effect-should-be-a-language-or-use-a-different-language) among its myths about Effect:

> Neither solve the issue of writing production grade software in TypeScript. TypeScript is an amazing language to write full stack code with deep roots in the JS ecosystem and wide compatibility of tools, it is an industrial language adopted by many large scale companies.

The argument is sound: leaving TypeScript means forfeiting its compiler, type system, packages, editors, build tools, and talent pool. History backs it up too — Effect's own TypeScript fork, TS+, was [abandoned](https://effect.website/blog/ts-plus-postmortem) because changing `.ts` semantics split the ecosystem and broke build tools on every upgrade.

VibeLang accepts that premise and builds inside it.

![VibeLang compiles .vibe and .ts files in one program without leaving TypeScript or Effect](/diagrams/vibe-ts-interop.svg)

- **It does not leave TypeScript.** The compiler forks the TypeScript 7 compiler. It typechecks `.vibe` and `.ts` files in one program and emits JavaScript plus a `.d.vibe.ts` declaration beside each `.vibe` file. Unmarked `.ts` files keep TypeScript's semantics; the experimental directive below is an explicit opt-in.
- **It does not leave Effect.** Output runs directly on `effect` and `vibelang-runtime`. `try` compiles to the `yield*` the myths page praises. To any TypeScript caller, a VibeLang function is an ordinary Effect function.
- **It does not leave the ecosystem.** A `.ts` file sits beside any `.vibe` file and the two import each other. npm packages install normally. [Vite and Vitest](../setup/vite.md) compile `.vibe` via `vibelang-vite`; webpack, Rspack, Rollup, Rolldown, esbuild, and Bun use `vibelang-unplugin`; editors run the compiler as a language server.
- **Only the surface changes.** VibeLang replaces the Effect boilerplate — generators, `yield*`, `pipe`, and verbose class headers — with statements, while keeping the types, runtime, library, and ecosystem intact.

Effect's own [Using Generators](https://effect.website/docs/getting-started/using-generators/) guide contrasts two styles for writing Effect programs: pipelines and generators. VibeLang is a third: plain statements.

## Use case: a domain model that TypeScript imports

A business domain has states and rules. An order is a draft, then paid, then shipped, and only a draft with items can be paid. In an ordinary codebase those rules often live in optional fields such as `paidAt?: Date` and in `if (order.status !== "Paid")` checks spread across modules.

VibeLang's existing declarations hold the model in one file. `schema` declares the validated line item. `data` declares one variant per state, each with exactly the fields that state has. `error` declares each expected failure. `match` selects the transition, and the compiler checks that it handles every state.

```vibe
// orders.vibe
// run: try Console.log((try payOrder(Order.Draft({ items: [{ sku: "tea", cents: 450 }] }), "charge-1"))._tag)
export schema LineItem { readonly sku: string; readonly cents: number }

export data Order {
  Draft { items: readonly LineItem[] }
  Paid { items: readonly LineItem[]; chargeId: string }
  Shipped { items: readonly LineItem[]; trackingNumber: string }
}

export error EmptyOrder {}
export error InvalidOrderState { current: Order["_tag"] }

export effect function payOrder(order: Order, chargeId: string): Order!(EmptyOrder | InvalidOrderState) {
  return match (order) {
    when { _tag: "Draft", let items } and if (items.length === 0): throw new EmptyOrder();
    when { _tag: "Draft", let items }: Order.Paid({ items, chargeId });
    when { _tag: "Paid" or "Shipped", let _tag }: throw new InvalidOrderState({ current: _tag });
  }
}
// Output: Paid
```

A `Paid` order always has a `chargeId`, and a `Draft` order has no such field, so no caller tests an optional property. A transition that forgets a state does not compile:

```vibe
// expect-error: EK4701
import { Order } from "./orders.vibe"

function trackingOf(order: Order) {
  return match (order) {
    when { _tag: "Shipped", let trackingNumber }: trackingNumber;
    when { _tag: "Draft" }: "not shipped";
  }
}
```

```text
error EK4701: This match does not handle every case of Order: Order.Paid is left.
```

TypeScript imports the compiled module as ordinary Effect code. The declaration that the compiler emits beside `orders.vibe` types `payOrder` as a function that returns `Effect.Effect<Order, EmptyOrder | InvalidOrderState>`, so the failure handler below receives that union:

```ts
// TypeScript (.ts)
// checkout.ts
// run: return example()
import { Effect } from "effect"
import { Order, payOrder } from "./orders.js"

const outcome = (order: Order) =>
  Effect.runPromise(Effect.match(payOrder(order, "charge-1"), {
    onFailure: (failure): "EmptyOrder" | "InvalidOrderState" => failure._tag,
    onSuccess: (paid) => paid._tag
  }))

export async function example() {
  const paid = Order.Paid({ items: [{ sku: "tea", cents: 450 }], chargeId: "charge-0" })
  console.log(await outcome(Order.Draft({ items: [{ sku: "tea", cents: 450 }] })))
  console.log(await outcome(Order.Draft({ items: [] })))
  console.log(await outcome(paid))
}
// Output: Paid
// Output: EmptyOrder
// Output: InvalidOrderState
```

The three blocks use only forms the compiler has today: [`schema`](../schema/087-basic-usage.md), [`data`](../data-types/073-data.md), `error`, [`match`](../vibelang-features/116-match-and-is.md) and `effect function`. VibeLang is an alpha, and the next section lists what that costs.

> **Extending beyond core `.vibe`.** Today you can model domain invariants directly with `brand` (VIP-83), `schema`, `data`, `error`, `service`, and `match`, write a line-for-line front end that lowers custom files (such as `.onto` or `.tweet`) to typed `.vibe`, or extend the Apache-2.0 compiler directly. Native project file type registration (`"vibe": { "fileTypes": { ... } }`) is proposed in [VIP-84](https://vibelang.sh/vips/0084-project-file-types) and is not yet implemented in the compiler. See [Vibe a Lang](../vibelang-features/vibe-a-lang.md).

## What VibeLang costs

Be clear-eyed about the tradeoffs before adopting an alpha language:

- **A syntax to learn.** Your team reads and reviews `.vibe` files. The [cheat sheet](../vibelang-features/115-cheat-sheet.md) covers the entire surface on one page.
- **A compiler in the toolchain.** `vibelang` checks `.vibe` files. Stock `tsc` reads only the `.d.vibe.ts` declarations the compiler emits. Bundlers, test runners, and editors need the plugin or language server ([Set up VibeLang](../setup.md)).
- **Alpha status.** VibeLang is v0. Breaking changes happen frequently; track them in the [release notes](../setup/release-notes.md).
- **Effect 4.1+ compatibility.** Compiled output targets stable `effect@^4.1.0` (tested on `4.1.6`) through public Effect 4 APIs and rejects `3.x`, `4.0.x`, `5.x`, and prereleases (`EK3201`).
- **Platform rehearsal.** Native binaries ship for macOS, Linux, and Windows on arm64 and x64, with full release rehearsal running on Linux x64 ([Installation](004-installation.md)).

If your team cannot take an alpha compiler yet, write Effect TypeScript. Because the two interoperate seamlessly, you can try VibeLang in a single file of an existing Effect project and remove it just as easily ([Existing project](../setup/existing-project.md)).

After the CLI, plugins, and editor support, the experimental [TypeScript shim](../setup/typescript-shim.md) is a last resort for projects that cannot rename `.ts` files. Its directive does not make stock TypeScript readers safe, because a file can compile under different prelude bindings.

## Next

[Welcome](../001-onboarding.md) walks through a complete program. Continue the Learning Path with [The Effect Type](003-the-effect-type.md) and [Creating Effects](005-creating-effects.md).

[Upstream Effect page](https://effect.website/docs/v4/getting-started/why-effect)
