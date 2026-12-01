# Foldkit on VibeLang

Foldkit is an Elm-inspired UI framework built on Effect: a runtime, a virtual DOM, routing, an accessible component library, devtools, a Vite plugin, a Node host, a documentation website and 34 example apps, each with its own tests. Its migration to VibeLang lives on the `vibe-alpha` branch of [smithersai/foldkit](https://github.com/smithersai/foldkit/tree/vibe-alpha). This page records what moved, which of the project's own test suites run against the migrated code, and how to reproduce every number below.

## The project

- Upstream: [foldkit/foldkit](https://github.com/foldkit/foldkit), migrated from commit `b702a5efbb74bebc056b798b414ddb923a82fbd5` (2026-10-21, "docs: refine release and contributor guidance (#1736)").
- Migration branch: `smithersai/foldkit` `vibe` (pull request #1, 438 commits), continued on `vibe-alpha`.
- Toolchain: VibeLang 0.0.15 packed from `smithersai/vibelang` commit `21ea99419129c76bb219dac6757f6efee3bca6cb`, with Effect 4.1.6.

## What moved

Counts are tracked source files under `packages/`, `examples/` and `scripts/` on `vibe-alpha`, without generated declarations. `repos/effect`, a vendored Effect checkout, and the `comparisons/` and `internal/` benchmarks are left out. Test files are `*.test.*`, `*.fixture.*` and files under `test/` or `fixtures/` directories.

| Area | VibeLang files | VibeLang lines | TypeScript files | TypeScript lines |
| --- | ---: | ---: | ---: | ---: |
| `packages/foldkit` (runtime, DOM, routing, server rendering) | 98 | 34,579 | 147 | 9,539 |
| `packages/ui` (components) | 43 | 16,744 | 51 | 1,080 |
| `packages/website` | 298 | 35,984 | 468 | 13,703 |
| `packages/oxlint-plugin-foldkit` | 39 | 9,653 | 4 | 426 |
| `packages/vite-plugin-foldkit` | 9 | 3,518 | 17 | 2,586 |
| `packages/devtools`, `devtools-mcp` | 9 | 5,281 | 12 | 1,379 |
| `packages/typing-game` | 45 | 3,053 | 22 | 323 |
| `packages/markdown`, `node`, `create-foldkit-app` | 15 | 3,384 | 16 | 414 |
| `examples/` (34 apps) | 169 | 31,835 | 230 | 6,356 |
| `scripts/` | 3 | 3,014 | 15 | 4,792 |
| **All source** | **728** | **147,045** | **984** | **40,735** |

Most of the remaining TypeScript source is small by design: `index.ts` and `public.ts` re-export modules, `*.platform.ts` files hold the browser and Node calls a `.vibe` module may not make directly, and each package's `throwingCalls.ts` keeps the upstream throwing behavior of calls such as `Schema.decodeSync` out of plain VibeLang code. The website's TypeScript is mostly the snippet files its pages display. Tests stay TypeScript: 680 test files (145,347 lines) against 6 in VibeLang.

## The tests that run on migrated code

Every workspace package's own `test` script, run on `vibe-alpha`. The suites import the `.vibe` modules they test (99 of the 114 test files in `packages/foldkit` name a `.vibe` module directly; the rest reach them through `index.ts`).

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

Altogether 45 suites exit 0: 425 Vitest files with 7,412 passing tests, plus the typing-game server's 3 `node --test` tests. Nothing was skipped or weakened to get there: the skipped tests above are skipped in the project's own sources, and no test file changed on `vibe-alpha`. The earlier migration branch adapted 368 test files, mostly import paths (`./index.js` to `./index.vibe`) and some Effect 4.1 API changes; those edits predate this page and are listed by `git diff b702a5ef vibe -- '*.test.ts'`.

## What changed to get green on VibeLang 0.0.15

The `vibe` branch was migrated with VibeLang 0.0.13 and Effect 4.1.1. With 0.0.15, `packages/foldkit` alone reported 134 errors, so nothing built. The causes were language changes, not compiler defects:

- **Retired `callback` and `sync` input hatches (VIP-6).** `callback` and `sync` are Effect's own functions, so inputs after the function no longer fill its parameters. Every `callback` and `sync` call that passed inputs now captures their values in the closure, resume with Effects (`resume(succeed(value))`) and return cleanup as an Effect, as the upstream TypeScript did.
- **Throw tracking (VIP-4, VIP-40).** Plain VibeLang code may not call `Schema.decodeSync`, `Option.getOrThrow`, `JSON.stringify`, `runSync` or `toFixed`. Effect code uses the identity bridge `Effect.orDie(Effect.try({ try, catch: (cause) => cause }))`, which keeps a throw a defect. Plain code calls them through a package's `throwingCalls.ts`, so it still throws where upstream threw.
- **No trailing `!` for an empty requirement slot (VIP-3).** `string!Error!` is now `string!Error`.
- **Effect 4.1.6.** VIP-32 makes 4.1.6 the tested baseline that migrations upgrade to. Effect 4.1.6's Node server answers 503 while no request listener is attached, which exposed the Node host preparing its handler after it listens; the host now prepares the handler first.
- **Formatting.** The 0.0.15 formatter rewrote 113 files; `vibelang-format --check` passes.

## What remains

- No new modules moved in this pass. The migrate flow's agent steps were not run.
- Tests stay TypeScript, and the remaining `.ts` source is the platform, re-export and snippet code described above.
- `vibelang-runtime` 0.0.15 depends on `@effect/ai-anthropic` 4.1.6, which needs Effect 4.1.6, while the runtime declares `effect: ^4.1.0`. A Vite build of a module that imports `Experimental` from `vibelang-runtime` fails on Effect 4.1.1 (`Rolldown failed to resolve import "effect/ai/WorkloadIdentity"`). The fork moved to 4.1.6.
- `pnpm check`'s lint, dead-code and end-to-end browser steps were not run for this page.

## Reproduce

From empty directories, with Go, Bun, Node 24 and pnpm 11:

```sh
git clone https://github.com/smithersai/vibelang && cd vibelang
git checkout 21ea99419129c76bb219dac6757f6efee3bca6cb
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
ln -sfn "$PWD/experiments/node_modules/effect" packages/runtime/node_modules/effect
sh scripts/build-vibelang.sh
typescript/built/local/tsc -p packages/runtime/tsconfig.json
cd ..

git clone -b vibe-alpha https://github.com/smithersai/foldkit && mkdir -p foldkit/.vibelang-toolchain
T=$PWD/foldkit/.vibelang-toolchain
for p in runtime vite unplugin; do (cd vibelang/packages/$p && npm pack --pack-destination "$T"); done
# The compiler tarball carries the local dprint plugin zip its manifest names.
(cd vibelang/packages/compiler && npm pack --pack-destination /tmp && rm -rf /tmp/c && mkdir /tmp/c \
  && tar xzf /tmp/vibelang-0.0.15.tgz -C /tmp/c && mkdir /tmp/c/package/native \
  && cp native/dprint-plugin-vibelang-linux-x86_64.zip /tmp/c/package/native/ \
  && node -e "const f='/tmp/c/package/package.json',p=require(f);p.files.push('native/dprint-plugin-vibelang-linux-x86_64.zip');require('fs').writeFileSync(f,JSON.stringify(p,null,2))" \
  && (cd /tmp/c/package && npm pack --pack-destination "$T"))
mkdir -p /tmp/n/bin && cp vibelang/packages/compiler/native/vibelang /tmp/n/bin/
echo '{"name":"vibelang-linux-x64","version":"0.0.15","os":["linux"],"cpu":["x64"],"files":["bin"]}' > /tmp/n/package.json
(cd /tmp/n && npm pack --pack-destination "$T")

cd foldkit
pnpm install --no-frozen-lockfile    # tarball checksums differ per build
pnpm -F foldkit -F @foldkit/node -F @foldkit/vite-plugin -F @typing-game/shared build
pnpm -F @foldkit/ui -F @foldkit/markdown -F @foldkit/devtools -F @foldkit/devtools-mcp -F @foldkit/oxlint-plugin build
pnpm -r typecheck && pnpm typecheck:scripts && npx vibelang-format --check
pnpm -r --filter './examples/*' --filter './packages/*' run --if-present test
```

The counts come from the tree of `vibe-alpha` (tracked files with `git ls-tree` and `wc -l`); the test numbers are the summaries each package's test command prints.
