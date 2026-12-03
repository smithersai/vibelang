# Configuration (`vibe.config.json`, `tsconfig.json`, `jsconfig.json`)

- **Plugin:** `tooling`
- **Feature:** Configuration (`vibe.config.json`, `tsconfig.json`, `jsconfig.json`)
- **Lowered via:** compiler / plugin host config
- **Status:** Active
- **Origin:** migrated from VIP-30

## Overview

VibeLang accepts `vibe.config.json`, `tsconfig.json`, and `jsconfig.json`, with `vibe.config.json` acting as a strict superset of `tsconfig.json`. All VibeLang-specific settings live under a top-level `"vibe"` key so stock `tsc` (which rejects unknown `compilerOptions` with `TS5023` but ignores unknown top-level keys) continues to work unmodified. The plugin host, `tsgo` content-mapper pipeline, language server, formatter, and runtime loaders all read the same resolved `"vibe"` section.

```jsonc
// tsconfig.json or jsconfig.json
{ "compilerOptions": { "strict": true }, "vibe": { "effectGlobals": false } }

// vibe.config.json: a strict superset of tsconfig.json
{ "extends": "./tsconfig.base.json", "compilerOptions": { … }, "vibe": { … } }
```

## Specification

### File Discovery and Superset Semantics

- **Precedence.** In any directory, VibeLang reads the first config file that exists: `vibe.config.json`, then `tsconfig.json`, then `jsconfig.json`.
- **Superset.** Every `tsconfig.json` field is accepted in `vibe.config.json`, including `extends`, subject only to the source module classification rule below. The added top-level section is `"vibe"`.

### Source Module Classification

`moduleDetection` keeps its ordinary TypeScript meaning for `.ts` and `.js`. As a deliberate exception, every source `.vibe` file is classified as an external module before binding and checking; none of its top-level bindings enter the shared global script scope. Written imports and exports, required prelude imports, and the `effectGlobals`/`effectModules` switches cannot change this classification. Emitted JavaScript and declaration sidecars retain an effective module marker when needed. Ordinary TypeScript module emission and host rules, including incompatible-option diagnostics, still apply ([top-level and `main`](../effect/top-level-and-main.md)).

### The `"vibe"` Section

| Key | Type | Meaning |
| --- | --- | --- |
| `vibe.effectGlobals` | `boolean` | Controls automatic Effect function globals in scope ([Effect globals](../effect/effect-globals.md)). |
| `vibe.effectModules` | `boolean` | Controls automatic Effect modules in scope ([Effect modules in scope](../effect/effect-modules-in-scope.md)). |
| `vibe.severities` | `Record<string, "error" \| "warning" \| "suggestion" \| "off">` | Overrides diagnostic severities by printed `EKxxxx` code. |
| `vibe.sidecarDir` | `string` | Optional directory for compatibility `.d.vibe.ts`/`.d.vibex.ts` sidecars ([declaration output](declaration-output.md)). |
| `vibe.experimental` | `string[]` | Opt-in list of experimental feature names (currently `"builtins"`). |

### `vibe.severities`

- Maps a diagnostic's printed `EKxxxx` code to `"error"`, `"warning"`, `"suggestion"`, or `"off"`.
- Only configurable warning codes (and imported Effect lint `EK38xx` codes; see [Effect type-aware lint](effect-lint.md)) may appear. VibeLang errors cannot be set to `"off"` ([compiler and tooling](compiler-and-tooling.md)); specifying a non-configurable error code or an unknown code is a config error (`EK3006`).
- Interim `EK92xx` codes are not configurable through `vibe.severities`, even when printed as warnings; specifying one reports `EK3006`.
- A non-object `vibe.severities` container reports `EK3007`.

### `extends` Merging and Error Recovery

- `extends` merges the `"vibe"` section key by key, mirroring how `tsconfig.json` merges `compilerOptions`: child keys win and missing keys come from the base.
- **`severities` merging and recovery.** Merge `extends` entries by code before validating them. An invalid code or invalid severity value reports `EK3006` and is ignored as an override, while unrelated valid entries and options remain effective. An invalid child entry does not restore the displaced base entry for that code: lower-precedence Effect language-service configuration (where applicable) and then the default applies. Configuration errors keep their normal exit and emit consequences.
- **`sidecarDir` inheritance.** An absent effective entry keeps compatibility declarations beside their sources. A relative path resolves against the declaring config's directory; a leading `${configDir}` resolves against the selected project's directory. A present child value, including `""` (which names the declaring config's directory), overrides inheritance. Non-string values report `EK3007`. The setting controls compatibility sidecars only; native `declarationDir` and `outDir` remain independent.
- **`experimental` inheritance.** A child's `vibe.experimental` array replaces its base's array. A non-array value or an unknown feature name reports `EK3007`.

### Experimental Feature Opt-In (`vibe.experimental`)

Features built from experimental built-in proposals compile only when the project's effective config opts into their feature name in `vibe.experimental`.

- **Feature name `"builtins"`.** Enables both:
  1. `task` and `workflow` declarations ([`task` and `workflow`](../durable/tasks-and-workflows.md));
  2. The experimental runtime modules `Experimental.Durable`, `Experimental.Human`, `Experimental.Eval`, `Experimental.Scorer`, `Experimental.Memory`, `Experimental.Fuzz`, `Experimental.FuzzSimulation`, `Experimental.Test`, and `Experimental.Patterns`, whether accessed through the `Experimental` namespace or imported from `vibelang-runtime/experimental`.
- **Core `Experimental` modules need no opt-in.** Platform modules under `Experimental` ([platform stdlib](../effect/platform-stdlib.md))—such as `Experimental.FileSystem`, `Experimental.Process`, `Experimental.Crypto`, and `Experimental.Encoding`—are core and do not require `"builtins"`.
- **Diagnostics and parsing.** Without the opt-in, a file's first gated use reports error `EK3013` once per file (naming the feature and opt-in), and durable checks do not run. `task` and `workflow` remain ordinary identifiers where valid, and parsing does not depend on `vibe.experimental`, so the formatter and language server always read the same syntax tree.
- **What counts as a gated use.** Gating follows what a reference resolves to, not how it is spelled. In a `.vibe` or `.vibex` file, a gated use includes:
  - any value or type reference, literal-key element access, or destructured property resolving to one of the gated modules (via prelude `Experimental`, an alias of it, the `Experimental` export of `vibelang-runtime`, `vibelang-runtime/experimental`, or any re-export);
  - any `import`, re-export, `export *`, dynamic `import()`, or `import()` type whose specifier is a literal subpath of a gated module, or `export *` from `vibelang-runtime/experimental`;
  - the lowered runtime helpers `$task`, `$workflow`, and `$handoff`.
- **Outside the gate.** Unresolved targets (such as `(globalThis as any).Experimental` or a computed `import()` specifier), `.ts` files, and dependencies are not gated.

### Legacy Configuration Migration and Retired Options

- **Legacy severity maps (`EK3009`).** Both root `vibelang.diagnostics` and `compilerOptions.vibelang.diagnostics` are recognized in all three config files and their extended configs. Supported legacy settings (`"error"`, `"warning"`, `"off"`) continue to apply until migrated. Missing legacy sections inherit; an explicit child legacy section replaces the entire inherited legacy section, including when empty or `null`. Modern `vibe.severities` entries still merge by code, and an effective modern entry for the same diagnostic or its explicitly mapped port wins. Numeric code reuse does not map a legacy rule to a release error, and release-only codes are rejected by the legacy validator. Each legacy map reports warning `EK3009`; setting `EK3009` to `"off"` suppresses only that warning. Historical legacy maps retain their existing behavior for interim codes.
- **Retired `declarationImportStyle` (`EK3011`).** There is no `declarationImportStyle` setting. Both historical paths—root `vibelang.declarationImportStyle` and `compilerOptions.vibelang.declarationImportStyle`—are ignored with nonfatal deprecation warning `EK3011` for every value, including invalid values. TypeScript's source spelling and native compiler options govern declaration emit ([declaration output](declaration-output.md)).

## Prior Art

`ts-node`'s top-level `"ts-node"` key in `tsconfig.json`; `deno.json`; VS Code's `jsconfig.json`.
