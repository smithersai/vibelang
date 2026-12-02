# Inline `module` declarations (early denial)

- **Plugin:** `archived`
- **Feature:** Inline `module` declarations (early denial)
- **Lowered via:** N/A (superseded by `syntax/module-declarations.md`)
- **Status:** Archived (Superseded)
- **Origin:** migrated from VIP-25

## Outcome

This early denial is **superseded** by active [inline `module` declarations](../syntax/module-declarations.md).

## Historical Context

- **What was proposed.** Using TC39 stage-2 module-declaration syntax (`module text { export function clean(v: string): string { … } }`) as an inline plain-TypeScript escape hatch inside a `.vibe` file.
- **Why it was initially denied.** Under the initial rules, plain and `async` functions in `.vibe` retained TypeScript's exact semantics for `throw`, `try`/`catch`, `await`, and `async`, so no inline escape hatch appeared necessary.
- **Why it was superseded.** Once synchronous `throw` in `.vibe` became a compile error ([`throw` and `@throws`](../effect/throw.md)), code that legitimately throws needed either a separate `.ts` file or an inline TypeScript block. [Inline `module` declarations](../syntax/module-declarations.md) was subsequently accepted and replaced this denial.
