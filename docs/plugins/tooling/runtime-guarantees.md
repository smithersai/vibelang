# Runtime guarantees and differential testing

- **Plugin:** `tooling`
- **Feature:** Runtime guarantees and differential testing
- **Lowered via:** runtime contract
- **Status:** Active
- **Origin:** migrated from VIP-31

## Overview

VibeLang adds no runtime semantics of its own. Every language plugin translates its surface syntax into idiomatic Effect TypeScript through the single `tsgo` content-mapper pipeline (`x.vibe -> translator -> x.ts -> tsgo -> x.js`). Failures, defects, interruption, finalizer ordering, and `Cause` combination are entirely Effect 4's.

## Specification

### The Equivalence Guarantee

Compiled VibeLang output produces the same `Exit` as the idiomatic Effect TypeScript counterpart specified for each construct: success, failure, defect, or interruption, with finalizers executed in the exact same order.

### Library Semantics vs. Language Semantics

"Exact sugar for Effect" means exact sugar for the Effect TypeScript counterpart shown in each construct's specification, and that TypeScript may call a library. For example, a `task` or `workflow` ([`task` and `workflow`](../durable/tasks-and-workflows.md)) lowers to Effect TypeScript over `Experimental.Durable` (`Durable.task` and `Durable.workflow`, [std-durable](../durable/std-durable.md)). What a durable run journals, replays, and retries is that library's behavior, just as `Stream.callback`'s buffering is Effect's ([producers](../effect/producers.md)). The language adds no runtime semantics of its own, and the equivalence guarantee holds against that Effect TypeScript counterpart. Places where a `workflow` body departs from `Effect.gen` are specified in [`task` and `workflow`](../durable/tasks-and-workflows.md).

Because delimited-continuation effect handlers (`control`/`handle`/`resume`/`abandon`) were denied ([handlers](../archived/handlers-denied.md)), VibeLang requires no continuation runtime.

### Region Observer Payloads and Source Completions

A `provide` or interruption region preserves its source completion separately from the primitive Effect success value:

- Normal completion and outward `break`/`continue` give primitive success `undefined`.
- A source `return value` gives that exact value; a bare `return` gives `undefined`.
- Nested regions apply this rule at each boundary.
- Finalizers observe these generator payloads, never internal compiler control records.
- A normal source value still contributes to an enclosing `do` block.
- Real returned `Effect` values and record-shaped objects remain ordinary data.
- Completion state is fresh for each execution or iteration; failed, dying, or interrupted bodies and finalizers transfer no pending source completion.

This preserves the original generator counterpart and Effect's own finalization rules.

### Runtime Helpers and `Symbol.customMatcher` Initialization

Runtime helpers are limited to small shims, such as defining `Symbol.customMatcher` where a JavaScript engine lacks it ([`match`](../match/match.md)).

- Where absent, the runtime defines an own global `Symbol.customMatcher` with value `Symbol.for("Symbol.customMatcher")`, non-writable, non-enumerable, and non-configurable.
- A pre-existing host symbol keeps its identity.
- The runtime export and all matcher keys share the actual symbol.
- Emitted VibeLang modules that use `Symbol.customMatcher` emit the synchronous initialization dependency first—before every other import or re-export dependency—while preserving the relative order of source dependencies. This orders dependencies first reached through that module, not modules already evaluated through another path.
- Types alone execute nothing. Plain TypeScript modules, including inline `module { }` bodies ([`module` declarations](../syntax/module-declarations.md)), keep ordinary dependency order and arrange initialization before using the key (normally with `import "vibelang-runtime"` first).
- This shim contract does not promise symbol transport across separate agents or isolates.

### Differential Testing and Canonical `Exit`

Every construct's VibeLang / Effect TypeScript pair serves as a differential test that compiles the VibeLang source, runs both outputs, and compares their canonical `Exit` values and finalizer traces. The fuzz suite generates additional pairs.

- **Canonical `Exit` comparison.** A pair agrees when both runs end with the same canonical `Exit`—ordered object keys, `Cause` reasons in their exact order, payloads compared by class name, `name`, `message`, and own enumerable fields with `stack` dropped, and fiber IDs renamed by first appearance—together with the same finalizer trace. Object identity is never compared; a fixture requiring stronger checks declares them explicitly.
- **Interruptor identifier equality.** Canonical renaming preserves the native equality classes of `Cause.interruptors`:
  - repeated `NaN` identifies one interruptor;
  - `Infinity` and `-Infinity` identify different interruptors;
  - `0` and `-0` identify the same interruptor.
  For an interrupt-only failure `Exit`, identifiers `[NaN, Infinity, -Infinity, NaN]` normalize to `[0, 1, 2, 0]`, and `[NaN, NaN, NaN, NaN]` normalize to `[0, 0, 0, 0]`.
- **Encoded reason tags.** An encoded `Cause` reason's `_tag` must be the string `"Fail"`, `"Die"`, or `"Interrupt"`, including inside nested encodings; any other tag value fails the comparison with an encoding error.
