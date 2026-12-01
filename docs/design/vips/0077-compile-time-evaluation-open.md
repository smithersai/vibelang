# VIP-77: Compile-time evaluation (RFP)

**Status:** RFP (request for proposal), 2026-11-30. Recorded as a problem statement inviting a concrete design; no candidate model is selected, the number 77 is provisional until the maintainers confirm it, and this VIP changes no compiler behavior until a concrete proposal is accepted.

**One sentence.** VibeLang code can ask the compiler to evaluate deterministic code while it compiles, use the result as a constant in the emitted program, and fail the build with a diagnostic on the source line when that code needs a value that only exists at run time.

**One paragraph.** The [proposals page](../../../site/src/pages/proposals.mdx#compile-time-evaluation) lists compile-time evaluation as an idea of the earlier design (a `comptime(...)` intrinsic) with no VIP. Languages built on VibeLang need it now, and get two narrow stand-ins from the language kit (private, unpublished packages being developed in this repository), outside the compiler: literal and statement rewriters that turn written tokens into constants (`7 days` into `604800n`), and rules evaluated three-valued over the declarations of a language file, where False is a compile error and Unknown becomes a run-time guard. Neither stand-in runs VibeLang code: rewriters apply fixed tables, and rules are data over written values. This RFP asks for one model that would let the language decide such things itself, and records what the stand-ins cannot do.

## Existing rules to reconcile

| Rule or mechanism | What to reconcile |
| --- | --- |
| [VIP-31](0031-runtime-guarantees.md): every construct is exact sugar for the Effect TypeScript its VIP shows | A compile-time result is a constant in the output. The guarantee needs a TypeScript twin for it: the constant itself, or the code that computes it at run time. |
| [VIP-33](0033-platform-stdlib.md): host access goes through Effect services | Code evaluated by the compiler runs on the build machine. Whether it may read files, the environment or the clock, and through which services, decides whether a build is reproducible. |
| [VIP-43](0043-theorems.md): `spec function` and `vibelang prove` | A `spec function` is a plain function the prover reasons about at build time without running it. Compile-time evaluation runs code. The two should agree on what counts as a pure, terminating plain function. |
| [VIP-54](0054-consistent-platform-code-open.md): choosing platform code at build time | Selecting a platform implementation during the build is one use of compile-time evaluation. A comptime model and a platform model should not decide it twice. |
| [VIP-76](0076-custom-loaders-open.md): custom loaders | A loader also runs code during compilation, on whole files. Both need the same rules on execution, caching and dependencies. |
| [VIP-27](0027-declaration-output.md): declaration output | A constant computed at compile time needs a type, and possibly a literal type, in the emitted `.d.ts`. |
| [VIP-59](0059-eval-declarations.md): `*.eval.vibe` suites | Those are evaluation suites for models, run by `vibe eval`. The two features need names a reader cannot confuse. |

## The case that exposed it

eth-lang, a language for Ethereum programs built on VibeLang, writes amounts, durations and addresses as literals:

```eth
const fee = 1.5 ether + 30 gwei
const week = 7 days
const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

Its compiler turns them into constants before the VibeLang compiler sees the file:

```text
const fee = 1500000000000000000n + 30000000000n
const week = 604800n
const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
```

`1.5 ether` is exact, so it is allowed; `1.5 days` is not a whole number of seconds and is an error on its line. The address is checked against its EIP-55 checksum, which needs Keccak-256, and a wrong checksum is an error. A `require amount > 0n else "amount must be positive"` line inside an action becomes `if (!(amount > 0n)) throw new __eth.RequireFailed({ ... })` on the same line.

The language kit generalizes this into three stand-ins. Its rule evaluator exists; its rewriters are specified and still being built:

- **Literal rewriters.** A `unit` rule scales a number by a power of ten or multiplies it, and rejects fractions it cannot represent. A `match` rule replaces a token matched by a pattern, after an optional hook (a checksum) accepts or normalizes it. Rewriters run in host code, in form bodies and in template `${ }` holes, never in strings, comments or regular expressions.
- **Statement rewriters.** A line that starts with a keyword (`require`) inside a body is replaced by a template on the same line.
- **Three-valued rules over declared instances.** A rule in the language's definition, such as "an object that implements a contract is keyed by address", is evaluated over the declarations of the program. Each path step is a known literal, a followed reference, an absent field or Unknown (a code island, a reference outside the program, a loader result). True emits nothing, False is an error on the offending token, and Unknown is counted and checked by a run-time guard (an error under the kit's `--strict-rules`).

## What the stand-ins cannot do

- **Evaluate VibeLang code.** A rewriter cannot call a function the program defines. `7 days` works because `days` is a fixed table in the language definition; `days(7)`, or a constant computed by a helper, stays a run-time call.
- **See types.** Rewriters work on tokens before type checking. They cannot fold a value whose meaning depends on a type, and they cannot check that the replacement fits its context: `604800n` is a `bigint` even where a `number` is expected, and only the compiler's later type error says so.
- **Decide values computed at run time.** A rule whose operand comes from code, an import or a loader is Unknown, not checked. A rule is only as strong as what the program writes literally.
- **Report at the right place inside generated text.** A rewritten literal maps back as a whole token, so a later compiler error inside it points at the literal, not at a part of it.
- **Stay consistent across tools.** The rewriters run in the kit; the language server, the formatter and the bundler plugins see the result only if the kit's lowering runs in front of them.
- **Be shared.** Each language defines its own tables and rules. A VibeLang program with no language on top cannot use any of it.

## Requirements to evaluate

These are goals for the proposed model, not changes to the accepted language.

- **Deterministic.** The same source and the same compiler give the same constants, on any machine.
- **Bounded.** Evaluation that does not finish within a limit, or that needs a run-time value, is a diagnostic on the source line, not a hang or a crash of the compiler.
- **Typed.** The result has the type the expression would have at run time, and the emitted declaration shows it.
- **Explicit.** A reader can tell from the source which code runs at compile time.
- **Same meaning as at run time.** Evaluating at compile time gives the value the same code would give at run time, or the build fails.
- **Covers the stand-ins.** Unit literals, checked literals and rules over declared values can be written with it, so that a language built on VibeLang needs no token rewriter for them.

## Candidate models (to design and compare; none decided)

1. **A `comptime(expr)` intrinsic.** As in the earlier design: an expression of plain functions evaluated by the compiler, failing on anything effectful.
2. **Constant folding of `spec function` calls.** A call to a function VIP-43 already treats as pure, with literal arguments, is evaluated and emitted as its value.
3. **Effects with a build-time layer.** A compile-time Effect runs with a restricted layer (no network, declared files only), so that reading a schema or an ABI at build time is an ordinary Effect program.
4. **No evaluation; better literals.** The language gains typed literal suffixes and checked literal types only, and everything else stays at run time.

## Open questions

- Which model, or which combination, meets all six requirements?
- Does compile-time evaluation run in the native compiler, in the language server and in the bundler plugins alike, and with which runtime?
- Can a compile-time function read files, and if so, are those files tracked like a loader's `inputs` (VIP-76)?
- How are diagnostics from evaluated code coded and positioned?
- Do rules over declared values belong in the language, or stay a library and kit concern?

## What this changes

Nothing until accepted. Acceptance would select a model, add its diagnostics and update VIP-31's guarantee and the affected specification chapters together. Until then the language kit keeps its literal and statement rewriters and its three-valued rules as stand-ins outside the compiler, and this draft neither accepts a model nor changes any existing rule.
