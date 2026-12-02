# Platform-specific code model (RFP)

- **Plugin:** `tooling`
- **Feature:** Platform-specific code model (RFP)
- **Lowered via:** RFP (not yet lowered)
- **Status:** Open RFP
- **Origin:** migrated from VIP-54

> **Open RFP:** This document is a problem statement inviting a concrete design proposal. No candidate model is selected, and no compiler behavior changes until a concrete proposal is accepted.

## Problem Statement

One consistent rule should decide every platform-specific form in Vibe code (`import.meta` members, platform globals, build-tool transforms, and host APIs), keep each host dependence explicit, and accept what TypeScript accepts for the platforms a project targets.

Today, platform access in VibeLang is governed by a series of incremental policies in [platform stdlib](../effect/platform-stdlib.md) covering banned globals, derivation from library declarations, static accesses through `globalThis`, bare `Worker`, `import.meta` members, platform members, and members of injected values. While an interim TypeScript-parity rule makes `import.meta` follow the program's `ImportMeta` declarations (for example in Vite projects), the overall policy remains a collection of separate exceptions rather than a single coherent model. None of the existing rules are superseded while this RFP remains open.

## Existing Rules to Reconcile

All seven platform-access policies in [platform stdlib](../effect/platform-stdlib.md) fall within this RFP's scope:

| Policy area | Existing behavior to reconsider |
| --- | --- |
| Banned host globals | Node and web host globals are compile errors; pure data utilities remain allowed. |
| Library-derived global checks | Restrictions follow the resolved symbol's library declarations (`lib.dom*`, `lib.webworker*`, `@types/node`) with a closed allowlist. |
| `globalThis` and `import()` | `globalThis` is restricted to statically named member access; computed imports and literal `data:`/`blob:` imports have separate rules. |
| Bare `Worker` | Bare `Worker` resolves to Effect's namespace; host `Worker` bindings remain restricted. |
| `import.meta` members | Initially limited to `import.meta.url`, later updated by an interim TypeScript-parity rule following `ImportMeta` declarations. |
| Platform member classification | Statically named members are classified by whether their resolved symbols reach the host. |
| Injected page/host values | Members reached through an injected value are distinguished from members reached through a host global. |

Unrelated standard-library guarantees in [platform stdlib](../effect/platform-stdlib.md) are outside this RFP.

## Motivating Case

```vibe
// A documentation site reads its Markdown pages at build time.
export const pages: Record<string, string> =
  import.meta.glob("../../factory/*.md", { query: "?raw", import: "default", eager: true })
```

Before the interim TypeScript-parity rule, this produced:

```text
error EK4402: Only import.meta.url is available in a .vibe file; use the Path or Config service
for host state, or move this import.meta use to a .ts file.
```

The TypeScript twin is accepted in any Vite project whose `ImportMeta` declarations include `glob`, and Vite replaces it with static imports at build time just as it handles `?raw` imports.

## Requirements to Evaluate

1. **One rule.** The same mechanism decides `import.meta.*`, `process`, `Buffer`, `window`, `Deno`, `Bun`, `Worker` bindings, `?raw` and other build-tool imports, and any future platform—with no per-member exceptions.
2. **Explicit.** A reader, reviewer, or agent can tell from the source or from one declared place which code depends on which platform or build tool.
3. **Accepting.** Code that TypeScript accepts for a platform the project declares is not a compile error in Vibe.
4. **TypeScript-first.** Use TypeScript's own mechanisms (types, `ImportMeta` and global augmentation, `tsconfig.json` `types` and `lib`) before inventing new syntax.
5. **Replaces, not adds.** On acceptance, the chosen model replaces all seven incremental platform-access policies above (including the interim `import.meta` rule) rather than stacking another exception on top.

## Candidate Models (None Decided)

1. **TypeScript's behavior.** Everything type-checks identically to TypeScript. Direct host access is reported as a lint finding ([Effect type-aware lint](effect-lint.md)) pointing to the corresponding Effect service, never as a compile error.
2. **Declared by types.** A platform form is valid exactly when the project's declared types provide it (`"types": ["vite/client"]`, `"types": ["node"]`, `"lib": ["dom"]`), making `tsconfig.json` / `vibe.config.json` the single explicit declaration site.
3. **Declared per module.** Each module explicitly declares its target platform (via an import attribute, directive, or `host` declaration), and only that module may use that platform's forms.
4. **Build time vs. run time.** Build-time transforms are accepted directly, while run-time host reads go through Effect services under one uniform classification rule.

## Open Questions

- Which model (or combination) satisfies all five requirements?
- How does an agent discover which platforms a project permits?
- What should emitted `.d.ts` declarations expose to plain `tsc` consumers?
- What is the migration path for existing code written under the current platform-access rules?

## Scope of Change

No compiler behavior changes while this RFP is open. Accepting a concrete proposal will supersede the incremental platform-access rules in [platform stdlib](../effect/platform-stdlib.md) and update the corresponding specification and lint rules together.
