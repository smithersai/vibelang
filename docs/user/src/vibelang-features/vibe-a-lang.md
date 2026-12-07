# Vibe a Lang: Vibe Your Own Language

VibeLang lets you build a domain language on TypeScript so domain code reads like a spec, compiles to Effect JavaScript, and keeps the TypeScript ecosystem intact.

The built-in `.vibe` language provides typed errors, services, structured concurrency, `brand` types, schemas, exhaustive `match`, and experimental durable workflows as a shared base layer. Custom dialects lower to `.vibe` so they can spend their syntax on domain rules instead of reinventing runtime plumbing.

> Need help designing or shipping a domain language for your team? See [VibeLang for your team](../business.md).

## Why codebases need domain languages

Every codebase develops domain nouns and invariants. A billing platform works in *invoices*, *tenants*, *ledgers*, and *settlements*. An Ethereum stack works in *addresses*, *slots*, *contracts*, and *forks*. An editorial workflow works in *voices*, *thoughts*, *rubrics*, and *threads*. In general-purpose TypeScript, those rules live in `AGENTS.md`, RFCs, PR checklists, and helper conventions.

Coding agents change the tradeoff in two ways:

1. **Building a focused language front end is cheap.** A small lowering pass or compiler extension can be designed, tested, and updated alongside the product.
2. **Every fresh agent session benefits from compile-time checks.** An agent starts each session cold. It can miss a rule on line 300 of a markdown doc, skip a tenant check, or drift from a naming convention. Putting that rule in the language checks it in ~120 ms at the exact line edited.

## The four-layer stack: `TypeScript -> Effect -> Vibe -> Your Lang`

Custom languages usually cost you host tooling: IDE hover and go-to-definition break, builds need bespoke pipelines, linters and formatters stop working, source maps drift, and npm interop gets awkward. VibeLang layers on TypeScript and Effect to avoid that cost:

| Layer | Responsibility | What it gives every layer above |
| --- | --- | --- |
| **TypeScript** | Host ecosystem | `.ts` files, npm packages, bundlers, debuggers, type definitions, and developer familiarity |
| **[Effect](https://effect.website)** | Runtime | Typed success/error/service channels (`Effect<A, E, R>`), structured concurrency, interruption, resource safety, `Schema`, and `TestClock` |
| **Vibe (`.vibe`)** | Base language and compiler | Forked TypeScript 7 Go compiler, flat Effect syntax, `brand` declarations, `.d.vibe.ts` sidecars, v3 source maps, LSP, formatter, and ESLint/Oxlint/Knip/Vite adapters |
| **Your Lang** | Domain vocabulary and invariants | Domain nouns, state graphs, policies, compile-time validation, and custom browser playgrounds lowered to typed `.vibe` |

Each layer compiles down to the layer below it:

1. **One compiler checks mixed programs:** `.vibe` and `.ts` files typecheck together and emit ordinary Effect JavaScript, standard v3 source maps, and `.d.vibe.ts` declarations.
2. **Shared runtime:** Your dialect inherits Effect's fiber scheduler, retries, tracing, and durable workflows without maintaining a custom runtime.
3. **Full escape hatch:** Wherever a domain form does not fit, write ordinary `.vibe` or import a `.ts` package beside it.

## Languages built on Vibe

Existing dialects build on Vibe with two mechanisms: line-for-line front-end lowering to `.vibe` and stackable base primitives like `brand` (VIP-83).

### 1. `onto`: domain ontology language (`smithersai/t3code`)

In [`smithersai/t3code`](https://github.com/smithersai/t3code), `.onto` files declare a product's domain model using seven contextual forms (`object`, `shape`, `link`, `lifecycle`, `action`, `derive`, and `event`) plus screen and storage bindings, lowering line-for-line to typed `.vibe`:

```text
// Example .onto declaration lowered to typed .vibe
object Thread {
  id: ThreadId
  title: string
  status: ThreadStatus
}

lifecycle ThreadStatus {
  Draft -> Active -> Archived
}

action archiveThread(thread: Thread<Active>) -> Thread<Archived> emits ThreadArchived {
  return { ...thread, status: "Archived" }
}
```

Every `.onto` line lowers to the same line number in `.vibe`, so `vibe` type errors and exhaustiveness failures point directly back to the `.onto` declaration.

### 2. `fucorytweetlang`: editorial and publishing language (`roninjin10/fucorytweetlang`)

[`fucorytweetlang`](https://github.com/roninjin10/fucorytweetlang) defines `.tweet` files with six domain forms (`voice`, `thought`, `rubric`, `tweet`, `thread`, and `schedule`) lowered line-for-line into typed `.vibe` modules. Voice rules, rubric scoring, and thread structure live in one typed file instead of scattered scripts and prompt templates.

### 3. Composable Ethereum language stacks (`voltairelang` -> `evmlang` -> `tevmlang`)

Dialects can stack on top of each other like packages. An Ethereum stack on Vibe and `brand` declarations (VIP-83) layers five dialects:

1. **Base Vibe + `brand` (VIP-83):** nominal, refined, and global types (`Address`, `Hash`, `Slot`) checked with `is` narrowing and no runtime wrapper overhead.
2. **Crypto primitives (`voltairelang`):** compile-time validated hex, keccak, ABI, and signature brands.
3. **EVM execution (`evmlang`):** local sandboxed `evm` blocks and typed calls.
4. **Protocol and contract imports (`tevmlang`):** native `.sol` / `.vy` contract imports and typed storage reads.
5. **App-specific ontologies (`enslang`, `erc20lang`):** protocol objects, rules, and queries compiled down to the layers beneath.

Inside core `.vibe` today, VIP-83 `brand` declarations establish nominal and refined domain primitives directly:

```vibe
export brand Address = string where (s) => /^0x[0-9a-fA-F]{40}$/.test(s)
export brand BasisPoints = number where (n) => Number.isInteger(n) && n >= 0 && n <= 10_000

function feeOf(amount: number, bps: BasisPoints): number {
  return Math.round((amount * bps) / 10_000)
}

export function applyFee(rawBps: number, amount: number): number | undefined {
  if (rawBps is BasisPoints) {
    return feeOf(amount, rawBps)
  }
  return undefined
}
```

## Three ways to build your language on Vibe

Pick the lightest mechanism that enforces your domain invariants:

### Way 1: Model directly in `.vibe` (available today)

Start with Vibe's built-in `brand`, `schema`, `data`, `error`, `service`, `match`, and experimental `task` / `workflow` declarations before writing any parser code. For example, [`smithersai/hub`](https://github.com/smithersai/hub) implements a Layer 1 content-addressed VCS hub with signed auth, scoped blob ACLs, and stacked changesets directly in Effect 4 and `.vibe`:

```vibe
schema LineItem { readonly sku: string; readonly cents: number }

data Order {
  Draft { items: readonly LineItem[] }
  Paid { items: readonly LineItem[]; chargeId: string }
  Shipped { items: readonly LineItem[]; trackingNumber: string }
}

error EmptyOrder {}
error InvalidOrderState { current: Order["_tag"] }

effect function payOrder(order: Order, chargeId: string): Order!(EmptyOrder | InvalidOrderState) {
  return match (order) {
    when { _tag: "Draft", let items } and if (items.length === 0): throw new EmptyOrder();
    when { _tag: "Draft", let items }: Order.Paid({ items, chargeId });
    when { _tag: "Paid" or "Shipped", let _tag }: throw new InvalidOrderState({ current: _tag });
  }
}
```

### Way 2: Write a line-for-line front end that lowers to `.vibe` (available today; native registration proposed in VIP-84)

Write a lowering module (in `.vibe` or `.ts`) that transforms your domain extension (`.onto`, `.tweet`, `.evm`, `.acme`) into typed `.vibe` on the same line where each declaration started, leaving ordinary expressions untouched.

Because `onto` and `fucorytweetlang` converged on this architecture, **[VIP-84: Project file types](https://vibelang.sh/vips/0084-project-file-types)** (open for review) proposes registering custom file extensions in `tsconfig.json`:

```json
{
  "vibe": {
    "fileTypes": {
      ".onto": { "lower": "@t3tools/onto/lower" },
      ".tweet": { "lower": "fucorytweetlang/lower" }
    }
  }
}
```

Under VIP-84, `vibe` compiles registered extensions in memory, maps diagnostics and editor hover back to the original file, and passes them through Vite, loaders, and test runners with no checked-in generated `.vibe` files. Today, run the lowering function as a build step or CLI (`onto compile`, `fucory build`) while VIP-84 is open.

### Way 3: Extend the Apache-2.0 TypeScript 7 compiler directly (available today)

When your domain requires custom type-checker rules (such as taint analysis across `@pii` fields, multi-tenant scoping checks, or static conservation laws), fork the Apache-2.0 VibeLang compiler (`github.com/smithersai/vibelang`) and wire all six compiler surfaces together so editors, formatters, and linters stay in lockstep:

| Compiler surface | Responsibility |
| --- | --- |
| **Parser** (`internal/parser/`) | Contextual lookahead, AST lowering into TypeScript-shaped nodes, and surface-syntax records |
| **Binder and Checker** (`internal/vibelang/`) | Domain type rules, taint/policy/graph checks, and diagnostics |
| **Emitter and Declarations** (`internal/vibelang/`) | Ordinary Effect JS, `.d.vibe.ts` sidecars, and v3 source maps |
| **Formatter and Converter** (`internal/vibelangfmt/`) | Round-trip projection for `dprint`/Prettier and `SameProgram` AST equivalence checks |
| **Lint and Search Adapters** (`internal/vibelangestree/`, `--ts-projection`, Tree-sitter) | ESLint, Oxlint, Knip, and ast-grep compatibility |
| **Language Server** (`internal/ls/`) | Hover types, completions, rename, and go-to-definition across custom and `.ts` files |

You can also build a browser playground for your dialect on top of Vibe's WASM compiler (`cmd/vibelang-wasm`) so teammates and users can test domain specs in the browser.

## Example company DSL patterns

These three patterns show how recurring domain rules move from scattered conventions into typed declarations.

### 1. Multi-tenant authorization, PII boundaries, and mandatory auditing

In plain VibeLang, tenant checks, role checks, audit logging, and PII redaction are separate imperative statements that an engineer or agent can forget in 1 of 50 endpoints:

```vibe
// fragment
effect function refundInvoice(req: RefundReq) {
  const actor = try Auth.currentActor()
  const invoice = try Db.findInvoice(req.invoiceId)
  if (invoice.tenantId !== actor.tenantId) throw new Forbidden({ reason: "cross-tenant" })
  if (!actor.hasRole("billing.refund")) throw new Forbidden({ reason: "missing-role" })

  const receipt = try Payments.refund(invoice.chargeId, req.amount)
  try Audit.record({
    actorId: actor.id,
    tenantId: actor.tenantId,
    action: "invoice.refund",
    targetId: invoice.id,
  })
  return { id: receipt.id, amount: receipt.amount }
}
```

In a company superset, policy and data classification move into the declaration header while the body stays ordinary VibeLang:

```text
// Illustrative company superset (e.g., AcmeVibe)
entity Invoice scoped by tenant {
  id: InvoiceId
  chargeId: ChargeId
  amount: Cents
  @pii customerEmail: string
}

action refundInvoice(invoice: Invoice, amount: Cents)
  requires role "billing.refund"
  audited as "invoice.refund"
{
  // Compile error: @pii field cannot cross an unredacted log sink
  // try Console.log(invoice.customerEmail)
  return try Payments.refund(invoice.chargeId, amount)
}
```

Every `action` declares `requires` (or `public`) and `audited` (or `unaudited`), tenant-scoped loads enforce ownership before the body runs, `@pii` fields cannot reach unredacted sinks, and `.ts` or `.vibe` callers still import `refundInvoice` as an ordinary typed Effect function.

### 2. Business entity ontologies and legal state transitions

```text
// Illustrative ontology superset
ontology Order {
  state Draft     { items: LineItem[] }
  state Paid      { items: LineItem[]; paidAt: Date; chargeId: ChargeId }
  state Shipped   { items: LineItem[]; trackingNumber: string }
  state Cancelled { reason: string }

  transition pay(from Draft -> Paid) when items.length > 0 emits OrderPaid {
    const charge = try Payments.charge(items)
    return { items, paidAt: try Clock.now(), chargeId: charge.id }
  }

  transition ship(from Paid -> Shipped, trackingNumber: string) emits OrderShipped {
    return { items, trackingNumber }
  }

  transition cancel(from Draft | Paid -> Cancelled, reason: string) emits OrderCancelled {
    return { reason }
  }
}
```

Illegal transitions fail at compile time (`Expected Order<Paid>, got Order<Draft>`), each state carries only its valid payload fields, and the full lifecycle of `Order` stays in one 20-line declaration.

### 3. Domain conservation laws and transactional ledgers

```text
// Illustrative fintech superset
ledger entry settlePayout<C: Currency>(idempotencyKey: PayoutId, amount: Money<C>, fee: Money<C>) {
  debit  MerchantClearing<C>  amount
  credit MerchantPayable<C>   amount - fee
  credit PlatformRevenue<C>   fee
}
```

Currency homogeneity (`C`) and ledger balance (`amount == (amount - fee) + fee`) are checked statically, then lowered into an atomic Effect transaction with idempotency-key enforcement and typed failure channels.

## Six rules for designing a domain language

Our [agent and human syntax benchmarks](benchmarks.md) (30 verified Effect 4 programs, 342 live cached-skill trials) point to six practical rules for domain extensions:

1. **Extend declarations and invariants, keep expression syntax standard.** Keep function bodies, control flow, and expressions in standard VibeLang/TypeScript (`if`, `for`, `try`, `catch`, `match`, `{ ... }`). In our benchmarks, unfamiliar expression syntaxes (`vibe-toon` indentation blocks and `vibe-sexpr` Lisp forms) caused up to **+412.5%** more hidden thinking tokens and cut small-model pass@1 from **90.9%** to **40.9%**. TypeScript-shaped expressions preserve pretrained model intuition.
2. **Keep every keyword contextual.** Follow VibeLang's parser rule: recognize a new declaration keyword (`entity`, `action`, `object`, `lifecycle`, `tweet`, `ledger`) only in unambiguous declaration positions (such as keyword + identifier on the same line, which is always a TypeScript syntax error). Local variables, parameters, and properties with the same names (`const action = ...`, `obj.entity`) continue to work.
3. **Lower to typed `.vibe` and Effect primitives.** Give each domain form an inspectable lowering into ordinary Vibe/Effect building blocks (`brand`, `schema`, `data`, `error`, `service`, `Layer`, `effect function`). That keeps Effect's runtime, readable emitted `.js` and `.d.vibe.ts`, and an escape hatch to `.vibe` or `.ts`.
4. **Preserve source positions and return actionable diagnostics.** Catching violations in **~120 ms** at compile time with an exact diagnostic code, source span, and repair message tightens the edit-check loop compared to waiting for integration tests or runtime failures.
5. **Keep the full tooling pipeline intact.** Preserve declarations, source maps, formatting, linting, and language-server navigation so teams stay inside the TypeScript ecosystem.
6. **Promote only stable, repeating invariants to syntax.** Start in core `.vibe` with `brand`, `schema`, `data`, `error`, `service`, and `match`. Once a pattern repeats across many modules and mistakes carry high correctness, security, or compliance cost, promote it to a domain declaration.

## Next steps

- **Start with `.vibe` and `brand`:** Model domain types and lifecycles with [`brand`](../code-style/066-branded-types.md#brand-declarations-vip-83), `schema`, `data`, `error`, `service`, `match`, and [durable workflows](119-tasks-and-workflows.md).
- **Read VIP-84:** [VIP-84: Project file types](https://vibelang.sh/vips/0084-project-file-types) documents the lowering-module design drawn from `onto` and `fucorytweetlang`.
- **Combine with machine mode:** Use lossless [human and machine representation mode](machine-mode.md) so humans review formatted files while agents can work in compact syntax on the same AST.
- **Scope a domain language:** See [VibeLang for your team](../business.md) to book a 30-minute technical scoping call.
