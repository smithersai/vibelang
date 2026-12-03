# Language naming (Vibe / VibeLang)

- **Plugin:** `tooling`
- **Feature:** Language naming (Vibe / VibeLang)
- **Lowered via:** CLI / branding / ecosystem
- **Status:** Active
- **Origin:** migrated from VIP-53

## Overview

The language uses **Vibe** following the **Go / Golang model**: user-facing prose, documentation, websites, editor display names, and primary CLI commands use **Vibe** (`vibe`, `vibe-format`), while technical identifiers and ecosystem packaging retain **`vibelang`** wherever stability, package discovery, or backward compatibility benefits. Existing file extensions (`.vibe`, `.vibex`), sidecars (`.d.vibe.ts`), directive (`// @vibe`), and config surfaces (`vibe.config.json`, `"vibe"`) already align with this model.

## Specification

### Naming Split (Go / Golang Model)

| Surface | Canonical spelling | Notes |
| --- | --- | --- |
| Prose, docs, site, READMEs, editor display names | **Vibe** | Refer to the language as Vibe in user-facing writing; "VibeLang" remains understood as the ecosystem/package name. |
| Primary CLI commands | `vibe`, `vibe-format` | Keep `vibelang` and `vibelang-format` (plus `vibelang-ast-grep`, `create-vibelang`) as aliases. |
| File extensions and sidecars | `.vibe`, `.vibex`, `.d.vibe.ts`, `.d.vibex.ts` | Unchanged. |
| In-file `.ts` directive | `// @vibe` | Unchanged ([VibeLang in `.ts` files](vibelang-in-ts-files.md)). |
| Config file, key, and sidecar dir | `vibe.config.json`, `"vibe"`, `.vibe/declarations` | Unchanged ([configuration](config-files.md)). |
| npm package names | `vibelang`, `vibelang-runtime`, `create-vibelang`, `vibelang-vite`, `vibelang-unplugin`, `vibelang-typescript`, `vibelang-ts-mapper`, platform packages (`@smthrs/cli-<os>-<cpu>`) | Retain `vibelang` for ecosystem and dependency stability. |
| Package subpaths | `vibelang/register`, `/eslint`, `/oxlint`, `/knip`, `/bun`, `/metro`, `/babel`, `/prettier` | Retain `vibelang/*` import paths. |
| GitHub repository & domain | `smithersai/vibelang`, `vibelang.sh` | Retained. |
| Environment variables | `VIBELANG_*` | Retained so existing scripts and CI configurations do not silently stop working. |
| Source directives | `// @vibelang-diagnostics`, `@vibelang trusted`, `@vibelang leakable` | Retained so existing suppression and trust annotations do not silently stop applying. |
| Retired migration config keys | `"vibelang"`, `compilerOptions.vibelang` | Must never be rewritten; required so legacy configs continue triggering `EK3009` / `EK3011` migration diagnostics ([configuration](config-files.md)). |
| Diagnostic and proposal prefixes | `EK` (`EKxxxx`), `VIP` (historical citations) | Retained as stable identifiers. |

### Compatibility Invariants

An empirical rename study (evaluating a full rename to another brand name and optional `.smts` extension) established the exact surfaces where naive renaming causes silent failures or excessive churn, motivating the Go/Golang split:

- **Silent breakage risks avoided.** Renaming `// @vibelang-diagnostics` causes suppressed warnings to silently return; renaming `VIBELANG_*` environment variables causes configuration to be silently ignored; rewriting retired `compilerOptions.vibelang` keys breaks legacy config migration (`EK3009` / `EK3011`); renaming `vibelang-runtime` breaks published packages (`TS2307`).
- **Extension churn avoided.** Renaming `.vibe` / `.vibex` / `.d.vibe.ts` multiplies file edits ~8x and file renames ~220x across downstream repositories, while breaking pinned toolchains and stock `tsc` consumers.
- **Editor and tool identity stability.** Keeping `vibelang` package IDs, dprint plugin keys, Prettier parser names, and runtime imports prevents duplicate editor language servers claiming `.vibe` files simultaneously.

## Prior Art

| Language / Tool | Naming model |
| --- | --- |
| Go / Golang | "Go" in prose, CLI (`go`), and extensions (`.go`); "golang" in ecosystem searches, domains, and package conventions. |
| BuckleScript to ReScript | Renamed packages and config (`bsconfig.json` -> `rescript.json`) over multiple major versions with deprecation warnings. |
| Rome to Biome | Kept legacy config compatibility (`rome.json` beside `biome.json`) across a major version transition. |
