# Vibe a Lang: Building Ontology & Domain DSLs

VibeLang is both a language for Effect and a **blueprint for extending TypeScript into domain-specific languages without losing TypeScript's shared tooling**.

One of VibeLang's major use cases is **building company-specific, ontology-based DSLs** as thin supersets of VibeLang — giving both human engineers and coding agents compiler-checked domain invariants, concise domain declarations, and instant feedback inside their existing TypeScript editors, bundlers, linters, formatters, and test runners.

> Want help designing or shipping a custom ontology DSL or workflow pipeline for your organization? See [Business enquiries & forward deployed engineering](../business.md).

## Why extend VibeLang instead of writing another library or an isolated DSL

Every software team hits a ceiling where general-purpose code cannot cheaply enforce business rules:

- **General VibeLang** enforces *universal* engineering invariants: typed errors (`A!E!R`), dependency injection (`service` / `provide`), structured concurrency (`try.all`, `for concurrent`), resource safety (`scoped`), schema validation (`schema`), and exhaustive pattern matching (`match`).
- **Your business** has *domain* invariants: multi-tenant isolation, role and capability policies, PII redaction boundaries, mandatory audit logging, legal entity state transitions, regulatory approval gates, and financial conservation laws.

In an ordinary codebase, those company rules live in prose (`AGENTS.md`, architecture docs, PR checklists, helper conventions). Both humans and coding agents inevitably forget a tenant check, skip an audit event, mutate an entity into an illegal state, or leak a sensitive field into logs.

Traditionally, teams avoided building a domain-specific language to enforce those rules because **a custom language meant giving up shared tooling** — no TypeScript IDE support, broken linters and formatters, custom build pipelines, no source-mapped debugging, and painful npm interop.

VibeLang eliminates that tradeoff by architecture:

1. **One forked TypeScript 7 compiler** checks your domain syntax alongside `.vibe` and `.ts` files in a single program.
2. **Standard outputs** — ordinary Effect JavaScript, `.d.vibe.ts` declarations, and standard v3 source maps — keep stock `tsc`, bundlers, test runners, debuggers, and npm consumers working untouched.
3. **One language server and projection layer** (`vibelangfmt`, `--estree`, `--ts-projection`, Tree-sitter) keep VS Code, Cursor, Neovim, Zed, ESLint, Oxlint, dprint, Prettier, Knip, and ast-grep aligned with your domain extensions.

## What an ontology-based DSL looks like

**Ontology-driven development** defines the core nouns of a business (*entities*, *states*, *links*, *policies*, and *legal transitions*) as a first-class typed model rather than scattering them across database tables, DTOs, and imperative service methods.

Below are three concrete patterns showing what plain VibeLang requires by convention versus what a small company superset enforces at compile time.

### 1. Multi-tenant authorization, PII boundaries, and mandatory auditing

In plain VibeLang, tenant checks, role checks, audit logging, and PII hygiene are all separate imperative statements — easy for an engineer or agent to forget in 1 of 50 endpoints:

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

In a thin company VibeLang superset, policy and data classification move into the declaration header, while the body stays ordinary VibeLang:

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

**What the custom compiler extension enforces in ~120 ms:**

- Every `action` must declare `requires` (or explicit `public`) and `audited` (or explicit `unaudited`).
- Loading a `scoped by tenant` entity injects tenant ownership verification before the body runs; unscoped lookups inside an `action` fail compilation.
- Fields annotated `@pii` are taint-checked against log sinks, tracing spans, and unredacted return types.
- The lowered output is ordinary VibeLang/Effect code (`service`, `error`, `effect function`, `Layer`), so every `.ts` and `.vibe` caller imports `refundInvoice` with its exact typed Effect signature.

### 2. Business entity ontologies and legal state transitions

In plain VibeLang, entity lifecycles often degrade into optional-field bags (`paidAt?: Date`, `trackingNumber?: string`) checked by ad-hoc `if (order.status !== "Paid")` guards scattered across multiple files.

An ontology declaration puts every state, state-specific payload, legal edge, guard, and emitted event on one screen:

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

**What both humans and agents gain:**

- **Illegal transitions do not compile:** Calling `Order.ship(draftOrder, "1Z...")` fails typechecking (`Expected Order<Paid>, got Order<Draft>`).
- **Exact state payloads:** `Order<Shipped>` guarantees `trackingNumber: string` without optional `?` checks; `Order<Draft>` does not expose `trackingNumber` at all.
- **Whole-graph verification:** The compiler can statically check for unreachable states, missing event schemas, or unhandled terminal states.
- **One-screen context:** A product reviewer or coding agent reads 20 lines instead of grepping 8 service modules to learn every legal transition of `Order`.

### 3. Domain conservation laws and transactional ledgers

For financial ledgers, inventory, or energy balances, a domain extension can verify invariants that ordinary structural types cannot express cleanly:

```text
// Illustrative fintech superset
ledger entry settlePayout<C: Currency>(idempotencyKey: PayoutId, amount: Money<C>, fee: Money<C>) {
  debit  MerchantClearing<C>  amount
  credit MerchantPayable<C>   amount - fee
  credit PlatformRevenue<C>   fee
}
```

The compiler checks currency homogeneity (`C`) and verifies balance (`amount == (amount - fee) + fee`) statically, then lowers the entry into an atomic Effect database transaction with idempotency-key enforcement and typed failure channels.

## Six rules for designing a great ontology DSL

Our [agent and human syntax benchmarks](benchmarks.md) (30 verified Effect 4 programs, 342 live cached-skill trials) uncovered concrete engineering laws for domain extensions that work well for **both** humans and coding agents:

### 1. Extend declarations and invariants — never expression syntax

Keep function bodies, control flow, and expressions 100% standard VibeLang/TypeScript (`if`, `for`, `try`, `catch`, `match`, `{ ... }`). In our benchmarks, alien expression syntaxes (`vibe-toon` indentation blocks and `vibe-sexpr` Lisp forms) triggered up to **+412.5%** more hidden thinking tokens and cut small-model pass@1 from **90.9%** to **40.9%**. Keeping expressions TypeScript-shaped preserves pretrained model intuition so agents pay zero syntax-translation tax.

### 2. Keep every keyword strictly contextual

Follow VibeLang's parser rule: a new declaration keyword (`entity`, `action`, `ontology`, `transition`, `ledger`) is recognized only in unambiguous declaration positions (for example, keyword + identifier on the same line, which is always a TypeScript syntax error). Local variables, parameters, and properties with the same names (`const action = ...`, `obj.entity`) continue to work untouched.

### 3. Lower cleanly to typed VibeLang and Effect primitives

Every domain form should have a clear, inspectable lowering into ordinary Effect building blocks (`Data.TaggedEnum`, `Schema`, `Context.Service`, `Layer`, `Effect.gen`, typed errors):

- You inherit Effect's runtime (structured concurrency, interruption, retries, tracing, `TestClock`, durable workflows) without building a custom runtime.
- Emitted `.js` and `.d.vibe.ts` files stay readable and consumable from any `.ts` module or npm package.
- Your team always has an escape hatch: drop into standard `.vibe` or `.ts` wherever a domain abstraction does not fit.

### 4. Make diagnostics actionable and fast

An agent loop improves dramatically when violations fail in **~120 ms** at compile time with an exact diagnostic code, source span, and concrete repair message — instead of failing 45 seconds later in an integration test or silently in production. Give every domain invariant a stable diagnostic code, a one-sentence explanation of why it failed, and the exact syntax to fix it.

### 5. Keep the full tooling pipeline intact

When adding a domain construct to a VibeLang-based compiler fork, wire all six surfaces together so nothing falls behind:

| Compiler surface | Responsibility |
| --- | --- |
| **Parser** (`internal/parser/`) | Contextual lookahead + AST lowering into TypeScript-shaped nodes + surface-syntax record |
| **Binder & Checker** (`internal/vibelang/`) | Domain type rules, taint/policy/graph checks, and actionable diagnostics |
| **Emitter & Declarations** (`internal/vibelang/`) | Ordinary Effect JS + `.d.vibe.ts` sidecars + accurate v3 source maps |
| **Formatter & Converter** (`internal/vibelangfmt/`) | Round-trip projection for `dprint`/Prettier + `SameProgram` AST equivalence verification |
| **Lint & Search Adapters** (`internal/vibelangestree/`, `--ts-projection`, Tree-sitter) | ESLint, Oxlint, Knip, and ast-grep compatibility |
| **Language Server** (`internal/ls/`) | Hover types, completions, rename, and go-to-definition across custom and `.ts` files |

### 6. Promote only stable, high-stakes, repeating invariants to syntax

Even with zero tooling cost, adding syntax for one-off endpoints or fast-changing prototypes adds vocabulary without payoff. Start by modeling your ontology using VibeLang's built-in `schema`, `data`, `error`, `service`, `match`, and durable `task`/`workflow` primitives:

```vibe
// Start here in core VibeLang before introducing custom syntax:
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

Once a pattern repeats across dozens of modules and mistakes carry real security, compliance, or correctness cost (multi-tenant auth, PII redaction, audited actions, state graphs, financial postings, approval pipelines), promote it into a thin VibeLang compiler extension so the compiler enforces it everywhere automatically.

## How to start today

- **Self-serve (open source):** Model your first ontology with VibeLang's built-in `schema`, `data`, `error`, `service`, `match`, and [durable workflows](119-tasks-and-workflows.md), or fork the Apache-2.0 VibeLang compiler (`github.com/smithersai/vibelang`) following the six-surface checklist above.
- **Dual human + machine representation:** Pair your domain syntax with VibeLang's lossless [human ↔ machine representation mode](machine-mode.md) so humans review clean formatted files while agents can work in token-compact syntax without changing a single AST node.
- **Need help shipping it fast?** See [Business enquiries](../business.md) for consulting and forward deployed engineering engagements.
