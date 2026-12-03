# Concise tagged `catch` (`e catch { when ... }`)

- **Plugin:** `effect`
- **Feature:** Concise tagged `catch` (`e catch { when ... }`)
- **Lowered via:** contentMapper (`Effect.catch` + pattern match lowering)
- **Status:** Active
- **Origin:** migrated from VIP-75

## Specification

A zero-ambiguity block-arm form of [`catch`](try-runs-effects.md) expressions reuses [`match`](../match/match.md) `when` / `default` arms directly after `catch`:

```vibe
const user = users.find(id) catch { when UserNotFound: guest }

const val = fetchItem(id) catch {
  when NotFound: "missing";
  when RateLimited(let e): try sleep(e.retryAfter), "retry";
}
```

### Syntax

- Immediately after `catch`, `{` followed by `when <pattern>` (not `when:`) or `default:` begins a **tagged catch handler** (`ClosedCatchHandler`).
- Ordinary object literals after `catch` (`e catch { a: 1 }`, `e catch { when: 1 }`, `e catch {}`) remain invalid handlers and report `EK0509`.
- Arms reuse [`match`](../match/match.md) `when <pattern>: <armBody>` and `default: <armBody>` grammar—including error classes (`when NotFound`), error extractors (`when RateLimited(let e)`), object tag patterns (`when { _tag: "NotFound", let id }`), guards, `and`/`or`/`not`, comma expressions, `try`, and `throw`.
- Multiple arms are separated by `;`; a trailing `;` before the closing `}` is optional (so single-arm `e catch { when NotFound: guest }` needs no semicolon).
- As a closed catch handler, `catch { ... }` follows [`catch` precedence rules](try-runs-effects.md): unparenthesized mixing with `??`, `||`, `&&`, or postfix/binary continuations on the same line report `EK0512`, and ASI starts a new statement after `}` on a new line.

### Semantics and lowering

Lowered via `contentMapper` (`Effect.catch` + pattern match lowering), `e catch { when P1: v1; when P2: v2 }` has the exact semantics of:

```vibe
e catch effect ($err) => match ($err) {
  when P1: v1;
  when P2: v2;
  default: throw $err;
}
```

And with an explicit `default: vd` arm:

```vibe
e catch effect ($err) => match ($err) {
  when P1: v1;
  default: vd;
}
```

- **Effectful arm bodies:** Arm bodies evaluate in effect context, so `try` runs Effects and `throw` fails typed without writing `effect (err) => ...`.
- **Automatic residual rethrow and narrowing:** When no `default:` arm is present, unmatched errors are automatically rethrown with their flow-narrowed residual type, mirroring `Effect.catchTag` / `Effect.catchTags`. Matching every member of `E` narrows the residual error channel to `never`; leaving a member unhandled preserves it in `E` (and triggers `EK9201` if excluded by a declared return contract).
- **Explicit `default:` arm:** Handles all remaining errors, narrowing residual `E` to `never` (unless an arm throws or runs a failing Effect).
- **Context and head rules:** All [`catch`](try-runs-effects.md) rules apply unchanged (`EK0504` outside effect code, `EK0505` for `try e catch { ... }`, `EK0506` for non-Effect operand, `EK9204` warning when `e` cannot fail, `EK2114` inside a hatch).

## Rationale

Without tagged `catch`, handling a single error tag required `e catch effect (err) => match (err) { when NotFound: guest; default: throw err; }`, which is more verbose than Effect TypeScript's `e.pipe(Effect.catchTag("NotFound", () => Effect.succeed(guest)))`. `e catch { when ... }` eliminates that ceremony while preserving full pattern matching, multi-tag recovery, extractor bindings, effectful recovery arms, and exact residual error narrowing.
