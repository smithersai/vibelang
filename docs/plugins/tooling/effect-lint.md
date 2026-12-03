# Built-in Effect type-aware lint

- **Plugin:** `tooling`
- **Feature:** Built-in Effect type-aware lint
- **Lowered via:** `checkFile`/`queryType` analyzer
- **Status:** Active
- **Origin:** migrated from VIP-38

## Overview

Effect's type-aware lint rules (`effecttsgo/*`) run directly inside the VibeLang toolchain via the `checkFile` + `queryType` analyzer seam of the `tsgo` content-mapper pipeline. Because VibeLang translates `.vibe` and `.vibex` sources into TypeScript inside the same `tsgo` checking pass, the rules apply uniformly to selected `.ts` and `.vibe` inputs while preserving upstream rule/file eligibility and declaration/library exclusions. VibeLang-specific language checks remain confined to VibeLang sources.

## Specification

### Execution Surfaces and `vibelang lint`

- **Unified surfaces.** Imported Effect lint rules run everywhere VibeLang reports diagnostics: the CLI compiler, the language server, and the standalone `vibelang lint` command for CI.
- **Single configuration.** A repository's existing `@effect/language-service` configuration selects and configures the rules so existing lint scripts cover `.vibe` the same way they cover `.ts`.
- **`vibelang lint` CLI.** Accepts the compiler's project and file options (`-p`/`--project` and file paths) and no extra flags. It activates, selects, and configures imported rules identically to the compiler for the same project and files, emits no files, exits non-zero only on errors, and exits `0` for warnings or suggestions alone. Compiler-only `*InTscExitCode` options do not apply to `vibelang lint`.
- **Analysis-only tools.** External tools that only inspect code graphs (such as cycle checkers like `madge` and dependency analyzers) may run on VibeLang's compiled JavaScript output; formatters must read `.vibe` directly ([compiler and tooling](compiler-and-tooling.md)).

### Upstream Pin and Stable `EK38xx` Code Allocation

- **Upstream pin.** Imported rules are pinned to `@effect/tsgo@0.57.0` (`UPSTREAM` tag `@effect/tsgo@0.57.0`, commit `999942fa41462eb46dfcb2d718e7671db8e14156`). `sync.sh <tag>` is the only update path; Effect version bumps ([Effect version pin](../effect/effect-version.md)) run it and regenerate the `EK38xx` table while keeping every previously assigned code intact.
- **Stable code table.** The normative [`lint-codes.json`](https://github.com/smithersai/vibelang/blob/main/docs/design/inventory/lint-codes.json) maps each `effecttsgo/*` rule to a stable `EK38xx` code:
  - `EK3801` is reserved for `floatingEffect`.
  - All other initial rule names are allocated in ascending ASCII order starting from ordinal `2`.
  - Future rule names append in sorted order after the highest reserved ordinal; removed rule names retain their slots.
  - Codes use the `EK38` prefix plus a decimal ordinal padded to at least two digits: `EK38100` follows `EK3899`, leaving `EK39xx` free for `.vibex`. Configuration matches whole codes against the generated table.
- **Severity resolution.** Effective severity resolves in precedence order:
  1. `vibe.severities` ([configuration](config-files.md));
  2. the repository's `@effect/language-service` plugin configuration;
  3. the pinned rule's default.
  Every `EK38xx` code may be configured to any severity, including `"off"`.

### Plugin Activation and `EK3012` Migration

- **Native plugin activation.** Across compiler builds, the language server, and `vibelang lint`, a resolved `compilerOptions.plugins` entry named `@effect/language-service` activates the imported rules. Inheritance, plugin options, native disable settings, and file eligibility follow pinned upstream behavior:
  - `diagnostics: false` or `diagnosticSeverity: null` disables imported diagnostics.
  - A `vibe.severities` entry never re-enables diagnostics that are disabled by plugin settings.
  - Once plugin diagnostics are enabled, `vibe.severities` overrides rule categories and may enable a default-off rule.
- **Pinned upstream defaults.**
  - `diagnostics: true`
  - `includeSuggestionsInTsc: true`
  - `ignoreEffectWarningsInTscExitCode: false`
  - `ignoreEffectErrorsInTscExitCode: false`
  - `ignoreEffectSuggestionsInTscExitCode: true`
  Severity overrides leave these host options unchanged.
- **Legacy severity-key shortcut (`EK3012`).** Until the legacy shortcut is retired, an assigned `EK38xx` key in `vibe.severities` (including `"off"`) in a config with no resolved `@effect/language-service` plugin entry still activates the full default plugin and reports migration warning `EK3012`. After retirement, an `EK38xx` key alone does not activate the plugin.
  - To migrate, add the plain default `@effect/language-service` entry to `compilerOptions.plugins` in the selected project's config while preserving inherited plugin entries, explicit disables, severities, JSONC comments, and unrelated settings. Add no per-rule suppression and no ignore flags; apart from clearing `EK3012`, diagnostic categories, inclusion, exit status, and emit behavior remain identical.

### Exit Status and `noEmitOnError` Policy

- VibeLang's own warnings never affect compiler exit status unless raised to `"error"` in `vibe.severities`.
- Imported Effect lint diagnostics retain the pinned native Effect TypeScript compiler's exit status and `noEmitOnError` policy under the same effective rule, category, inclusion, and ignore options: imported warnings affect both exit status and `noEmitOnError` by default.
- Standalone `vibelang lint` exits non-zero only on errors; warnings and suggestions alone exit `0`.

### Conformance Matrix

Conformance is verified with a real pinned rule witness such as `promiseInEffectSuccess` (`EK3897`, native `TS377108`) across:

1. No plugin and no `EK38xx` severity entry -> no imported diagnostics.
2. No plugin with an `EK38xx` severity entry -> default plugin diagnostics + `EK3012` before retirement; no imported diagnostics after retirement.
3. Explicit default `@effect/language-service` plugin -> reports the rule warning.
4. Native disable settings (`diagnostics: false` or `diagnosticSeverity: null`) combined with a `vibe.severities` override -> remains disabled.
5. Inherited configs, per-rule `"off"`, native suggestion/error/warning options, and matching diagnostics under standalone `vibelang lint` with and without the plugin and across migration.
