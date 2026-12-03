# Compile-time evaluation (RFP)

- **Plugin:** `tooling`
- **Feature:** Compile-time evaluation (RFP)
- **Lowered via:** RFP (not yet lowered)
- **Status:** Open RFP
- **Origin:** migrated from VIP-77

> **Open RFP:** This document is a problem statement inviting a concrete design. No candidate model is selected, and no compiler behavior changes until a concrete proposal is accepted.

## Problem Statement

VibeLang code should be able to ask the compiler to evaluate deterministic code at compile time, embed the result as a constant in the emitted program, and fail the build with a diagnostic on the offending source line whenever that code depends on a value only available at run time.

Languages built on VibeLang currently rely on narrow stand-ins in `lang-kit` outside the core compiler: token-level literal and statement rewriters that turn written forms into constants (such as `7 days` -> `604800n`), and three-valued rules evaluated over declared instances (where `False` is a compile error and `Unknown` emits a runtime guard). Neither stand-in executes VibeLang code or sees resolved types. This RFP seeks a unified compile-time evaluation model that covers these needs natively.

## Existing Rules to Reconcile

| Rule or mechanism | What to reconcile |
| --- | --- |
| [Runtime guarantees](runtime-guarantees.md): every construct is exact sugar for Effect TypeScript | A compile-time result becomes a constant in output; the equivalence guarantee needs a clear TypeScript twin (the constant itself or the runtime computation). |
| [Platform stdlib](../effect/platform-stdlib.md): host access goes through Effect services | Compile-time code runs on the build host; which services (if any) are allowed—files, env, clock—determines build reproducibility. |
| [Theorems and `spec function`](../proofs/theorems.md): `vibelang prove` | `spec function` marks plain functions reasoned about statically without execution; compile-time evaluation and proof checking should agree on what counts as a pure, terminating function. |
| [Platform-specific code model](consistent-platform-code.md): build-time platform selection | Selecting a platform implementation at build time overlaps with compile-time evaluation; both models must not decide it twice. |
| [Custom loaders](custom-loaders.md): build-time file loading | Loaders also execute code during compilation; both need aligned rules for execution permission, caching, and dependency (`inputs`) tracking. |
| [Declaration output](declaration-output.md): `.d.ts` emission | Compile-time constants need well-defined (and potentially literal) types in emitted declarations. |
| [Eval files](eval-declarations.md): `*.eval.vibe` / `vibe eval` | Evaluation suites for probabilistic/agentic targets already use the name `eval`; compile-time evaluation needs an unambiguous name. |

## Motivating Case

`eth-lang`, a language for Ethereum programs built on VibeLang, writes amounts, durations, and checksummed addresses as literals:

```eth
const fee = 1.5 ether + 30 gwei
const week = 7 days
const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

Its preprocessor lowers them before the VibeLang compiler sees the file:

```ts
const fee = 1500000000000000000n + 30000000000n
const week = 604800n
const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
```

Exact fractions (`1.5 ether`) succeed; inexact fractions (`1.5 days`, which is not a whole number of seconds) report an error on that line. Addresses are checked against their EIP-55 Keccak-256 checksum, failing on mismatch. Inside an action, `require amount > 0n else "amount must be positive"` lowers on the same line to `if (!(amount > 0n)) throw new __eth.RequireFailed({ ... })`.

`lang-kit` generalizes these patterns into three stand-ins outside the compiler:

- **Literal rewriters.** `unit` rules scale numbers by powers of ten or multipliers and reject unrepresentable fractions; `match` rules transform pattern-matched tokens via an optional hook (such as a checksum validator). They run in host code, form bodies, and template `${ }` holes, never inside strings, comments, or regexes.
- **Statement rewriters.** A line beginning with a configured keyword (such as `require`) inside a body is replaced by a same-line template.
- **Three-valued rules over declared instances.** Declarative invariants (such as "an object implementing a contract is keyed by address") evaluate over known literals, followed references, absent fields, or `Unknown` (code islands, external references, loader results). `True` emits nothing, `False` emits a compile error on the offending token, and `Unknown` emits a runtime guard (or a compile error under `--strict-rules`).

## Limitations of External Stand-Ins

- **Cannot evaluate VibeLang code.** Rewriters only consult static tables (`7 days` works, while `days(7)` or a user helper remains a runtime call).
- **Blind to types.** Token rewriting runs before type checking, so it cannot fold type-dependent expressions or verify context compatibility (`604800n` is emitted as `bigint` even where `number` is expected).
- **Cannot inspect computed values.** Any operand coming from expressions, imports, or loaders falls back to `Unknown`.
- **Coarse diagnostic positions.** A rewritten literal maps back as a single whole token, so downstream errors point at the entire literal rather than a sub-part.
- **Tooling skew.** The language server, formatter, and bundler plugins only observe rewritten forms if the kit's lowering runs ahead of them.
- **Not reusable in plain Vibe.** Plain `.vibe` projects without a `.lang` wrapper cannot use them.

## Requirements to Evaluate

1. **Deterministic.** The same source and compiler version produce the same constants on every machine.
2. **Bounded.** Non-terminating evaluation or dependence on a runtime value reports a diagnostic on the source line rather than hanging or crashing the compiler.
3. **Typed.** Evaluated results preserve the exact type the expression would have at runtime, reflected cleanly in emitted `.d.ts` declarations.
4. **Explicit.** Readers can tell directly from source which expressions execute at compile time.
5. **Runtime equivalence.** Compile-time evaluation yields the same value as runtime evaluation, or fails the build.
6. **Subsumes the stand-ins.** Unit literals, checked literals, and rules over declared values can be expressed natively without external token rewriters.

## Candidate Models (None Decided)

1. **A `comptime(expr)` intrinsic.** Evaluates pure plain-function expressions at compile time and rejects anything effectful.
2. **Constant folding of `spec function` calls.** Calls to functions already marked pure by [theorems](../proofs/theorems.md) with literal arguments are folded and emitted as constants.
3. **Compile-time Effects with a restricted layer.** Executes a compile-time `Effect` against a sandboxed build layer (no network, declared files only), enabling compile-time schema/ABI loading with ordinary Effect code.
4. **No general evaluation; typed literals only.** Add typed literal suffixes and checked literal types while leaving all general computation at runtime.

## Open Questions

- Which model (or combination) satisfies all six requirements?
- Does compile-time evaluation execute identically in the CLI compiler, language server, and bundler plugins, and on which JS runtime?
- If compile-time functions may read files, are those files tracked via the same `inputs` contract as [custom loaders](custom-loaders.md)?
- How are diagnostics from evaluated code coded and mapped to source spans?
- Do rules over declared instances belong in the core language or remain a library / `lang-kit` concern?

## Scope of Change

No compiler behavior changes while this RFP is open. Accepting a concrete proposal will select the evaluation model, assign diagnostic codes, and update [runtime guarantees](runtime-guarantees.md) and related specifications together.
