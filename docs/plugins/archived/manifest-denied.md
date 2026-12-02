# Declaration manifest (`vibelang.manifest.json`)

- **Plugin:** `archived`
- **Feature:** Declaration manifest (`vibelang.manifest.json`)
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-36

## Outcome

Denied. VibeLang emits no separate `vibelang.manifest.json` trust manifest. Standard `@throws` JSDoc tags (including `@throws {never}`) in `.d.ts` and `.d.vibe.ts` declarations already carry throw contracts uniformly for both VibeLang and TypeScript exports ([declaration output](../tooling/declaration-output.md), [`throw` and `@throws`](../effect/throw.md)).

## What Was Proposed

A generated manifest file listing which package exports were compiled from `.vibe`, allowing VibeLang consumers to trust those exports' failure contracts while treating uncertified TypeScript exports as potentially throwing.

## Why It Was Denied

- **Redundant with `@throws` in `.d.ts`.** Emitting `@throws {never}` on non-effectful VibeLang exports and treating unannotated TypeScript functions as throwing `unknown` conveys the exact throw contract inside standard declaration files with no sideband metadata format.
- **Fragile certification model.** Trying to certify module exports in a manifest repeatedly ran into bypasses (such as mutating or rebinding an exported alias across module boundaries).
