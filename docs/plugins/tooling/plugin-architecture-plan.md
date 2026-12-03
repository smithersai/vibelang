# VibeLang plugin architecture: completion plan

Direction (ruled by Will, agy chat d357f765, 2026-12-01/02; spec copied to `docs/plugins/tooling/lang-dsl-spec.md`). Not open for re-decision:

1. VibeLang is a library on **stock TypeScript 7 (`microsoft/typescript-go`) + `patches/tsgo-contentmappers-ext.patch`** (directive, checkFile + queryType + projectFileNames + category/fixes, transformEmit). No VibeLang code in the TypeScript tree. The Go fork's VibeLang parser, checker hooks and `internal/vibelang*` packages are deleted at the end.
2. Every language feature lives in a **pack**, a language defined in the **`.lang` DSL**: `language`, `target` (never "uses"), `compose`, `bridge`, Volar-style `file`/`virtual`, `monad`, `form`, `rewrite`, `loader`, `ontology`, `rule` (severity + fix). Lowering IR: per-span feature flags, splice-only edits, hygienic names.
3. Packs: `effect` (effect fns/blocks, try/catch/throw, A!E!R, error, fork/join, try.*, for concurrent, for try, producers, interruption, prelude, Effect lint), `service` (service, provide), `schema`, `data`, `match`, `brand`, `durable` (Smithers: task/workflow, durable values, triggers), `proofs`, `agent`, `jsx`, `syntax` (`|>`, `module`). `vibelang` = `language vibelang { compose effect, service, schema, data, match, brand, durable, proofs, syntax }` plus `file` bindings for `.vibe`, `.vibex`, `// @vibe` `.ts`/`.tsx`.
4. `effect` is always explicit, like `async`. No receiver-type dot methods (`datamethods`); use module calls or `|>`.
5. Type-aware rules (throws tracking, workflow determinism, Effect lint, match missing cases, $gen/TS error rewriting) run in `checkFile`; `.d.ts` cleanup runs in `transformEmit`. No mid-check hooks.

## Runtime contract (all workers build against this)

- `.lang` text compiles to the existing JSON IR (`LanguageDefinition`, `packages/lang/index.d.mts`), extended with `target`, `compose`, `bridge`, `files`, `monads`, rule `severity`/`fix`, and `hooks: { lower?, check?, emit? }` module paths.
- A pack hook module (TypeScript, ESM) exports any of:
  - `lower(ctx: LowerContext): void`. It reads the parsed file (`ctx.source`, `ctx.ast` from the shared host parser) and records splice edits `ctx.edit.replace(start, end, text, features?)`, `ctx.edit.insert(at, text, features?)`, diagnostics `ctx.report(diag)`, supplemental virtual files `ctx.supplemental(name, text)`, and hygienic helper names `ctx.scope.fresh(name)` / prelude imports `ctx.prelude.use(module, name)`.
  - `check(ctx: CheckContext): CheckFileResult | Promise<…>`: the patch's checkFile inputs (`fileName`, `projectFileNames`, raw diagnostics in original coordinates) plus `ctx.queryType(...)`. It returns added or replaced diagnostics with `category` and `fixes`.
  - `emit(ctx: EmitContext): { text } | undefined` for the patch's transformEmit (`.js` and `.d.ts`).
- `lang-mapper` (package `vibelang-lang-mapper`, bin `vibelang-lang-mapper`) is the one contentMapper process. It loads the compiled composition, applies `file`/`virtual` bindings, runs the `target` DAG (each stage's spanmap composed back to the source), merges pack edits (collisions are compose-time errors), and answers `initialize`/`openProject`/`transform`/`closeProject` + `checkFile`/`transformEmit`.
- Parity oracle: the current Go mapper (`typescript/tsc/cmd/vibelang-mapper`, `packages/ts-mapper`). Golden projections for every `typescript/vibelang/cases/` input and the mapper test corpus are generated from it once (`artifacts/plugin-arch/goldens/`). The TS packs must match them byte for byte (text + segments + diagnostics) or record each accepted difference with a reason. Then the Go code is deleted.

## Work items

| id | owner branch | depends on | done when |
| --- | --- | --- | --- |
| A | plugin-arch (integration) | none | all committed plugin branches merged, Go tests green, spec + this plan in docs |
| B tsgo-lib | plugin-arch/tsgo-lib | A | the patch applies to pinned upstream typescript-go; `scripts/tsgo/build.sh` builds a stock+patch `tsgo`; the existing Go mapper drives it end to end through `.vibe`, `// @vibe` `.ts`, checkFile and transformEmit tests; goldens generated |
| C lang-dsl | plugin-arch/lang-dsl | A | `.lang` text parser → IR, all spec constructs, the 5 compose invariants with diagnostics, the tweet/eth fixtures and templates/lang converted from `language.ts` to `.lang`, and the kit suites green |
| D lang-mapper | plugin-arch/lang-mapper | A (contract above) | protocol process + DAG + spanmap chaining + feature flags + hygiene + host parser, tested with stub packs against patched tsgo |
| E packs | plugin-arch/pack-* | C, D | each pack ported from `internal/vibelangmapper` to `packs/<name>/<name>.lang` + hooks, golden parity |
| F analyzers | plugin-arch/analyzers | D, E | throws, determinism, Effect lint (incl. feat/effect-static-checks rules), and match diagnostics as checkFile hooks |
| G cutover | plugin-arch | E, F | CLI, vite, unplugin, LSP and runtime tests run on tsgo + lang-mapper; Go VibeLang code deleted; `sh scripts/e2e.sh` green |

Superseded, not merged: `feat/composable-vips` (Go-side pack gating) and `feat/seam-{directive,analyzer,emit}` (replaced by the unified patch). Their uncommitted work is committed to their own branches as an archive.
