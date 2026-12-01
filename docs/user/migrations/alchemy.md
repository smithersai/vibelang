# Migrating alchemy to VibeLang

Project: [smithersai/alchemy](https://github.com/smithersai/alchemy), a fork of
[alchemy-run/alchemy](https://github.com/alchemy-run/alchemy), an Effect TypeScript
infrastructure-as-code library with a CLI, a test runner and about 30 provider packages.
The fork branches from upstream `972f294ae0c7982a8ebcb551fadd07d29c9c0fca` (alchemy-run #2765).
The migration lives on the fork's `vibe-alpha` branch; the numbers below are for `811b4b8a`.

## What moved

`git ls-files` on `vibe-alpha`, counting `.d.ts` as neither:

| Source | Files | Lines |
| --- | ---: | ---: |
| `.vibe` / `.vibex` | 10,312 | 1,360,867 |
| TypeScript (`.ts`, `.tsx`) | 7,967 | 1,074,460 |

Every workspace package holds VibeLang modules except `node-utils`. The largest are `aws`
(6,870 files), `gcp` (1,533), `cloudflare` (551) and the core `alchemy` package: 164 `.vibe`
files (31,901 lines) beside 140 TypeScript files (22,221 lines, mostly the Ink/React CLI views,
`Plan.ts`, `Output.ts` and `Provider.ts`). The test runner `@alchemy.run/test` has 6 `.vibe` files
(2,970 lines) and 17 TypeScript files. Tests stayed TypeScript: the upstream test files differ from
upstream only in import paths (`.ts` to `.vibe`) and two added test cases.

## Toolchain

`vibe-alpha` installs VibeLang 0.0.15 from tarballs built in this repository at `e71b1f58`
(`scripts/release/make-packages.mjs --rehearsal`, one linux-x64 `go build`). Moving from the
fork's earlier 0.0.14 prerelease meant meeting two accepted rules: the pinned built-in throws tables
(#430, #433), under which `JSON.stringify`, `Redacted.value`, `encodeURIComponent`,
`String.repeat`, `Number.toFixed`, `Effect.runSync` and the `*Unsafe` accessors throw, and the
rejection of an empty requirement slot `A!E!` (TS17019). About 1,100 files changed across 14
commits. Calls in effect code die through `Effect.orDie(Effect.try(...))` with the thrown value,
as the throw inside the generator did. Plain code calls small module-block helpers whose `@throws`
says why the call cannot throw for its arguments (`alchemy/Util/JsonText`,
`alchemy/Util/UriText`, `reveal` in `alchemy/Util/Redaction`); each is the built-in it names, so
behavior is unchanged.

The migration found two compiler defects, both fixed here with the case
`mig-alchemy-ek4833-assertion-text`: EK4833 printed `write .` for an Effect type inside an
assertion, and suggested the invalid spelling `A!E!` for grouped return types.

## Type checking

Each project was checked alone (`vibelang -p <tsconfig> --noEmit`, exit 0) because a whole-tree
`vibelang -b` exceeds this machine's 12 GiB:

- every workspace package (`packages/*`, 33 projects), `scripts`, `stacks`,
  `packages/alchemy/tsconfig.test.json` and `packages/frontend-frameworks/tsconfig.test.json`;
- all 152 examples and `benchmark/container`. `website` does not: it needs inputs that
  `pnpm docs:gen` and `astro sync` generate (`src/generated/reference-redirects.json`).

## Tests that run on migrated code

| Suite | Command | Passed | Failed | What it checks |
| --- | --- | ---: | ---: | --- |
| `alchemy` | `cd packages/alchemy && bun alchemy-test` | 2,022 | 17 | plan/apply/destroy/drift engine (`plan`, `apply`, `drift`: 771 tests), outputs, diffing, state stores, RPC and streaming, local sidecars, auth and profiles, bundling, CLI commands and exit codes |
| `@alchemy.run/test` | `bun alchemy-test` in `packages/alchemy-test`, and `bun test` from the root for its four `bun:test` files | 34 | 13 | the test runner: lifecycle, retries, tags, interrupts, stage flags |
| `@alchemy.run/node-utils` | `bun test ./test` | 426 | 0 | Node host utilities |
| `@alchemy.run/pkg` | `bun test ./test` | 25 | 0 | preview-package registry, pack selection, publish |
| `@alchemy.run/gcp` | `bun test --preload vibelang/bun ./test` | 11 | 0 | GCP retained contracts |
| `@alchemy.run/cloudflare-runtime` | `vitest run` | 1,455 | 30 | the local Workers runtime: bindings, workerd config, Vite plugin |
| `@alchemy.run/frontend-frameworks` | `vitest run` | 498 | 3 | framework builds and deploy targets |

Every failure but two needs something this container lacks:

- `alchemy`: 14 compare ignore rules with `docker buildx`, and one expects `chmod 000` to deny a read,
  which root ignores (it passes as an unprivileged user). The two `LazyRolldown` tests expect an
  empty standard error, but `vibelang/bun` prints interim EK4810 warnings for upstream's deliberate
  Effect-type assertions, and interim codes cannot be configured.
- `@alchemy.run/test`: the 13 lifecycle tests import `node_modules/effect` at the repository root,
  which pnpm does not link; with that link they pass (20 of 20).
- `cloudflare-runtime`: 30 need Docker or a local browser. `frontend-frameworks`: 3 need a Next.js
  build, which refuses the pinned version (`SecurityFatalError`).
- `better-auth` (11 files) is not counted: its suite hung while collecting, before any test ran.
  The live suites (`integration-tests`, cloud-tagged tests) need cloud credentials and did not run.

## What remains

- The four CLI-view and engine TypeScript files above, the `.tsx` views and tool entry modules,
  which stayed TypeScript by design; no further modules were migrated in this pass.
- Upstream Effect-type assertions that VibeLang reports as interim EK4810 warnings.
- The fork's own migration-guard suite (`node --test .vibelang/*.test.mjs`): 178 pass, 10 fail; one
  asserts the 0.0.14 acceptance of unwrapped calls to owned TypeScript functions.

## Reproduce from a clean clone

```sh
git clone --branch vibe-alpha https://github.com/smithersai/alchemy && cd alchemy
git submodule update --init --depth 1 submodules/distilled
pnpm install --frozen-lockfile          # Node 24, Bun 1.4.4, pnpm 12.15.0
pnpm ensure:built
node_modules/.bin/vibelang -p packages/alchemy/tsconfig.json --noEmit
(cd packages/alchemy && bun alchemy-test)
```

The tarballs on `vibe-alpha` were built on linux-x64. Install on another platform needs its own
`vibelang-<platform>` tarball from `make-packages.mjs`.
