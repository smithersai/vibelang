# Service call shorthand (`Users.find(id)`)

- **Plugin:** `archived`
- **Feature:** Service call shorthand (`Users.find(id)`)
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-10

## Outcome

There is no service call shorthand. Obtain the service with `try` and invoke its method directly:

```ts
const users = try Users
const user = try users.find(id)
// or
const user = try (try Users).find(id)

// Effect TS counterpart
const user = yield* (yield* Users).find(id)
```

## What Was Proposed

`try Users.find(id)` would implicitly look up the `Users` service, invoke `find(id)`, and run the returned Effect (restricted to members returning an `Effect`, with historical diagnostic `EK4503`). Prior art: Effect 3's `accessors: true`.

## Why It Was Denied

- **Ambiguity with class/function statics.** Static properties collide with service member names: for a service defining `name()`, `Users.name` could refer to `Function.name` or to the service member. The same collision applies to `key`, `length`, `prototype`, `defaultValue`, and `Shape`. Banning those member names across services was not justified by the small token savings.
- **Type-directed and evaluation-order pitfalls.** Earlier revisions executed returned programs based on declared types and looked up `Users` before evaluating call arguments. Both issues disappear when service access is explicit.
