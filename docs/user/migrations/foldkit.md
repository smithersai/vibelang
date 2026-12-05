# Foldkit on VibeLang

Foldkit is an Elm-inspired UI framework built on Effect: a runtime, a virtual DOM, routing, an accessible component library, devtools, a Vite plugin, a Node host, a documentation website and 34 example apps, 33 with tests. Its migration to VibeLang lives on the `vibe-alpha` branch of [smithersai/foldkit](https://github.com/smithersai/foldkit/tree/vibe-alpha); the file counts and test results below were measured at its commit `c1d4d3ee09293d770eff3169b9faaab831b0f0bf`. This page records what moved, which of the project's own test suites run against the migrated code, and how to reproduce the file counts, test results and test-file audit.

## The project

- Upstream: [foldkit/foldkit](https://github.com/foldkit/foldkit), migrated from commit `b702a5efbb74bebc056b798b414ddb923a82fbd5` (2026-10-21, "docs: refine release and contributor guidance (#1736)").
- Migration branch: `smithersai/foldkit` `vibe` (pull request #1, 438 commits, head `df0566bb7e6eafa282858078954a95506c236b11`), continued on `vibe-alpha`.
- Measured commit: `vibe-alpha` at `c1d4d3ee09293d770eff3169b9faaab831b0f0bf`.
- Toolchain: VibeLang 0.0.15 packed from `smithersai/vibelang` commit `21ea99419129c76bb219dac6757f6efee3bca6cb`, with Effect 4.1.6.

## What moved

Counts are tracked `.vibe`, `.vibex`, `.ts`, `.tsx`, `.mts` and `.cts` files under `packages/`, `examples/` and `scripts/` at the measured commit, without `.d.ts` declarations. `repos/effect`, a vendored Effect checkout, and the `comparisons/` and `internal/` benchmarks are left out. Test files are `*.test.*`, `*.spec.*` and `*.fixture.*` files, files under `test/`, `tests/`, `fixtures/` or `e2e/` directories, and the `packages/examples-e2e` browser suite; they are counted separately below the table. One exception: the eight modules directly under `packages/foldkit/src/test/` other than `vitest-setup.ts` (`public.ts`, `vitest.ts` and the `story`, `scene`, `lazy`, `matchers`, `query` and `internal` modules they export) are Foldkit's shipped Scene-testing API, published as `foldkit/test` and `foldkit/test/vitest`, so they count as source. The test apps under `src/test/apps/` and `vitest-setup.ts` count as tests. The pipeline that prints these numbers is under "Reproduce".

| Area | VibeLang files | VibeLang lines | TypeScript files | TypeScript lines |
| --- | ---: | ---: | ---: | ---: |
| `packages/foldkit` (runtime, DOM, routing, server rendering) | 98 | 34,593 | 155 | 16,245 |
| `packages/ui` (components) | 43 | 16,746 | 51 | 1,080 |
| `packages/website` | 298 | 36,016 | 466 | 13,582 |
| `packages/oxlint-plugin-foldkit` | 39 | 9,681 | 4 | 426 |
| `packages/vite-plugin-foldkit` | 9 | 3,523 | 17 | 2,586 |
| `packages/devtools`, `devtools-mcp` | 9 | 5,285 | 12 | 1,379 |
| `packages/typing-game` | 45 | 3,063 | 22 | 323 |
| `packages/markdown`, `node`, `create-foldkit-app` | 15 | 3,388 | 30 | 946 |
| `examples/` (34 apps) | 169 | 31,876 | 230 | 6,356 |
| `scripts/` | 3 | 3,014 | 15 | 4,792 |
| **All source** | **728** | **147,185** | **1,002** | **47,715** |

Most remaining TypeScript files are small by design: `index.ts` and `public.ts` re-export modules, `*.platform.ts` files hold the browser and Node calls a `.vibe` module may not make directly, and each package's `throwingCalls.ts` keeps the upstream throwing behavior of calls such as `Schema.decodeSync` out of plain VibeLang code. The website's TypeScript is mostly the snippet files its pages display. Two larger groups are not small and are listed under "What remains": Foldkit's Scene-testing API and the repository check scripts. Tests stay TypeScript: 678 test files (138,966 lines) against 6 in VibeLang (431 lines).

## The tests that run on migrated code

Every workspace package's own `test` script, run at the measured commit one workspace at a time on a 4-vCPU Linux x86-64 container, after `pnpm -r typecheck`, `pnpm typecheck:scripts` and `vibelang-format --check` each exited 0 (the two typecheck commands print 77 warnings and no errors). The suites import the `.vibe` modules they test (99 of the 114 test files in `packages/foldkit` name a `.vibe` module directly; the rest reach them through `index.ts`).

| Package | Test files | Tests | What they check |
| --- | ---: | ---: | --- |
| `packages/foldkit` | 113 passed, 1 skipped | 3,032 passed, 1 skipped | The runtime loop (update, commands, subscriptions, managed resources, crash view, slow-phase warnings), HTML attributes and events, mounting, hydration, server rendering and serialization, routing and URL parsing, calendar dates, the state machine and keyed query, devtools store and bridge, Model preservation across reloads |
| `packages/ui` | 64 | 1,271 | Each component's update and view: anchor, calendar, checkbox, combobox, date picker, dialog, disclosure, drag and drop, file drop, listbox, menu, popover, radio group, select, slider, switch, tabs, toast, tooltip, virtual list and others |
| `packages/website` | 45 | 1,400 | Routing and docs navigation, the home page and example scenes, the API reference, blog posts and dates, the playground editor and WebContainer, prerendering, metadata and OG images, search, deployment config, install instructions |
| `packages/oxlint-plugin-foldkit` | 45 | 529 | Each lint rule on valid and invalid fixtures, also through a real `oxlint` run |
| `packages/vite-plugin-foldkit` | 25 | 360 passed, 4 skipped | Dev-server SSR, Model preservation, the devtools relay, production builds and build ids across environments |
| `packages/devtools-mcp` | 14 passed, 1 skipped | 112 passed, 5 skipped | The MCP tools, relay discovery, proofs and the registry |
| `packages/markdown` | 4 | 59 | Parsing, frontmatter validation, islands and the Vite transform |
| `packages/node` | 4 | 35 | The Node host: static files, the Fetch handler, cookies, streamed bodies, manifests |
| `packages/create-foldkit-app` | 4 | 20 | Project scaffolding and package commands |
| `packages/devtools` | 4 | 9 | The overlay |
| `packages/typing-game` client, server | 4, 3 (`node --test`) | 18, 3 | The game's key handling and room protocol |
| `examples/*` (33 apps with tests) | 99 | 567 | Each app's update logic and scenes |

All 45 suites exit 0: 427 Vitest files ran (425 passed, 2 skipped) with 7,412 tests passing, none failing and 10 skipped, plus the typing-game server's 3 passing `node --test` tests. The skipped file in `packages/foldkit` is the `dispatchBench` benchmark, guarded by `describe.skipIf(!isBenchEnabled)`; the other skips come from `it.runIf(process.platform === 'darwin')`, `it.runIf(process.platform === 'win32')` and `it.skipIf(...)` guards on the platform, the user id and the network address. Under `packages/` and `examples/`, 35 lines match `.skip`, `.skipIf`, `.runIf`, `.todo`, `.only`, `.fails`, `xit(`, `xtest(`, `xdescribe(`, `skip: true` or `todo: true`, all in 7 test files that exist upstream. Those 35 lines, guard expressions included, are byte-identical at `b702a5ef` and at `c1d4d3ee`, and the only lines the migration changed in the 7 files are imports and source paths, `.ts` to `.vibe` (last commands under "Reproduce"). This check covers the matching lines and the 7 files; a guard computed elsewhere, or a skip spelled another way, would not show up in it.

The eight build-id tests in `packages/vite-plugin-foldkit/test/build.test.ts` run whole Vite builds against Vitest's default 5-second timeout, which stays as upstream wrote it. In the measured run they took 0.9 to 2.6 seconds each and all 75 tests in the file passed. An earlier run of the same commit, on another container of the same size, had three of them take 5.0 to 5.7 seconds and time out, so this suite can fail on a slow or loaded machine. That run is not reproduced by the commands below, and the cause of the difference was not profiled.

Test changes are recorded for two intervals, selected with the same test-path rule as the table (commands under "Reproduce"). Every changed file in the first interval was read. The second interval got the specific checks listed below:

- From `vibe` to `vibe-alpha` (`df0566bb` to `c1d4d3ee`), no `*.test.*` file changed. Two test-path files changed. `examples/charting/src/main.fixture.vibe` now builds the same `2026-06-22T12:00:00Z` date through the example's `throwingCalls.ts` instead of calling `DateTime.makeUnsafe` directly, which plain VibeLang code may not call (VIP-4). `packages/examples-e2e/package.json` points its `vibelang` dev dependency at the 0.0.15 tarball instead of 0.0.13.
- From upstream to `vibe` (`b702a5ef` to `df0566bb`), the earlier migration modified 303 `*.test.ts` files and added 66; it deleted none. In 294 of the 303 the only removed lines are import lines, mostly `./index.js` to `./index.vibe`; their added lines were not read. The other nine were read in full. Five point a source path or glob at `.vibe` files. One reworded test (`no-impure-call-at-decision-time`) expects the Effect 4.1 `SecureRandom` service in place of Effect 4.0's `Crypto`. `resources.test.ts` adds an Effect diagnostics directive to an existing `@ts-expect-error`. `onMount.test.ts` marks the acquire in one test `interruptible: true`, and `mountViewState.test.ts` waits for its PubSub subscription and turns two immediate expectations into `vi.waitFor`. These follow the Effect upgrade, not the migration: the upstream versions of those two files, with only import paths changed, fail the same 3 tests on the migrated code and on upstream's own TypeScript built with Effect 4.1.6. Upstream with Effect 4.0.0 passes all 39 tests in those files. These control runs were made in an earlier session and are not reproduced by the commands below. The 66 added `*.test.ts` files were not read line by line. They cannot replace an upstream test, because no upstream test file was deleted or renamed, and none contains a line the skip check above matches. Beyond `*.test.ts`, `vibe` added 77 other test files and fixtures, renamed 5 `main.fixture.ts` files to `.vibe` and modified 36 test helpers, fixtures and `examples-e2e` files. None of those were reviewed line by line. It also modified five of the shipped Scene-testing API modules, which count as source.

## What changed to build on VibeLang 0.0.15

The `vibe` branch was migrated with VibeLang 0.0.13 and Effect 4.1.1. With 0.0.15, `packages/foldkit` alone reported 134 errors, so nothing built. The causes were language changes, not compiler defects:

- **Retired `callback` and `sync` input hatches (VIP-6).** `callback` and `sync` are Effect's own functions, so inputs after the function no longer fill its parameters. Every `callback` and `sync` call that passed inputs now captures their values in the closure, resume with Effects (`resume(succeed(value))`) and return cleanup as an Effect, as the upstream TypeScript did.
- **Throw tracking (VIP-4, VIP-40).** Plain VibeLang code may not call `Schema.decodeSync`, `Option.getOrThrow`, `JSON.stringify`, `runSync` or `toFixed`. Effect code uses the identity bridge `Effect.orDie(Effect.try({ try, catch: (cause) => cause }))`, which keeps a throw a defect. Plain code calls them through a package's `throwingCalls.ts`, so it still throws where upstream threw.
- **No trailing `!` for an empty requirement slot (VIP-3).** `string!Error!` is now `string!Error`.
- **Effect 4.1.6.** VIP-32 makes 4.1.6 the tested baseline that migrations upgrade to. Effect 4.1.6's Node server answers 503 while no request listener is attached, which exposed the Node host preparing its handler after it listens; the host now prepares the handler first.
- **Formatting.** The 0.0.15 formatter rewrote 113 files; `vibelang-format --check` passes.

## What remains

- No new modules moved in this pass. The migrate flow's agent steps were not run.
- Tests stay TypeScript.
- Foldkit's Scene-testing API is still TypeScript: 8 files, 6,706 lines in `packages/foldkit/src/test/` (`scene.ts` 3,111, `query.ts` 1,648, `internal.ts` 854, `story.ts` 471, `matchers.ts` 415, `lazy.ts` 164, `vitest.ts` 40, `public.ts` 3), 41% of the TypeScript lines in the `packages/foldkit` row. The `vibe` branch's migrate batches moved the modules it imports to VibeLang but not these, and recorded no reason; this pass moved no modules. `vitest.ts` registers matchers on Vitest's `expect`.
- 15 of the 18 files under `scripts/` are still TypeScript, 4,792 lines: the repository's release and CI checks (`check-packed-ssr-consumer.ts` 1,842, `check-host-parity.ts` 867, `check-create-foldkit-app-smoke.ts` 712, and twelve smaller checks, helpers and `.platform.mts` files). They are not shipped in any package. The `vibe` branch migrated three of them and recorded no reason for leaving the rest.
- The rest of the `.ts` source is the platform, re-export and snippet code described under "What moved".
- `vibelang-runtime` 0.0.15 depends on `@effect/ai-anthropic` 4.1.6, which needs Effect 4.1.6, while the runtime declares `effect: ^4.1.0`. A Vite build of a module that imports `Experimental` from `vibelang-runtime` fails on Effect 4.1.1 (`Rolldown failed to resolve import "effect/ai/WorkloadIdentity"`). The fork moved to 4.1.6.
- The `vite-plugin-foldkit` build-id tests took up to 2.6 of their 5 allowed seconds and timed out in one earlier run (see above); the cause is not profiled.
- `pnpm check`'s lint, dead-code and end-to-end browser steps were not run for this page.

## Reproduce

This recipe needs Linux x86-64: it packs the compiler as `vibelang-linux-x64` with the Linux x86-64 formatter plugin. Start in an empty directory, with Git, Go, Bun, Node 24 and pnpm 11. The file counts and test results on this page were measured at Foldkit commit `c1d4d3ee09293d770eff3169b9faaab831b0f0bf`; check that commit out, not the moving `vibe-alpha` branch.

Save the block as `reproduce.sh` and run `sh reproduce.sh`. Its first line stops it at the first failing command; the last command exits with the test run's status.

```sh
set -eu
git clone https://github.com/smithersai/vibelang
cd vibelang
git checkout 21ea99419129c76bb219dac6757f6efee3bca6cb
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
sh scripts/build-vibelang.sh
typescript/built/local/tsc -p packages/runtime/tsconfig.json
cd ..

git clone https://github.com/smithersai/foldkit
git -C foldkit checkout c1d4d3ee09293d770eff3169b9faaab831b0f0bf
mkdir -p foldkit/.vibelang-toolchain
(
set -eu    # stop at the first failure, so an empty $S never names a path outside staging
T=$PWD/foldkit/.vibelang-toolchain
S=$(mktemp -d)    # private staging; nothing outside it is removed or overwritten
for p in runtime vite unplugin; do (cd vibelang/packages/$p && npm pack --pack-destination "$T"); done
# The compiler tarball carries the local dprint plugin zip its manifest names.
(cd vibelang/packages/compiler && npm pack --pack-destination "$S")
mkdir "$S/c"
tar xzf "$S/vibelang-0.0.15.tgz" -C "$S/c"
mkdir "$S/c/package/native"
cp vibelang/packages/compiler/native/dprint-plugin-vibelang-linux-x86_64.zip "$S/c/package/native/"
node -e "const f=process.argv[1],p=require(f);p.files.push('native/dprint-plugin-vibelang-linux-x86_64.zip');require('fs').writeFileSync(f,JSON.stringify(p,null,2))" "$S/c/package/package.json"
(cd "$S/c/package" && npm pack --pack-destination "$T")
mkdir -p "$S/n/bin"
cp vibelang/packages/compiler/native/vibelang "$S/n/bin/"
echo '{"name":"vibelang-linux-x64","version":"0.0.15","os":["linux"],"cpu":["x64"],"files":["bin"]}' > "$S/n/package.json"
(cd "$S/n" && npm pack --pack-destination "$T")
rm -rf "$S"
)    # leaves five tarballs in foldkit/.vibelang-toolchain

cd foldkit
pnpm install --no-frozen-lockfile    # tarball checksums differ per build
pnpm -F foldkit -F @foldkit/node -F @foldkit/vite-plugin -F @typing-game/shared build
pnpm -F @foldkit/ui -F @foldkit/markdown -F @foldkit/devtools -F @foldkit/devtools-mcp -F @foldkit/oxlint-plugin build
pnpm -r typecheck
pnpm typecheck:scripts
npx vibelang-format --check
pnpm -r --workspace-concurrency=1 --no-bail --filter './examples/*' --filter './packages/*' --filter './packages/typing-game/*' run --if-present test
```

The last line adds `./packages/typing-game/*` to the filters of Foldkit's own root `test` script, which selects only immediate children of `packages/` and so skips the typing-game client and server. It runs one workspace at a time and keeps going past a failing one, as the numbers above were measured, so it prints every suite's summary; in the measured run it exited 0. `packages/examples-e2e` has no `test` script; its Playwright suite is `test:e2e` and was not run.

The table under "What moved" is the output of this pipeline, run in the checkout before `pnpm install`. Each row is a group, then VibeLang files and lines, then TypeScript files and lines; `TESTS` counts the test files of every group.

```sh
git ls-files -- packages examples scripts \
  | grep -E '\.(vibe|vibex|ts|tsx|mts|cts)$' | grep -vE '\.d\.[mc]?ts$' \
  | while IFS= read -r f; do printf '%s\t%s\n' "$(wc -l < "$f")" "$f"; done \
  | awk -F'\t' '
      { n = $1; f = $2; split(f, p, "/")
        g = p[1] == "packages" ? p[2] : p[1]
        if (g == "devtools-mcp") g = "devtools"
        if (g == "node" || g == "create-foldkit-app") g = "markdown"
        l = f ~ /\.vibex?$/ ? "vibe" : "ts"
        api = f ~ /^packages\/foldkit\/src\/test\/[^\/]+$/ && f !~ /\/vitest-setup\.ts$/
        k = (f ~ /\.(test|spec|fixture)\./ || (!api && f ~ /(^|\/)(test|tests|fixtures|e2e)\//) || g == "examples-e2e") ? "test" : "src"
        if (k == "test") { tf[l]++; tl[l] += n; next }
        F[g, l] += 1; L[g, l] += n; F["ALL", l] += 1; L["ALL", l] += n; G[g] = 1 }
      END { for (g in G) printf "%s\t%d\t%d\t%d\t%d\n", g, F[g,"vibe"], L[g,"vibe"], F[g,"ts"], L[g,"ts"]
            printf "ALL\t%d\t%d\t%d\t%d\n", F["ALL","vibe"], L["ALL","vibe"], F["ALL","ts"], L["ALL","ts"]
            printf "TESTS\t%d\t%d\t%d\t%d\n", tf["vibe"], tl["vibe"], tf["ts"], tl["ts"] }' \
  | sort
```

The test numbers are the summaries each package's test command prints. The build-id timings come from `npx vitest run test/build.test.ts --reporter=verbose` in `packages/vite-plugin-foldkit`. In an earlier run without `--workspace-concurrency=1`, with four workspaces in parallel, `mountViewState.test.ts` and the real-`oxlint` integration test timed out under load and passed when run alone; that run was not repeated. The test-file audit in the previous section applies the table's test-path rule to both ends of each change, in the same checkout:

```sh
audit() {
  git diff --name-status "$1" "$2" | awk -F'\t' '
    function t(f) { return f ~ /\.(test|spec|fixture)\./ || f ~ /^packages\/examples-e2e\// ||
      (f ~ /(^|\/)(test|tests|fixtures|e2e)\// && !(f ~ /^packages\/foldkit\/src\/test\/[^\/]+$/ && f !~ /\/vitest-setup\.ts$/)) }
    t($2) || t($NF)'
}
audit df0566bb7e6eafa282858078954a95506c236b11 c1d4d3ee09293d770eff3169b9faaab831b0f0bf
audit b702a5efbb74bebc056b798b414ddb923a82fbd5 df0566bb7e6eafa282858078954a95506c236b11 | grep '\.test\.ts$' | cut -c1 | sort | uniq -c   # 66 A, 303 M
audit b702a5efbb74bebc056b798b414ddb923a82fbd5 df0566bb7e6eafa282858078954a95506c236b11 | grep -v '\.test\.ts$' | cut -c1 | sort | uniq -c   # 77 A, 36 M, 5 R
git rev-list --count b702a5efbb74bebc056b798b414ddb923a82fbd5..df0566bb7e6eafa282858078954a95506c236b11   # 438 commits on vibe
P='\.(skip|skipIf|runIf|todo|only|fails)\b|\bx(it|test|describe)\(|(skip|todo): *true'
D=$(mktemp -d) && for c in b702a5ef c1d4d3ee; do git grep -E "$P" $c -- packages examples | sed "s/^$c://" | sort > "$D/$c"; done
diff "$D/b702a5ef" "$D/c1d4d3ee" && cut -d: -f1 "$D/c1d4d3ee" | uniq -c   # no difference; 35 lines in 7 files
for f in $(cut -d: -f1 "$D/c1d4d3ee" | uniq); do git diff b702a5ef c1d4d3ee -- "$f" | grep -E '^[-+][^-+]'; done   # only imports and source paths (one path line rewrapped)
```
