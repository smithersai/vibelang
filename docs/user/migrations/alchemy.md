# Migrating alchemy to VibeLang

Project: [smithersai/alchemy](https://github.com/smithersai/alchemy), a fork of
[alchemy-run/alchemy](https://github.com/alchemy-run/alchemy), an Effect TypeScript
infrastructure-as-code library with a CLI, a test runner and about 30 provider packages.
The fork branches from upstream `972f294ae0c7982a8ebcb551fadd07d29c9c0fca` (alchemy-run #2765).
The migration lives on the fork's `vibe-alpha` branch. File counts and the suite table are for
`811b4b8a`; the green packages under "Reproduce" were rerun on `f672346f`, which adds the
`orDie` fix and its guard test below.

## What moved

`git ls-files` on `vibe-alpha`, counting `.d.ts` as neither:

| Source | Files | Lines |
| --- | ---: | ---: |
| `.vibe` / `.vibex` | 10,312 | 1,360,867 |
| TypeScript (`.ts`, `.tsx`) | 7,967 | 1,074,460 |

Every workspace package holds VibeLang modules except `node-utils`. The largest are `aws`
(6,870 files), `gcp` (1,533), `cloudflare` (551) and the core `alchemy` package: 164 `.vibe`
files (31,901 lines) beside 140 TypeScript source files (22,221 lines): 23 `.tsx` Ink/React CLI
views and 117 `.ts` modules, among them `Plan.ts`, `Output.ts`, `Provider.ts` and 32 files in `Util/`. The test runner `@alchemy.run/test` has 6 `.vibe` files
(2,970 lines) and 17 TypeScript files. Tests stayed TypeScript: the upstream test files differ from
upstream only in import paths (`.ts` to `.vibe`) and two added test cases.

## Toolchain

`vibe-alpha` installs VibeLang 0.0.15 from tarballs built in this repository (`e71b1f58` for
`811b4b8a`; `8fc9db12`, the same compiler, for `f672346f`)
(`scripts/release/make-packages.mjs --rehearsal`, one linux-x64 `go build`). Moving from the
fork's earlier 0.0.14 prerelease meant meeting two accepted rules: the pinned built-in throws tables
(#430, #433), under which `JSON.stringify`, `Redacted.value`, `encodeURIComponent`,
`String.repeat`, `Number.toFixed`, `Effect.runSync` and the `*Unsafe` accessors throw, and the
rejection of an empty requirement slot `A!E!` (TS17019). About 1,100 files changed across 14
commits. Calls in effect code die through `Effect.orDie(Effect.try({ try: () => …, catch: (e) => e }))`:
all 9,710 such sites in `.vibe` sources catch with an identity function, so each dies with the
thrown value itself, as the throw inside the generator did. Ten sites in `cloudflare` had used the
thunk overload `Effect.orDie(Effect.try(() => …))`, which dies with an `UnknownError` wrapping the
thrown value instead; fork commit `e353bdd0` gives them the object form. The fork's
`.vibelang/ordie-defect-identity.property.test.mjs` fails on any thunk-form site and checks, with
fast-check (seed 20261201, 200 runs), that the object form dies with the identical value.
Plain code calls small module-block helpers whose `@throws`
says why the call cannot throw for its arguments (`alchemy/Util/JsonText`,
`alchemy/Util/UriText`, `reveal` in `alchemy/Util/Redaction`); each is the built-in it names, so
behavior is unchanged.

The migration found two compiler defects in EK4833, fixed here: it printed `write .` for an
Effect type inside an assertion, and suggested the invalid spelling `A!E!` (TS17019) for a grouped
body return type. The cases `mig-alchemy-ek4833-assertion-text` and
`mig-alchemy-ek4833-grouped-requirement.fail` pin both; the second shows that the suggested
`(A)!E` rejects a body that needs a service exactly as `Effect.Effect<A, E>` does, because an
omitted slot is `never` (VIP-3). The Go fuzz target `FuzzEk4833RepairSpelling` writes
`Effect.Effect<A[, E[, R]]>` in five positions, substitutes the suggested spelling back and
requires the same errors.

## Type checking

Each project was checked alone (`vibelang -p <tsconfig> --noEmit`, exit 0) because a whole-tree
`vibelang -b` exceeds this machine's 12 GiB:

- every workspace package (`packages/*`, 33 projects), `scripts`, `stacks`,
  `packages/alchemy/tsconfig.test.json` and `packages/frontend-frameworks/tsconfig.test.json`;
- all 152 examples and `benchmark/container`. `website` does not: it needs inputs that
  `pnpm docs:gen` and `astro sync` generate (`src/generated/reference-redirects.json`).

## Tests that run on migrated code

Measured at `811b4b8a`. Each suite imports migrated modules: `pkg` through `src/Registry.ts`, which
imports `Registry/Bindings.vibe`; `gcp` imports `src/IamPolicy.vibe` directly.

| Suite | Command | Passed | Failed | What it checks |
| --- | --- | ---: | ---: | --- |
| `alchemy` | `cd packages/alchemy && bun alchemy-test` | 2,022 | 17 | plan/apply/destroy/drift engine (`plan`, `apply`, `drift`: 771 tests), outputs, diffing, state stores, RPC and streaming, local sidecars, auth and profiles, bundling, CLI commands and exit codes |
| `@alchemy.run/test` | `bun alchemy-test` in `packages/alchemy-test`, and `bun test` from the root for its four `bun:test` files | 34 | 13 | the test runner: lifecycle, retries, tags, interrupts, stage flags |
| `@alchemy.run/pkg` | `bun test ./test` | 25 | 0 | preview-package registry, pack selection, publish |
| `@alchemy.run/gcp` | `bun test --preload vibelang/bun ./test` | 11 | 0 | GCP retained contracts |
| `@alchemy.run/cloudflare-runtime` | `vitest run` | 1,455 | 30 | the local Workers runtime: bindings, workerd config, Vite plugin |
| `@alchemy.run/frontend-frameworks` | `vitest run` | 498 | 3 | framework builds and deploy targets |

`@alchemy.run/node-utils` holds no VibeLang module, so its suite (426 pass, 0 fail) is an
unmigrated baseline and does not count as evidence for VibeLang.

`pkg` and `gcp` are green on migrated code. The other failures have three kinds of cause:

- This container lacks something. `alchemy`: 14 compare ignore rules with `docker buildx`, and one
  expects `chmod 000` to deny a read, which root ignores (it passes as an unprivileged user).
  `cloudflare-runtime`: all 30 need Docker or a local browser.
- The fork's setup is incomplete. `@alchemy.run/test`: its 13 lifecycle tests import
  `node_modules/effect` at the repository root, which the fork's pnpm layout does not link; with
  that link they pass (20 of 20). `frontend-frameworks`: 3 need a Next.js build, which refuses the
  pinned Next.js version (`SecurityFatalError`).
- VibeLang itself. `alchemy`: the two `LazyRolldown` tests expect an empty standard error, but
  `vibelang/bun` prints interim EK4810 warnings for upstream's deliberate Effect-type assertions, and
  interim codes cannot be configured. These two fail in any environment.

`better-auth` (11 files) is not counted: its suite hung while collecting, before any test ran.
The live suites (`integration-tests`, cloud-tagged tests) need cloud credentials and did not run.

## What remains

- In `alchemy`, the 140 TypeScript source files above (the 23 `.tsx` views and 117 `.ts` modules),
  which stayed TypeScript by design; no further modules were migrated in this pass.
- Upstream Effect-type assertions that VibeLang reports as interim EK4810 warnings.
- The fork's own migration-guard suite (`node --test .vibelang/*.test.mjs`): 178 pass, 10 fail at
  `811b4b8a`; one asserts the 0.0.14 acceptance of unwrapped calls to owned TypeScript functions.
  It was not rerun on `f672346f`, whose added file passes alone (2 of 2).

## Reproduce from a clean clone

The fork does not commit its VibeLang tarballs (`.vibelang-toolchain/` is ignored), so build
them first from this repository (linux-x64; Go, Node 24, Bun 1.4.4, pnpm 12.15.0). `make-packages`
wants six binaries; the five other platforms get stand-in copies that are never installed here.

```sh
git clone https://github.com/smithersai/vibelang && cd vibelang
git checkout <revision>   # the revision that holds this page; measured at 8fc9db12
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
ln -sfn "$PWD/experiments/node_modules/effect" packages/runtime/node_modules/effect
rev=$(git rev-parse HEAD); mkdir -p dist-npm/bin/linux-x64
printf 'revision=%s\nclean=true\n' "$rev" > dist-npm/bin/revision
(cd typescript/tsc && CGO_ENABLED=0 go build -trimpath \
  -ldflags="-s -w -X github.com/microsoft/TypeScript/tsc/internal/vibelang.Revision=$rev" \
  -o ../../dist-npm/bin/linux-x64/vibelang ./cmd/tsc)
for p in darwin-arm64 darwin-x64 linux-arm64 linux-x64 win32-arm64 win32-x64; do
  e=vibelang; case $p in win32-*) e=vibelang.exe;; esac; mkdir -p dist-npm/bin/$p
  [ -f dist-npm/bin/$p/$e ] || cp dist-npm/bin/linux-x64/vibelang dist-npm/bin/$p/$e
  printf 'platform=%s\nexit=0\n' $p > dist-npm/bin/$p.status
done
node scripts/release/make-packages.mjs --rehearsal
cd .. && git clone https://github.com/smithersai/alchemy && cd alchemy
git checkout f672346f4819
git submodule update --init --depth 1 submodules/distilled
mkdir -p .vibelang-toolchain/0.0.15 && mv ../vibelang/dist-npm/tarballs .vibelang-toolchain/0.0.15/
# Rebuilt tarballs differ byte for byte from the ones the lockfile hashed.
pnpm install --no-frozen-lockfile --update-checksums && git checkout pnpm-lock.yaml
```

Green: each command exits 0 (measured on `f672346f`).

```sh
node_modules/.bin/vibelang -p packages/gcp/tsconfig.json --noEmit        # 0 errors
(cd packages/gcp && bun test --preload vibelang/bun ./test)              # 11 pass, 0 fail
node_modules/.bin/vibelang -p packages/pkg/tsconfig.json --noEmit        # 0 errors
(cd packages/pkg && bun test ./test)                                     # 25 pass, 0 fail
node_modules/.bin/vibelang -p packages/cloudflare/tsconfig.json --noEmit # 0 errors
node --test .vibelang/ordie-defect-identity.property.test.mjs            # 2 pass, 0 fail
```

This reproduces the core suite's failures and exits 1 (2,022 pass and 17 fail at `811b4b8a`, run
as root without Docker):

```sh
pnpm ensure:built
(cd packages/alchemy && bun alchemy-test)
```
