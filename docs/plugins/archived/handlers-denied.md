# Effect handlers (`control`, `handle`, `resume`, `abandon`)

- **Plugin:** `archived`
- **Feature:** Effect handlers (`control`, `handle`, `resume`, `abandon`)
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-35

## Outcome

Denied. VibeLang ships without algebraic effect handlers (`control`, `handle`, `resume`, `abandon`) or a delimited-continuation runtime. Effect services, fibers, interruption, and streams cover its use cases directly without custom runtime semantics.

## What Was Proposed

One-shot delimited continuations with dedicated syntax (with no Effect equivalent):

```ts
control Approval { approve(request: string): boolean!ReviewBusy }

effect function reviewedCheckout(cartId) {
  try { return try checkout(cartId) }               // checkout calls Approval.approve(…) inside
  handle Approval.approve(request) {
    const decision = try Reviewers.decide(request)
    return try resume(decision)                     // checkout continues from its call
  }
}
```

## How Effect and Services Cover the Same Use Cases

| Use case | Standard VibeLang / Effect approach |
| --- | --- |
| Pause a checkout until a human approves | An `Approval` service whose implementation calls `Reviewers.decide` (or a durable wait); the fiber suspends |
| Stop a search at the first result | `try.any` or a race; interruption cleans up losers |
| Script test responses in sequence | Provide a test service implementation backed by a `Ref` of answers |
| Run a producer one value at a time | `Stream.callback` ([producers](../effect/producers.md)) |

## Why It Was Denied

- **Heavy custom runtime.** Required a continuation runtime, answer-type tracking, and tail-resume compilation—conflicting with [runtime guarantees](../tooling/runtime-guarantees.md), which guarantees zero VibeLang-owned runtime semantics beyond Effect.
- **Conflicting syntax.** Its `try { … } handle …` block conflicted with the removal of `try` statements from effect functions ([`try` runs effects](../effect/try-runs-effects.md)), and `Approval.approve(…)` relied on the denied service call shorthand ([service call shorthand](service-call-shorthand-denied.md)).
