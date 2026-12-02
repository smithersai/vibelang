# `theorem`, `spec`, and `proof { }` verification

- **Plugin:** `proofs`
- **Feature:** `theorem`, `spec`, and `proof { }` verification
- **Lowered via:** contentMapper + supplemental prover (`vibe prove`)
- **Status:** Active
- **Origin:** migrated from VIP-43

## Overview

`theorem`, `spec`, and `proof { }` provide first-class verification syntax for VibeLang's plain functions in TypeScript-shaped code. The `proofs` plugin erases all verification constructs during `tsgo` `contentMappers` lowering so proofs never affect emitted JavaScript or declarations, while the supplemental `vibelang prove` command lowers proof-annotated modules to LemmaScript's `//@` TypeScript input and verifies them with LemmaScript (`lsc`) and Dafny.

> **Implementation scope:** `spec function`, erased `proof { }` blocks, and `vibelang prove` for plain functions are implemented. `theorem`, proof auditing, and configurable `vibe.proofDir` remain pending. See [Appendix F](../../design/src/900-appendices.md#appendix-f-theorems-and-proofs-vip-43) for the full formal rules.

## Specification

### Theorems and assertions

```ts
export function clamp(x: number, lo: number, hi: number): number {
  if (x < lo) return lo
  if (x > hi) return hi
  return x
}

theorem clampInRange(x: number, lo: number, hi: number) {
  assume(lo <= hi)
  const result = clamp(x, lo, hi)
  assert(lo <= result && result <= hi)
}
```

```text
$ vibelang prove
proved  clampInRange  src/clamp.vibe:7
1 proved, 0 not proved, 0 trusted.
Model: number is an unbounded integer: NaN, infinities, -0, fractions and the 2^53 limit are outside these proofs.
Verified by LemmaScript 0.6.6 (MIT, Midspiral, https://github.com/midspiral/LemmaScript) with Dafny 4.11.0.
```

`assume` states a hypothesis. `assert` states what must be proved (without `\result`, since calls can be named directly). An `if` around an `assert` expresses implication. `xs.every` is universal quantification and `xs.some` is existential quantification:

```ts
function sum(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs[0] + sum(xs.slice(1))
}

theorem sumNonNegative(xs: readonly number[]) {
  assume(xs.every((x) => x >= 0))
  assert(sum(xs) >= 0)
}

theorem searchFinds(xs: readonly number[], target: number) {
  const index = linearSearch(xs, target)
  if (index >= 0) assert(xs[index] === target)
}
```

`sumNonNegative` needs no manual tactic: a theorem calling no loop function lowers to a Dafny lemma proved by Dafny's automatic induction.

### Inline `proof { }` blocks, contracts, and `spec function`

Facts at a point in running code live inside a `proof { }` block. A function's leading `proof { }` block states its contract (`ensures((r) => Q)` constrains every returned `r`), and a loop's leading `proof { }` block states its invariants and termination measure:

```ts
export function linearSearch(xs: readonly number[], target: number): number {
  proof {
    ensures((r) => r < xs.length)
    ensures((r) => r < 0 || xs[r] === target)
  }
  let i = 0
  while (i < xs.length) {
    proof {
      invariant(0 <= i && i <= xs.length)
      invariant(!xs.slice(0, i).includes(target))
      decreases(xs.length - i)
    }
    if (xs[i] === target) return i
    i += 1
  }
  return -1
}
```

Proof-only helpers use `spec function`, and trusted external deterministic functions use `declare function`:

```ts
spec function isSortedFrom(xs: readonly number[], i: number): boolean {   // proofs only, erased
  proof {
    assume(0 <= i)
    decreases(xs.length - i)
  }
  return i + 1 >= xs.length || (xs[i] <= xs[i + 1] && isSortedFrom(xs, i + 1))
}

declare function matchesPattern(text: string, pattern: string): boolean   // trusted, deterministic, not proved
```

### Language rules

- **Contextual keywords:** `theorem`, `spec`, and `proof` are contextual keywords (like `effect`) recognized only when followed on the same line by a name, `function`, or `{`, so existing identifiers continue to work.
- **Proof contexts:** `proof { }` is an erased block inside running code; a `theorem` body is an implicit proof context; a `spec function` is an erased plain function whose contract is a leading `proof { }` block.
- **Proof statements:** `assume`, `assert`, `ensures`, `invariant`, and `decreases` are proof statements only inside a proof context (`proof { }` or `theorem`). Outside a proof context they are ordinary identifiers. `by` is reserved and rejected inside proof contexts (no inline tactics).
- **Proof statement typing:** Inside a proof context, proof statements bind to no user declaration and are type-checked against ambient projection signatures:
  - `assume(P)`, `assert(Q)`, `invariant(P)`: `(condition: boolean) => void`
  - `decreases(E)`: `(measure: number | bigint) => void`
  - `ensures((r) => Q)`: `(postcondition: (r: R) => boolean) => void`, where `R` is the enclosing function's return type.
  - Type mismatches report standard TypeScript `TS2345` or `TS2554`.
- **Complete erasure and import elision:** A proof context emits no JavaScript and no declaration output, preserving [runtime guarantees](../tooling/runtime-guarantees.md). Any import referenced solely by `proof { }` blocks or `spec function` declarations is elided from emitted JavaScript.
- **Plain functions only:** Theorems apply to plain functions only; `effect` functions cannot be verified yet because LemmaScript verifies a pure functional subset without `await`.
- **Integer model and verified subset:** LemmaScript models `number` as an unbounded integer without floating-point semantics, so every `vibelang prove` run prints the `Model:` disclaimer. Verified code is restricted to the sound subset where that model matches JavaScript: no mutation, no identity comparison of objects or arrays, no `null`, no `%`, no `/` outside `Math.floor`, no fractional or unsafe literals, no bitwise operators, no type casts, and no function-typed values.
- **Trusted functions:** Functions imported from `.ts` or `.js` files are trusted by default—proofs see only their signatures and assume nothing about repeatability across calls (impure). `vibelang prove` lists trusted functions in lowering order (by module path, then source position) on individual lines and in the summary; `vibelang prove --strict` refuses them. `declare function` is the explicit trust form and is assumed deterministic.
- **Module placement:** Theorems live in any `.vibe` module alongside their target functions or in a module that imports them; there is no separate `.proof.vibe` file kind.

### Diagnostics and CLI

- **CLI:** `vibelang prove [-p <project>] [--strict]` maps each Dafny verification error back to the originating `.vibe` assertion, contract, or declaration.
- **Diagnostic block:** `EK43xx` (numbered from `EK4301` under [compiler and tooling](../tooling/compiler-and-tooling.md)):
  - `EK4314`: Reported once per `spec function` at the first construct outside the transparent verified subset.
  - `EK4316`: Reported when a module lies outside the configured proof output directory (currently `proofs` in the selected config's directory until `vibe.proofDir` is configurable).

## LemmaScript and Dafny integration

[LemmaScript](https://github.com/midspiral/LemmaScript) (MIT, [Midspiral](https://github.com/midspiral)) provides the verification backend, credited in documentation and `vibelang prove` output:

| Component | Role |
| --- | --- |
| `lemmascript` npm package (pinned `0.6.6`) and `lsc` CLI | Compiles annotated TypeScript to Dafny and runs verification |
| LemmaScript `//@` annotation comments | Target format emitted by `vibelang prove` |
| LemmaScript verified TypeScript subset | Underlying verified subset inside VibeLang's pre-checked subset |
| Dafny (pinned `4.11.0`) via LemmaScript | Backend prover (Dafny only) |
| Split generated files vs. hand-written proof files | Hand-written additions may prove obligations but never add assumptions |

LemmaScript is an optional development dependency installed only by projects running proofs, never a runtime dependency.

### Lowering to LemmaScript

`vibelang prove` lowers each `.vibe` module containing theorems or proof blocks into generated TypeScript with `//@` comments and invokes `lsc regen --backend=dafny`:

| VibeLang | LemmaScript |
| --- | --- |
| `theorem name(args) { ... }` | Generated function with `//@ verify` |
| `proof { ... }` | Statements lowered as `//@` comments at that source position |
| `assume(P)` | `//@ requires P` |
| `assert(Q)` in a theorem calling no loop function | `//@ ensures Q`, so Dafny proves it as a lemma |
| `assert(Q)` elsewhere | `//@ assert Q` |
| `ensures((r) => Q)` | `//@ ensures Q`, substituting `\result` for `r` |
| `invariant(P)` | `//@ invariant P` |
| `decreases(E)` | `//@ decreases E` |
| `xs.every((x) => P)` | `forall(k: nat, ((k < xs.length) ==> P'))` |
| `spec function` | Ordinary function with `//@ verify` |
| `declare function` | `//@ extern` and `//@ pure` |
| Imported `.ts` function | `//@ extern` (impure) |

```ts
// generated from clampInRange
export function clampInRange(x: number, lo: number, hi: number): boolean {
  //@ verify
  //@ requires (lo <= hi)
  //@ ensures (lo <= clamp(x, lo, hi))
  //@ ensures (clamp(x, lo, hi) <= hi)
  return true
}
```

Targeting LemmaScript's documented `//@` interface avoids forking internal IRs; if LemmaScript later exposes a stable IR API, lowering can target it without syntax changes.

**Soundness notes:** With `lemmascript` 0.6.6 and Dafny 4.11.0, `clampInRange`, `sumNonNegative`, and `searchFinds` verify with `1 verified, 0 errors`, `4 verified, 0 errors`, and `5 verified, 0 errors`. Each restriction in the verified subset blocks a known unsound proof case: aliased array writes, `[[]].includes([])`, `null === undefined`, `(xs.length - 3) % 2 === 1` on empty `xs`, `0.1 + 0.2 === 0.3`, and `rnd() === rnd()` for an imported impure `rnd`.

**Trust boundary:** The lowering, LemmaScript translation, integer model, trusted functions, runtime preconditions, call stack, and Dafny/Z3 form the trust boundary; everything else is verified, and hand-written assumptions are rejected as errors.

## Alternatives considered

- **Writing raw `//@` comments in `.vibe`:** Invisible to the type checker; typos silently become comments.
- **Vendoring LemmaScript's IR and emitters:** Requires maintaining a custom verifier fork without a stable upstream API.
- **Lean-style `theorem name(...): P := by tactic`:** Reads as a foreign language inside TypeScript.
- **`bigint`-only theorems:** Prevents stating properties about ordinary `number`-typed code.
- **Lean backend:** Requires extra annotations and hand-written proof files for every function.


## Carried over from VIP-43 (main, through 2026-12-08)

Status in VIP-43 as last updated on main:

> **Status:** accepted by Will, 2026-11-07. Proposed by Will on 2026-11-06. Implemented, verified 2026-12-01: the compiler implements `theorem`, `spec function` and erased `proof { }` blocks and reports `EK4302` to `EK4311` and `EK4314`; `vibelang prove` reports `EK4312` and `EK4313` for verified code in step 1, lowers the roots of plain functions, runs the proof audit, reads `vibe.proofDir` and reports `EK4315` to `EK4319`. The compiler and the language server do not report `EK4312` and `EK4313`, because that would reject code that compiles today. Two more things differ from Appendix F: the compiler reports rule 4301 as `EK4302`, because `EK4301` still names an interim rule; and the stock-TypeScript projection erases proof forms instead of rewriting them to functions. The `vip43-*` cases run `vibelang prove` against a stand-in for LemmaScript 0.6.6 and Dafny 4.11.0, not the real prover. [Appendix F](../../design/src/900-appendices.md#appendix-f-theorems-and-proofs-vip-43) of the specification states the rules.

Text added to or revised in VIP-43 on main after this spec was migrated:

- **Clarified 2026-11-30: implementation status.** `theorem`, the proof audit and `vibe.proofDir` landed on 2026-11-25, and rules 4312 and 4313 on 2026-11-30, so every numbered rule, 4301 to 4319, has a check in the compiler or in `vibelang prove` and a `vip43-*` case. The stock-TypeScript projection of Appendix F is not implemented, and the sentences of Appendix F that no case cites yet stay listed in `docs/tools/vip43-pending.test.ts`. The VIP remains outside the alpha's core supported set.

These choices were made while implementing theorems, spec functions, proof blocks and `vibelang prove`, under the pre-alpha standing approval. Will has not reviewed these choices.

- **Clarified 2026-11-10: the proof directory.** Until `vibe.proofDir` is implemented, `vibelang prove` writes its generated files to `proofs` in the selected config's directory, and refuses with `EK4316` a module that has a root outside that directory. `vibe.proofDir` is implemented since 2026-11-25.
- **Clarified 2026-11-30: rule 4301 prints as `EK4302`.** `EK4301` names an interim rule that accepted programs still receive, so the compiler reports a theorem or spec function below a module's top level as `EK4302` until that rule is renumbered.
- **Clarified 2026-12-01: which command reports rules 4312 and 4313.** `vibelang prove` checks them in step 1, before it lowers anything. The compiler and the language server do not report them yet: a function with a proof block compiled before these rules had a check, and turning the rules on in the ordinary compile would reject code that compiles today, which is not decided.
- **Clarified 2026-11-30: where rules 4312 and 4313 report.** `vibelang prove` checks verified code from the module that declares the root. A construct in that module is reported at the construct. A construct in another module that the root reaches is reported at the reference in the root's module, with the construct as related information, so a module without a root gets no proof diagnostics.
- **Clarified 2026-11-30: one report where two rules meet.** In a proof context rules 4305 and 4311 own the statement and expression forms, so rule 4313 reports only calls, names and types there, and `==` in a verification expression stays rule 4311. A `null` operand is reported as `null` (4311 or 4313), not also as a comparison (4312). A VibeLang form is reported once for each source line.
