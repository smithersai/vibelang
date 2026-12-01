# Migration evidence: t3code

[t3code](https://github.com/pingdotgg/t3code) is a real Effect 4 TypeScript monorepo: a coding-agent server, desktop, web and mobile clients, a relay Worker, and about thirty packages for contracts, providers and source-control hosts. Our fork, [smithersai/t3code](https://github.com/smithersai/t3code), migrates it to VibeLang in place. This page records what moved, which of the project's own test suites run on the migrated code, and how to reproduce every number. Every number below comes from a command on this page, run on 2026-12-01 in a 4 vCPU Linux container.

## Versions

| What | Value |
| --- | --- |
| Upstream base | `68495b641b3e5834421b6549751eb65ed66fc6f4` (2026-10-27) |
| Migration branch | `vibe-alpha` on the fork at `5cddaf364d2c`, started from pull request #1's head `84405e5671bd` |
| VibeLang | 0.0.15, staged from vibelang commit `21ea99419129` |
| Effect | 4.1.1 |

## What moved

Counted over tracked files under `apps/`, `packages/`, `infra/`, `scripts/` and `evals/`, without tests, declaration files and generated `.gen.ts` files:

| | VibeLang files (`.vibe`, `.vibex`) | VibeLang lines | TypeScript files (`.ts`, `.tsx`) | TypeScript lines |
| --- | --- | --- | --- | --- |
| Upstream base | 0 | 0 | 4,162 | 962,230 |
| `vibe-alpha` | 1,719 | 632,717 | 2,550 | 339,782 |

The VibeLang modules span every workspace package with source: the server (`apps/server`), the web, desktop and mobile apps, the relay and task-cache Workers, the client runtime, contracts, shared code, all providers and source-control hosts, the release scripts and the evals.

The migration on pull request #1 converted these modules with a VibeLang 0.0.14 prerelease. VibeLang 0.0.15 tightened three rules since then, and `vibe-alpha` brings the source up to them without changing behavior:

- A trailing empty slot, `A!E!`, is a syntax error (`TS17019`, VIP-3). `A!E` is the same type.
- Plain code may not make a call known to throw (`EK0401`, VIP-40 and spec chapter 3). The throwing code moves into a `module throwing { }` body, either whole declarations verbatim or a small helper the call goes through (`jsonStringify`, `toFixed`, `decodeUnknownSync`, …). A body function without `@throws` is a call whose throwing is unknown, which plain code may make, as VIP-40 rule 4 states.
- Effect code, and a function that returns an Effect, may not leave a throwing call unwrapped (`EK0401`, `EK0403`). Each one keeps its original defect through the specification's bridge, `try Effect.orDie(Effect.try({ try: () => call(), catch: (e) => e }))`.

Three other changes on `vibe-alpha`:

- `packages/contracts/src/guestStream.vibe` gets an explicit type on `GuestStreamEvent`; its inferred declaration inlined a large imported schema past TypeScript's serializer limit (`TS7056`).
- The managed-token protocol error in `apps/server` becomes a `schema error` declaration with the same tag and message. `vibelang/register` prints a loaded module's warnings on standard error, and its `EK4837` warning reached the stderr of a helper process that `CodexManagedRuntime.test.ts` expects to be silent.
- The committed emitted JavaScript under each package's `.vibelang/js/` (read by consumers without a VibeLang plugin) is written again from the 0.0.15 sources with the migrate flow's `emitPackageJs`.

## Type check

Every workspace package with VibeLang source compiles with no errors: the declaration build (`node scripts/build-vibelang-declarations.mjs`, which compiles each package with the `vibelang-source` condition) prints `VibeLang declarations: <package>` for all 34 packages that hold VibeLang source, and each of the 33 packages' own `typecheck` scripts (`vibelang --noEmit`; `tsc --noEmit` in `source-control-definitions`) exits 0. `apps/web` and `apps/desktop` have no `typecheck` script, upstream either, so the declaration build is their check. Before this work, `apps/web`, `apps/desktop`, `apps/mobile`, `evals` and `scripts` failed it with 221 `EK0401` and 2 `EK0403` errors.

The type check prints Effect lint diagnostics such as `EK3889` as errors and VibeLang migration hints such as `EK4831` as warnings; the fork sets `ignoreEffectErrorsInTscExitCode`, so neither changes the exit status.

## Test suites that run on migrated code

Each package's own `test` script runs Vitest through the VibeLang Vite plugin (the scripts package also runs `node --test`), so the tests load the `.vibe` modules from source. No upstream test was changed, skipped or deleted. "Reach VibeLang" counts the test files that import a migrated module through a relative path; package imports reach more.

| Package | Test files | Tests | Reach VibeLang | What the tests check |
| --- | --- | --- | --- | --- |
| `apps/server` | 426 of 429 passed | 5,141 passed, 4 failed, 6 skipped | 374 | The agent server: orchestration and its event store and projections, provider adapters and drivers (Codex, Claude, Cursor, ACP), SQLite migrations, MCP, auth and pairing, cloud linking, CLI, VCS, storage cleanup, browser preview |
| `apps/web` | 421 of 422 passed | 5,032 passed, 2 failed | 177 | The web client: chat, composer, settings, pull requests, files, diffs, state atoms, connection handling, React Compiler coverage; a browser project runs component tests in headless Chromium |
| `apps/mobile` | 252 passed | 3,027 passed | 109 | The mobile client's state, threads, pull requests, terminal, settings, sharing and native bridges |
| `apps/desktop` | 106 passed, 1 skipped | 890 passed, 1 skipped | 72 | The Electron shell: app start-up and recovery, snapshots, preview and browser import, IPC methods, updates, WSL, windows |
| `packages/client-runtime` | 140 passed | 1,444 passed | 78 | The client runtime: orchestration state, device streams, connections, work log, relay client, RPC |
| `packages/shared` | 91 passed | 1,084 passed, 2 skipped | 44 | Shared logic: semver, CLI args, markdown, usage limits, DPoP and relay JWTs, observability headers, composer parsing, previews, timelines |
| `packages/contracts` | 29 passed | 145 passed | 27 | Wire schemas: settings defaults and decoding, RPC permissions, orchestration ids, chat attachments, git, auth, keybindings, relay |
| `packages/effect-acp` | 6 passed | 64 passed | 5 | The Agent Client Protocol client, agent, schema, protocol and stdio transport |
| `packages/effect-codex-app-server` | 5 passed | 28 passed | 4 | The Codex app-server client, protocol and schema |
| `packages/provider-core` | 19 passed | 147 passed | 11 | Provider runtime: model catalog, managed providers, failures, prompts, auth flow, MCP sessions |
| `packages/provider-acp` | 8 passed | 88 passed | 5 | ACP runtime model, session config, MCP-over-ACP bridge, terminals, logging |
| `packages/provider-acp-registry` | 5 passed | 55 passed | 5 | ACP registry discovery and install receipts |
| `packages/provider-cursor` | 15 passed | 93 passed | 13 | Cursor provider: account usage, sign-in, adapter |
| `packages/provider-fx` | 3 passed | 5 passed | 3 | Fx provider |
| `packages/provider-grok` | 7 passed | 90 passed | 7 | Grok provider |
| `packages/provider-muse` | 10 passed | 89 passed | 10 | Muse provider |
| `packages/provider-opencode` | 16 passed | 149 passed | 16 | OpenCode provider: server ledger, status, adapter |
| `packages/provider-pi` | 9 passed | 133 passed | 8 | Pi provider |
| `packages/source-control-core` | 5 passed | 49 passed | 3 | Pull request checks, rate limits, merge messages, diff revisions |
| `packages/source-control-azure-devops` | 8 passed | 101 passed | 7 | Azure DevOps pull requests, CLI and diffs |
| `packages/source-control-bitbucket` | 6 passed | 90 passed | 6 | Bitbucket pull requests, API and diffs |
| `packages/source-control-forgejo` | 6 passed | 51 passed | 5 | Forgejo pull requests and API |
| `packages/source-control-gitcafe` | 7 passed | 117 passed | 6 | GitCafe pull requests and API |
| `packages/source-control-github` | 18 passed | 290 passed | 15 | GitHub REST and CLI credentials, pull requests, previews |
| `packages/source-control-gitlab` | 10 passed | 124 passed | 9 | GitLab merge requests, API and diffs |
| `packages/ssh` | 4 passed | 20 passed | 4 | SSH commands, tunnels, auth and config |
| `packages/tailscale` | 1 passed | 7 passed | 1 | Tailscale status parsing and serve commands |
| `infra/relay` | 35 passed | 288 passed | 33 | The relay Worker: agent activity, environments, hooks, auth, mobile telemetry |
| `infra/task-cache` | 12 passed | 44 passed | 8 | The task cache Worker: admission, cache, cleanup, telemetry |
| `evals` | 2 passed | 18 passed | 1 | The MCP tool-use and test-signal evaluation harnesses |
| `scripts` | 27 passed, plus `node --test` | 189 passed | at least 4 | Release, packaging, mobile and declaration-build scripts |
| `oxlint-plugin-t3code` | 33 passed | 394 passed | 1 | The repository's lint rules, and that committed emitted JavaScript matches its source |

In total, 32 suites run 19,486 passing tests on the migrated code, with 6 failures and 9 skipped. All 33 type checks exit 0.

Of the six failures, three come from this container, two are timeouts under load, and one is a scheduling difference:

- `apps/server` `src/cli/theme.test.ts` (2 tests) and `src/storageCleanup.test.ts` (1 test) fail the same way on the upstream TypeScript base in the same container. The container runs as root, so an unreadable settings file is readable, and its Git 2.56 reports a broken worktree `.git` file as a hard error.
- `apps/web` `src/lib/runtime.test.ts` (2 of its 4 tests) times out at 15 seconds when the whole web suite runs at once, then sees the timed-out case's export. It passes alone (4 tests, 6.4 s); upstream runs the same file alone in 1.7 to 3.3 s and passes the whole web suite. Each case resets modules and re-imports the runtime, so the slower migrated import shows here.
- `apps/server` `src/project/ProjectService.test.ts` "returns the deleted project when a completed delete is retried" fails on every run and passes upstream. The test never waits for project enrichment, which runs on a background fiber. Upstream, that fiber does not get to run during the test, so the retried delete sees the same unenriched project. On the migrated code it runs between the retry's cache invalidation and its read, so the retry returns the enriched project. Swapping in the original TypeScript `ProjectService` or `ProjectEnrichmentService` does not change the result, so the shifted yield point comes from another migrated module on the path. It is not found yet.

Three failures from the first runs were fixed in the environment, not the code: `apps/web` and `apps/server` browser tests needed Playwright's Chromium and its system libraries, one `apps/desktop` test needed `libsecret-1`, and one `packages/source-control-github` test fails when `GH_TOKEN` is set.

### Changes to the upstream tests

The work recorded here changed no test. The earlier migration on pull request #1 did: of the 1,720 upstream test files, it changed 850. In 599 of those, only import specifiers moved from `.ts` to `.vibe`. The other 251 also change their bodies. The ones sampled provide the `Crypto` layer that migrated modules now require (`Layer.merge(NodeServices.layer, Crypto.layerWebCrypto)`), re-indent, or change mocks. Across those 251 files, 84 test declarations and 254 assertion lines were removed and 130 and 437 were added. They have not been audited one by one; `git diff 68495b641b3e..5cddaf364d2c` lists them. `apps/web` runs 284 fewer tests than upstream (5,034 against 5,318). The whole difference is `reactCompilerCoverage.test.ts`, which runs one case per source file (1,841 upstream, 1,554 migrated).

## What remains

- The `ProjectService` retry test above.
- Startup cost: a module graph that loads from VibeLang source takes longer to import than its TypeScript original (the `runtime.test.ts` timing above).
- About a third of the source is still TypeScript, by lines: 2,550 files and 339,782 lines. Nobody has classified why each file stays TypeScript. The migrate flow was not run again tonight; the time went to making the branch type-check and pass on 0.0.15.
- The 251 upstream test files whose bodies the earlier migration changed have not been audited.

## Reproduce

From a clean machine with Go, Node 24, pnpm, Bun and jj:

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
cd t3code && jj new 5cddaf364d2c
mkdir -p .vibelang-toolchain/0.0.15-21ea99419129/tarballs
cp ../toolchain/*.tgz .vibelang-toolchain/0.0.15-21ea99419129/tarballs/
pnpm install --no-frozen-lockfile --ignore-scripts
node scripts/build-vibelang-declarations.mjs   # prints "VibeLang declarations: <package>" per package

# Type check and test one package; repeat for each package in the table.
cd packages/shared
../../node_modules/.bin/vibelang --noEmit -p tsconfig.json; echo "exit $?"
env -u GH_TOKEN -u GITHUB_TOKEN pnpm run test
```

The declaration build writes a re-export shim `x.d.ts` beside each `x.vibe`; the fork's `.gitignore` does not cover them, so keep them out of commits. Unset `GH_TOKEN` and `GITHUB_TOKEN` before testing: `packages/source-control-github` reads a GitHub token from the environment, and one of its tests expects none. The browser tests in `apps/web` and `apps/server` need `pnpm exec playwright install --with-deps chromium-headless-shell`; one `apps/desktop` test needs the `libsecret-1` development package.
