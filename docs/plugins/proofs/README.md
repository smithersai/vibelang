# `proofs` plugin

Provides erased formal verification syntax (`theorem`, `spec function`, and `proof { }` blocks) for plain VibeLang functions, verified via the supplemental `vibelang prove` command backed by LemmaScript and Dafny.

## Surface syntax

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

## Lowering target

- **Normal compilation (`contentMappers`):** Completely erases `theorem`, `spec function`, and `proof { }` blocks (including proof-only imports), emitting zero runtime JavaScript or declarations.
- **Verification (`vibelang prove`):** Lowers verified modules into LemmaScript-annotated TypeScript (`//@ verify`, `//@ requires`, `//@ ensures`, `//@ invariant`, `//@ decreases`) and checks them via `lsc regen --backend=dafny` (Dafny 4.11.0).

## Specifications

- [`theorem`, `spec`, and `proof { }` verification](theorems.md) — syntax, proof statement typing, verified integer subset, LemmaScript lowering, trust boundary, and diagnostics (`EK43xx`).
