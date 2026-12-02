# TC39 `throw` expressions

- **Plugin:** `effect`
- **Feature:** TC39 `throw` expressions
- **Lowered via:** contentMapper
- **Status:** Active
- **Origin:** migrated from VIP-41

## Specification

The normative reference is the [vendored TC39 throw-expressions specification](tc39-throw-expressions/README.md), pinned to `tc39/proposal-throw-expressions` commit `78b887751db4e380870a0a6bfc47319c50aa1404` (2024-01-19). As with [`do` expressions](effect-blocks-and-do.md), VibeLang adopts the proposal text verbatim for grammar, precedence, invalid-punctuator lookahead, and expression-statement restrictions (imported into Appendix A).

### Grammar, precedence, and diagnostics

- A `throw` expression takes a unary operand and is itself a unary expression.
- Parenthesize compound operands: `x ?? throw (a + b)`.
- Parenthesize the `throw` expression before another operator: `(throw e) + b`.
- A following comma is forbidden by the proposal's lookahead restriction: write `f((throw e), b)` or `[a, throw e]`.
- The lookahead restriction is lexical: `in`, `instanceof`, and TypeScript's `as` and `satisfies` are absent from the invalid-punctuator list and retain their ordinary grammar.
- A statement starting with `throw` remains a `throw` statement, with a full expression operand and its `[no LineTerminator here]` restriction. An expression-position `throw` has no such line-terminator restriction; standard ECMAScript automatic semicolon insertion still applies.
- Both `throw` expressions and `do { throw (operand); }` blocks are supported.
- **`EK1010`:** Identifies a `throw`-expression lookahead violation as an error. Parenthesize the whole `throw` expression to separate it from a following comma or other forbidden punctuator. Native ECMAScript syntax restrictions keep their existing diagnostics.

### Placement and `match`-arm rules

- Whether throwing is permitted at all is governed by [`throw` and calls that may throw](throw.md) (`EK0401`), not by expression grammar. In effect code, a `throw` expression fails the Effect identically to the corresponding `throw` statement. Grammar acceptance never grants permission to throw from a plain function or from eager parameter initialization.
- In [`match`](../match/match.md), a direct match-arm body has its own `"throw" Expression` production (`default: throw a + b;` throws the full operand, like a `throw` statement). A `throw` expression nested within a match arm follows the TC39 unary expression rules above.
