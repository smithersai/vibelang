# Migration evidence: t3code

[t3code](https://github.com/pingdotgg/t3code) is a real Effect 4 TypeScript monorepo: a coding-agent server, desktop and web clients, a mobile app, and about thirty packages for contracts, providers and source-control hosts. Our fork, [smithersai/t3code](https://github.com/smithersai/t3code), migrates it to VibeLang in place. This page records what moved, which of the project's own test suites run on the migrated code, and how to reproduce every number. Every number below comes from a command listed on this page, run on 2026-12-01.

## Versions

| What | Value |
| --- | --- |
| Upstream base | `68495b641b3e5834421b6549751eb65ed66fc6f4` (2026-10-27) |
| Migration branch | `vibe-alpha` on the fork, started from pull request #1's head `84405e5671bd` |
| VibeLang | 0.0.15, staged from vibelang commit `21ea99419129` |
| Effect | 4.1.1 |

## What moved

Counted over tracked files under `apps/`, `packages/`, `infra/`, `scripts/` and `evals/`, without tests, declaration files and generated `.gen.ts` files:

| Language | Files | Lines |
| --- | --- | --- |
| VibeLang (`.vibe`, `.vibex`) | 1,719 | 630,571 |
| TypeScript (`.ts`, `.tsx`) | 2,557 | 340,660 |

The earlier migration on pull request #1 converted these modules with a VibeLang 0.0.14 prerelease. VibeLang 0.0.15 tightened three rules since then, and `vibe-alpha` brings the source up to them without changing behavior:

- A trailing empty slot, `A!E!`, is a syntax error (`TS17019`, VIP-3). `A!E` is the same type; 25 files drop the extra `!`.
- Plain code may not make a call known to throw (`EK0401`, VIP-40 and spec chapter 3). The throwing code moves into a `module throwing { }` body, either whole declarations verbatim or a small helper the call goes through. A body function without `@throws` is an ordinary call in plain code, as the specification states.
- Effect code may not leave a throwing call unwrapped (`EK0403`). Each one keeps its original defect through the specification's bridge, `try Effect.orDie(Effect.try({ try: () => call(), catch: (e) => e }))`.

One module, `packages/contracts/src/guestStream.vibe`, gets an explicit type on `GuestStreamEvent`. Its inferred declaration inlined a large imported schema past TypeScript's serializer limit (`TS7056` at the importing `index.ts`); the annotation names the same type and the sidecar shrinks from 1.1 MB to 6 KB.

## Test suites that run on migrated code

Each package's own `test` script (Vitest through the VibeLang Vite plugin) loads the `.vibe` modules directly. No upstream test was changed, skipped or deleted.

| Package | Type check | Test files | Tests | What the tests check |
| --- | --- | --- | --- | --- |
| `packages/contracts` | exit 0 | 29 passed | 145 passed | Wire schemas: settings defaults and decoding, RPC permissions, orchestration ids, chat attachments, git, auth, keybindings, relay |
| `packages/shared` | exit 0 | 91 passed | 1,084 passed, 2 skipped | Shared logic: semver, CLI args, markdown, usage limits, DPoP and relay JWTs, observability headers, composer parsing, previews, timelines |
| `packages/effect-acp` | exit 0 | 6 passed | 64 passed | The Agent Client Protocol client, agent, schema, protocol and stdio transport |
| `packages/effect-codex-app-server` | exit 0 | 5 passed | 28 passed | The Codex app-server client, protocol and schema |
| `packages/provider-core` | exit 0 | 19 passed | 147 passed | Provider runtime: model catalog, managed providers, failures, prompts, auth flow, MCP sessions |
| `packages/provider-acp` | exit 0 | 8 passed | 88 passed | ACP runtime model, session config, MCP-over-ACP bridge, terminals, logging |
| `packages/provider-acp-registry` | exit 0 | 5 passed | 55 passed | ACP registry discovery and install receipts |
| `packages/provider-cursor` | exit 0 | 15 passed | 93 passed | Cursor provider: account usage, sign-in, adapter |
| `packages/provider-fx` | exit 0 | 3 passed | 5 passed | Fx provider |
| `packages/provider-grok` | exit 0 | 7 passed | 90 passed | Grok provider |
| `packages/provider-muse` | exit 0 | 10 passed | 89 passed | Muse provider |
| `packages/provider-opencode` | exit 0 | 16 passed | 149 passed | OpenCode provider: server ledger, status, adapter |
| `packages/provider-pi` | exit 0 | 9 passed | 133 passed | Pi provider |
| `packages/source-control-core` | exit 0 | 5 passed | 49 passed | Pull request checks, rate limits, merge messages, diff revisions |
| `packages/source-control-azure-devops` | exit 0 | 8 passed | 101 passed | Azure DevOps pull requests, CLI and diffs |
| `packages/ssh` | exit 0 | 4 passed | 20 passed | SSH commands, tunnels, auth and config |
| `packages/tailscale` | exit 0 | 1 passed | 7 passed | Tailscale status parsing and serve commands |
| `infra/task-cache` | exit 0 | 12 passed | 44 passed | The task cache Worker: admission, cache, cleanup, telemetry |

Before this work, on the same toolchain, `packages/contracts` loaded 18 of its 29 test files (74 tests passed; 11 files failed to compile), and only `packages/effect-acp` and `infra/task-cache` type-checked.

## What remains

These still fail to type-check on VibeLang 0.0.15, almost entirely on the same two no-throw rules (`EK0401`, `EK0403`) plus contract errors (`EK9201`) that follow from them: `apps/server`, `apps/web`, `apps/desktop`, `packages/client-runtime`, `infra/relay`, `scripts`, `evals` and the source-control host packages for Bitbucket, Forgejo, GitCafe, GitHub and GitLab. Many of their remaining sites sit in plain functions that return an Effect, where the language also rejects a call whose throwing is unknown; those need the throwing code moved into a module body with its declaration, which is slower hand work. The mobile app is not migrated.

## Reproduce

From a clean machine with Go, Node 24, Bun and jj:

```sh
jj git clone --colocate https://github.com/smithersai/vibelang vibelang
cd vibelang && jj new 21ea99419129
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
(cd typescript/tsc && go build -trimpath -o ../built/local/tsc ./cmd/tsc)
ln -sfn "$PWD/experiments/node_modules/effect" packages/runtime/node_modules/effect
typescript/built/local/tsc -p packages/runtime/tsconfig.json
mkdir -p packages/compiler/native && cp typescript/built/local/tsc packages/compiler/native/vibelang
node .smithers/flows/migrate/step.mjs toolchain --vibelang "$PWD" --out ../toolchain
cd ..

jj git clone --colocate https://github.com/smithersai/t3code t3code
cd t3code && jj new vibe-alpha@origin
mkdir -p .vibelang-toolchain/0.0.15-21ea99419129/tarballs
cp ../toolchain/*.tgz .vibelang-toolchain/0.0.15-21ea99419129/tarballs/
pnpm install --no-frozen-lockfile --ignore-scripts
node scripts/build-vibelang-declarations.mjs   # optional; prints the packages that still fail

cd packages/shared
../../node_modules/.bin/vibelang --noEmit -p tsconfig.json; echo "exit $?"
pnpm run test
```

Repeat the last three commands in each package in the table. The type check prints Effect lint diagnostics such as `EK3889` as errors; the fork sets `ignoreEffectErrorsInTscExitCode`, so they do not change the exit status, which is the result reported above.
