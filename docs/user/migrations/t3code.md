# Migration evidence: t3code

[t3code](https://github.com/pingdotgg/t3code) is a real Effect 4 TypeScript monorepo: a coding-agent server, desktop, web and mobile clients, a relay Worker, and about thirty packages for contracts, providers and source-control hosts. Our fork, [smithersai/t3code](https://github.com/smithersai/t3code), migrates it to VibeLang in place. This page records what moved, which of the project's own test suites run on the migrated code, and how to reproduce the numbers. The counts of files, lines, test-file changes and imports come from the commands in [Reproduce](#reproduce), run against the two pinned commits below. The test and type-check results come from the commands in the same section, run on 2026-12-01 (UTC, container clock) in a 4 vCPU Linux container; the baseline in [Before this work](#before-this-work) names its own commit.

## Versions

| What | Value |
| --- | --- |
| Upstream base | `68495b641b3e5834421b6549751eb65ed66fc6f4` (2026-10-27) |
| Migration commit measured | `5cddaf364d2c07af1580b6d4eabd991c4b337606` on the fork (the `vibe-alpha` branch when measured; the recipe checks out this commit, not the branch) |
| Migration start | pull request #1's head `84405e5671bd` |
| VibeLang | 0.0.15, staged from vibelang commit `21ea99419129` |
| Effect | 4.1.1 |
| pnpm | 12.14.0 (the fork's `packageManager`) |

## What moved

Counted by `count.sh` (in [Reproduce](#reproduce)) over tracked files under `apps/`, `packages/`, `infra/`, `scripts/` and `evals/`, without tests (`.test.` or `.spec.` in the name), declaration files and generated `.gen.ts` files:

| | VibeLang files (`.vibe`, `.vibex`) | VibeLang lines | TypeScript files (`.ts`, `.tsx`) | TypeScript lines |
| --- | --- | --- | --- | --- |
| Upstream base | 0 | 0 | 4,162 | 962,230 |
| `vibe-alpha` | 1,719 | 632,717 | 2,550 | 339,782 |

The VibeLang modules span every workspace package with source: the server (`apps/server`), the web, desktop and mobile apps, the relay and task-cache Workers, the client runtime, contracts, shared code, all providers and source-control hosts, the release scripts and the evals.

The migration on pull request #1 converted these modules with a VibeLang 0.0.14 prerelease. VibeLang 0.0.15 tightened three rules since then, and `vibe-alpha` brings the source up to them. The repairs are meant to keep behavior; the project's tests are the evidence, and one test shows a difference (see [Failures](#failures)):

- A trailing empty slot, `A!E!`, is a syntax error (`TS17019`, VIP-3). `A!E` is the same type.
- Plain code may not make a call known to throw (`EK0401`, VIP-40 and spec chapter 3). The throwing code moves into a `module throwing { }` body, either whole declarations verbatim or a small helper the call goes through (`jsonStringify`, `toFixed`, `decodeUnknownSync`, …). A body function without `@throws` is a call whose throwing is unknown, which plain code may make, as VIP-40 rule 4 states.
- Effect code, and a function that returns an Effect, may not leave a throwing call unwrapped (`EK0401`, `EK0403`). Each one keeps its original defect through the specification's bridge, `try Effect.orDie(Effect.try({ try: () => call(), catch: (e) => e }))`.

Three other changes on `vibe-alpha`:

- `packages/contracts/src/guestStream.vibe` gets an explicit type on `GuestStreamEvent`; its inferred declaration inlined a large imported schema past TypeScript's serializer limit (`TS7056`). This is not VibeLang's doing: stock TypeScript 5.9.3, emitting declarations for the original upstream `packages/contracts/src` at `68495b641b3e`, reports the same `TS7056` at `src/guestStream.ts(37,14)`, and also at `environmentHttp.ts`, `orchestrationV2.ts` (twice) and `rpc.ts` (command in [Reproduce](#reproduce)). The fork only builds declarations because consumers without a VibeLang plugin read them.
- The managed-token protocol error in `apps/server` becomes a `schema error` declaration with the same tag and message. `vibelang/register` prints a loaded module's warnings on standard error, as its documentation states (`packages/compiler/register.mjs`), and the `EK4837` warning for the `Schema.TaggedError` class reached the stderr of a helper process that `CodexManagedRuntime.test.ts` expects to be silent. The change is the repair the specification gives for `EK4837` (spec chapter 7, *TypeScript spellings with VibeLang forms*), which keeps the schema and the tag.
- The committed emitted JavaScript under each package's `.vibelang/js/` (read by consumers without a VibeLang plugin) is written again from the 0.0.15 sources with the migrate flow's `emitPackageJs`.

## Type check

Every workspace package with VibeLang source compiles with no errors: the declaration build (`node scripts/build-vibelang-declarations.mjs`, which compiles each package with the `vibelang-source` condition) prints `VibeLang declarations: <package>` for all 34 packages that hold VibeLang source, and each of the 33 workspace packages that define a `typecheck` script (`vibelang --noEmit`; `tsc --noEmit` in `source-control-definitions`) exits 0 under the root `pnpm run typecheck`. They are the 32 tested packages except `apps/web` and `apps/desktop`, plus `provider-testing`, `source-control-testing` and `source-control-definitions`. `apps/web` and `apps/desktop` have no `typecheck` script, upstream either, so the declaration build is their only check.

The type check prints Effect lint diagnostics such as `EK3889` as errors and VibeLang migration hints such as `EK4831` as warnings; `tsconfig.base.json` sets `ignoreEffectErrorsInTscExitCode` and `ignoreEffectWarningsInTscExitCode`, so neither changes the exit status. Upstream does not set them; the migration added them in fork commit `35e83fe97` so that the Effect language service's lint findings stay visible without failing the build. VibeLang errors and TypeScript type errors still fail the check.

## Test suites that run on migrated code

Each package's own `test` script runs Vitest through the VibeLang Vite plugin (the scripts package also runs `node --test`), so the tests load the `.vibe` modules from source. The repairs on `vibe-alpha` after pull request #1 changed no test; pull request #1 itself changed 820 upstream test files, see [Changes to the upstream tests](#changes-to-the-upstream-tests). "Reach VibeLang" is `reach.mjs` in [Reproduce](#reproduce): the test files with a relative import that resolves to a `.vibe` or `.vibex` module. It is a count of files, not of tests, and it misses imports through package names, which reach more.

| Package | Test files | Tests | Reach VibeLang | What the tests check |
| --- | --- | --- | --- | --- |
| `apps/server` | 426 of 429 passed | 5,141 passed, 4 failed, 6 skipped | 374 | The agent server: orchestration and its event store and projections, provider adapters and drivers (Codex, Claude, Cursor, ACP), SQLite migrations, MCP, auth and pairing, cloud linking, CLI, VCS, storage cleanup, browser preview |
| `apps/web` | 421 of 422 passed | 5,032 passed, 2 failed | 180 | The web client: chat, composer, settings, pull requests, files, diffs, state atoms, connection handling, React Compiler coverage; a browser project runs component tests in headless Chromium |
| `apps/mobile` | 252 passed | 3,027 passed | 115 | The mobile client's state, threads, pull requests, terminal, settings, sharing and native bridges |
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
| `scripts` | 27 passed, plus `node --test` | 189 passed | 4 | Release, packaging, mobile and declaration-build scripts |
| `oxlint-plugin-t3code` | 33 passed | 394 passed | 1 | The repository's lint rules, and that committed emitted JavaScript matches its source |

In total, the fork's 32 suites pass 19,486 tests, with 6 failures and 9 skipped; 1,080 of their test files import a migrated module directly. How many of the 19,486 tests execute migrated code is not measured. The test commands of `apps/server` and `apps/web` exit non-zero because of the failures below; the other 30 exit 0. All 33 type checks exit 0.

The 9 skips are upstream's own: each comes from a `skipIf` or `context.skip()` condition that upstream has (83 such calls in `apps/server`, `apps/desktop` and `packages/shared`, upstream and fork alike); the fork moved some of them only by indentation.

### Failures

Of the six failures, three come from this container, two are timeouts under load, and one is a behavior difference whose cause is not found:

- `apps/server` `src/cli/theme.test.ts` (2 tests) and `src/storageCleanup.test.ts` (1 test) fail the same way on the upstream TypeScript base in the same container. The container runs as root, so an unreadable settings file is readable, and its Git 2.56 reports a broken worktree `.git` file as a hard error.
- `apps/web` `src/lib/runtime.test.ts` (2 of its 4 tests) times out at 15 seconds when the whole web suite runs at once, then sees the timed-out case's export. It passes alone (4 tests, 6.4 s); upstream runs the same file alone in 1.7 to 3.3 s and passes the whole web suite. Each case resets modules and re-imports the runtime, so the slower migrated import shows here.
- `apps/server` `src/project/ProjectService.test.ts` "returns the deleted project when a completed delete is retried" fails on every run and passes upstream. The test never waits for project enrichment, which runs on a background fiber. Upstream, that fiber does not get to run during the test, so the retried delete sees the same unenriched project. On the migrated code it runs between the retry's cache invalidation and its read, so the retry returns the enriched project: an observable difference. Swapping in the original TypeScript `ProjectService` or `ProjectEnrichmentService` alone did not change the result. That another migrated module on the path shifts the yield point is a hypothesis; the cause is unresolved.

Three failures from the first runs were fixed in the environment, not the code: `apps/web` and `apps/server` browser tests needed Playwright's Chromium and its system libraries, one `apps/desktop` test needed `libsecret-1`, and one `packages/source-control-github` test fails when `GH_TOKEN` is set.

### Changes to the upstream tests

The repairs after pull request #1 changed no test. Pull request #1 did. `testdiff.sh` in [Reproduce](#reproduce) compares the 1,720 upstream test files (outside `.repos/`, `.github/` and `native/`) with the measured fork commit: 820 changed, none deleted, and 27 test files were added. In 590 of the 820, only import specifiers moved from `.ts` to `.vibe` (or `.tsx` to `.vibex`). The other 230 also change their bodies, none by whitespace alone. The ones sampled provide the `Crypto` layer that migrated modules now require (`Layer.merge(NodeServices.layer, Crypto.layerWebCrypto)`), re-indent, or change mocks. Across those 230 files' diffs, 86 lines that open an `it`, `test` or `describe` call are removed and 86 added, and 257 lines with an `expect` or `assert` call are removed and 257 added; equal counts are consistent with moved or re-indented tests but do not prove it. They have not been audited one by one.

`apps/web` runs 284 fewer tests than upstream (5,034 against 5,318). `reactCompilerCoverage.test.ts`, which runs one case per source file, accounts for 287 fewer (1,841 upstream, 1,554 migrated, since migrated files are no longer `.ts`), and the two test files the fork adds, `src/cloud/linkEnvironmentErrors.test.ts` (2 tests) and `src/nativeSidecars.test.ts` (1 test), for 3 more.

## Before this work

The baseline is fork commit `adb9138a483b3a6cec706293aa2612be8535abb3`: pull request #1's head with the VibeLang 0.0.15 toolchain pinned and no source repaired. It does not compile on 0.0.15: its `.vibe` sources still hold the trailing empty slots and throwing calls that 0.0.15 rejects. Two figures were recorded earlier in this work and were not re-run for this revision of the page:

- `packages/contracts`, before its repair `395be60e0`: 18 of its 29 test files ran, with 74 tests passing; the other 11 files failed to compile. After the repair, 29 files and 145 tests pass. The exact commit of that run was not recorded.
- At `8f54c4c33b79a971f2c219769ab1db4b2d2157c5`, after the server and relay repairs, the declaration build failed in `apps/web`, `apps/desktop`, `apps/mobile`, `evals` and `scripts` with 221 `EK0401` and 2 `EK0403` errors.

To measure a baseline, follow [Reproduce](#reproduce) with the baseline commit in place of the measured one; the toolchain directory is the same.

## What remains

- The `ProjectService` retry test above.
- Startup cost: a module graph that loads from VibeLang source takes longer to import than its TypeScript original (the `runtime.test.ts` timing above).
- About a third of the source is still TypeScript, by lines: 2,550 files and 339,782 lines. Nobody has classified why each file stays TypeScript. The migrate flow was not run again tonight; the time went to making the branch type-check and pass on 0.0.15.
- The 230 upstream test files whose bodies pull request #1 changed have not been audited.
- The test baseline below was measured for `packages/contracts` only; the other suites were not run on the baseline commit.

## Reproduce

From a clean machine with Go, Node 24, Bun, jj and Corepack (it provides pnpm 12.14.0 from the fork's `packageManager`). Build the toolchain:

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
```

Check out the measured commit, not the branch, and install:

```sh
jj git clone --colocate https://github.com/smithersai/t3code t3code
cd t3code && jj new 5cddaf364d2c07af1580b6d4eabd991c4b337606
corepack enable
mkdir -p .vibelang-toolchain/0.0.15-21ea99419129/tarballs
cp ../toolchain/*.tgz .vibelang-toolchain/0.0.15-21ea99419129/tarballs/
pnpm install --no-frozen-lockfile --ignore-scripts
git diff --stat pnpm-lock.yaml
```

The lockfile records the integrity of the locally built VibeLang tarballs, which differ from build to build, so a frozen install refuses them; `git diff` shows what the unfrozen install rewrote.

Type check and test:

```sh
node scripts/build-vibelang-declarations.mjs   # prints "VibeLang declarations: <package>" per package; the check for apps/web and apps/desktop
pnpm run typecheck                             # every package's own typecheck script, 33 packages
export -n GH_TOKEN GITHUB_TOKEN
pnpm --filter ./packages/shared run test       # one suite; use the directory of any row in the table
pnpm run test                                  # every suite
```

Count source files and lines (`count.sh`), from the fork's root, at the upstream base and at the measured commit:

```sh
export S="$(mktemp -d)"    # private staging; the scripts write their lists here
cat > $S/count.sh <<'SH'
git ls-files apps packages infra scripts evals \
  | grep -vE '\.(test|spec)\.|\.d\.ts$|\.gen\.ts$' > $S/src.txt
for g in 'vibe|vibex' 'ts|tsx'; do
  grep -E "\.($g)\$" $S/src.txt > $S/g.txt
  printf '%s files %s lines %s\n' "$g" "$(wc -l < $S/g.txt)" \
    "$(tr '\n' '\0' < $S/g.txt | xargs -0 cat | wc -l)"
done
SH
jj new 68495b641b3e5834421b6549751eb65ed66fc6f4 && sh $S/count.sh
jj new 5cddaf364d2c07af1580b6d4eabd991c4b337606 && sh $S/count.sh
```

Compare the upstream test files (`testdiff.sh`), run with bash:

```sh
export S="$(mktemp -d)"    # private staging; the scripts write their lists here
cat > $S/testdiff.sh <<'SH'
B=$1 H=$2
git diff --no-renames --name-only --diff-filter=M "$B" "$H" | grep -E '\.(test|spec)\.' \
  | grep -vE '^(\.repos|\.github|native)/' > $S/changed.txt
: > $S/body.txt
while read -r f; do
  if ! git show "$B:$f" | cmp -s - <(git show "$H:$f" | sed -E 's/\.vibe(["'"'"'])/.ts\1/g; s/\.vibex(["'"'"'])/.tsx\1/g'); then
    echo "$f" >> $S/body.txt
  fi
done < $S/changed.txt
echo "changed $(wc -l < $S/changed.txt) body $(wc -l < $S/body.txt)"
tr '\n' '\0' < $S/body.txt | xargs -0 git diff --no-renames -U0 "$B" "$H" -- > $S/body.diff
d='^\s*(it|test|describe)(\.[a-zA-Z]+)*\('; a='(expect|assert)(\.[a-zA-Z]+)*\('
printf 'tests -%s +%s assertions -%s +%s\n' \
  "$(grep -E '^-' $S/body.diff | grep -v '^---' | sed 's/^-//' | grep -cE "$d")" \
  "$(grep -E '^\+' $S/body.diff | grep -v '^+++' | sed 's/^+//' | grep -cE "$d")" \
  "$(grep -E '^-' $S/body.diff | grep -v '^---' | grep -cE "$a")" \
  "$(grep -E '^\+' $S/body.diff | grep -v '^+++' | grep -cE "$a")"
SH
bash $S/testdiff.sh 68495b641b3e5834421b6549751eb65ed66fc6f4 5cddaf364d2c07af1580b6d4eabd991c4b337606
for f in A D; do git diff --no-renames --name-only --diff-filter=$f 68495b641b3e 5cddaf364d2c \
  | grep -E '\.(test|spec)\.' | grep -vcE '^(\.repos|\.github|native)/'; done
git grep -cE '\.skip(If)?\(|context\.skip\(|\.todo\(' 68495b641b3e -- apps/server/src apps/desktop/src packages/shared/src | awk -F: '{s+=$NF} END{print s}'
```

Count "Reach VibeLang" (`reach.mjs`) at the measured commit, with the table's directories as arguments:

```sh
S=$(mktemp -d)    # private staging for the script
cat > "$S/reach.mjs" <<'JS'
// reach.mjs <dir>...: per directory, test files with a relative import that resolves to a .vibe or .vibex module
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
const files = execFileSync("git", ["ls-files", ...process.argv.slice(2)], { encoding: "utf8" }).split("\n")
const tests = files.filter((f) => /\.(test|spec)\./.test(f))
const spec = /(?:from|import\(|mock\(|vi\.mock\()\s*["'](\.\.?\/[^"']*)["']/g
const vibe = (p) => {
  if (/\.vibex?$/.test(p)) return existsSync(p)
  const base = p.replace(/\.(ts|tsx|js)$/, "")
  if (existsSync(base + ".ts") || existsSync(base + ".tsx")) return false
  return [base + ".vibe", base + ".vibex", join(base, "index.vibe"), join(base, "index.vibex")].some((f) => existsSync(f))
}
const counts = {}
for (const t of tests) {
  const hit = [...readFileSync(t, "utf8").matchAll(spec)].some((m) => vibe(join(dirname(t), m[1])))
  const key = process.argv.slice(2).find((d) => t.startsWith(d + "/")) ?? "?"
  counts[key] = (counts[key] ?? 0) + (hit ? 1 : 0)
}
for (const d of process.argv.slice(2)) console.log(d, counts[d] ?? 0)
JS
node "$S/reach.mjs" apps/server apps/web packages/contracts   # and the other rows
```

Reproduce the upstream `TS7056` with stock TypeScript 5.9.3, outside the workspace, with Effect linked from the vibelang checkout's `experiments/node_modules` (4.1.6; upstream pins 4.0.5):

```sh
V="$(cd ../vibelang && pwd)"
T=$(mktemp -d)    # private staging outside the workspace
git archive 68495b641b3e packages/contracts tsconfig.base.json | tar -x -C "$T"
mkdir "$T/node_modules" && ln -s "$V/experiments/node_modules/effect" "$T/node_modules/effect"
cd "$T/packages/contracts"
printf '{"extends":"./tsconfig.json","compilerOptions":{"noEmit":false,"declaration":true,"emitDeclarationOnly":true,"outDir":"%s/out","types":[]},"include":["src"],"exclude":["src/**/*.test.ts"]}\n' "$T" > tsconfig.decl.json
"$V/experiments/node_modules/.bin/tsc" -p tsconfig.decl.json | grep TS7056
```

The declaration build writes a re-export shim `x.d.ts` beside each `x.vibe`; the fork's `.gitignore` does not cover them, so keep them out of commits. Unset `GH_TOKEN` and `GITHUB_TOKEN` before testing: `packages/source-control-github` reads a GitHub token from the environment, and one of its tests expects none. The browser tests in `apps/web` and `apps/server` need `pnpm exec playwright install --with-deps chromium-headless-shell`; one `apps/desktop` test needs the `libsecret-1` development package.
