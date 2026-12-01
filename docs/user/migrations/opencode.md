# opencode on VibeLang

`smithersai/opencode` is a fork of opencode, an Effect TypeScript monorepo for
an AI coding agent. Its `vibe-alpha` branch moves most Effect modules to
`.vibe` files and runs opencode's own test suites on that code. This page
records what moved, which suites pass on the migrated code, and what still
fails. Every number below comes from a command run on 2026-12-01 in a
4 vCPU Linux x64 container with Bun 1.4.4.

## Revisions

- Upstream opencode: `891a020bcc935457a34585a6d6a0ea6fb5b92eec` ("fix(ci): import
  passwordless macOS signing certificate (#59768)"), the fork point of the
  migration.
- Fork: `smithersai/opencode` branch `vibe-alpha` at
  `77a4a6d5c8d1b1a52e09fb23e967d091cc95313d`.
- Toolchain: VibeLang `0.0.15` built from `smithersai/vibelang` commit
  `98c3b01289a95908b97296d8cff3c97c471463c0` (compiler, runtime, unplugin and
  vite packed as local archives).

## What moved

Source files under `packages/`, excluding tests, generated declarations and
the committed emitted JavaScript in `.vibelang/js`:

| Kind | Files | Lines |
| --- | ---: | ---: |
| `.vibe` | 938 | 160,272 |
| `.vibex` | 22 | 14,898 |
| `.ts` | 2,206 | 273,903 |
| `.tsx` | 698 | 160,853 |

The `.ts` that remains is mostly UI code (Solid `.tsx`), tests, build scripts,
and each migrated module's `.platform.ts` twin, which holds the Node and Bun
calls a `.vibe` file may not make.

## Test suites on migrated code

Under the `vibelang/bun` preload, each import of a package's emitted
`.vibelang/js` module runs its `.vibe` source compiled at load time by the
pinned compiler, so these suites exercise the migrated modules.
`typecheck` is each package's own script; `bun run sidecars` first compiles
the `.vibe` sources with `vibelang -p` and fails on any VibeLang or
TypeScript error.

| Package | `.vibe` files (lines) | Remaining `.ts` (lines) | typecheck | Tests pass | Fail | Skip |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| app (unit + browser) | 35 (13,280) | 485 (127,885) | ok | 900 + 235 | 0 | 0 |
| codemode | 13 (5,406) | 37 (6,304) | ok | 1,464 | 0 | 0 |
| session-ui | 9 (6,935) | 121 (19,008) | ok | 321 | 0 | 0 |
| gui-plugins | 49 (9,995) | 779 (47,079) | ok | 242 | 0 | 1 |
| client | 6 (654) | 32 (15,136) | ok | 238 | 0 | 0 |
| desktop | 51 (6,175) | 86 (6,782) | ok | 215 | 0 | 4 |
| util | 10 (1,871) | 42 (3,168) | ok | 135 | 0 | 0 |
| httpapi-codegen | 1 (2,143) | 0 | ok | 101 | 0 | 0 |
| schema | 86 (5,727) | 20 (736) | ok | 95 | 0 | 0 |
| http-recorder | 11 (1,051) | 7 (860) | ok | 55 | 0 | 0 |
| plugin-browser | 7 (1,676) | 2 (85) | ok | 45 | 0 | 0 |
| plugin | 38 (6,277) | 50 (3,980) | ok | 38 | 0 | 0 |
| theme | 2 (601) | 10 (1,016) | ok | 3 | 0 | 0 |
| core | 312 (57,728) | 163 (21,344) | ok | 6,597 | 3 | 370 |
| ai | 121 (30,365) | 129 (6,459) | ok | 1,958 | 2 | 28 |
| protocol | 40 (4,668) | 5 (116) | ok | 12 | 1 | 0 |

Thirteen packages type-check and exit 0 on their test command. The largest
by migrated code is `app`.

What the suites check:

- core: 294 files over sessions (create, prompt, compaction, revert, runner
  retries, tool progress), every tool (read, edit, patch, shell, grep, glob,
  web fetch and search, subagents), permissions, configuration, MCP clients
  and OAuth, provider plugins, the SQLite event store and migrations, file
  locks, snapshots, the shell parser, and process and PTY management.
- codemode: a JavaScript sandbox, checked against test262 conformance
  extracts for arrays, dates, JSON, generators and control flow.
- app: the Solid web client's state, routing, session timeline and
  navigation; its browser suite runs the components in happy-dom.
- session-ui: markdown rendering, streaming and the worker protocol.
- gui-plugins: plugin addressing, policy, memory records and server heaps.
- client: the Effect and Promise SDK clients, reconnect, contention and event
  sharing.
- desktop: Electron windows, IPC transport, deep links, CLI install and the
  bundle configuration.
- schema and protocol: wire schemas, legacy event decoding and error codecs.
- util, http-recorder, httpapi-codegen, plugin, plugin-browser, theme:
  retries, process signals, cassette recording and redaction, generated HTTP
  clients, plugin hosting, and the browser tunnel.

## What still fails, and why

- Six failures in core, ai and protocol come from one cause. The
  `vibelang/bun` loader prints each compiled module's warnings to standard
  error, as documented for module loaders. Tests that spawn opencode and
  assert an empty standard error then see warnings such as `EK4831` (a class
  that extends `Context.Service`, which VibeLang writes as `service`). With
  that print disabled in a scratch copy of the loader, core's three failing
  files pass (29 of 29) and ai's Vertex test passes.
- ai's `recording-env.property` test and protocol's `value-only-codecs` test
  time out on this machine. Both were added by the migration and are not
  part of upstream opencode. Each child process compiles its project through
  the loader. With a 60-second timeout the protocol test passes; the ai test
  still exceeds 60 seconds.
- `simulation`, `server`, `cli`, `tui`, `sdk` and `stats` do not compile yet.
  `bun run sidecars` stops at `packages/simulation` with `EK0401` errors: the
  compiler's throwing-call checks reject plain code that calls
  `JSON.stringify` or a Schema encoder. The same check also rejects
  `packages/client/script/generate.vibe`. `server`, `cli` and `stats` have
  more of these. `tui` and `sdk` depend on them.

## Reproduce

The fork's README describes the toolchain steps. From an empty directory:

```sh
git clone https://github.com/smithersai/vibelang vibelang
(cd vibelang && git checkout 98c3b01289a95908b97296d8cff3c97c471463c0)
(cd vibelang/experiments && bun install --frozen-lockfile)
(cd vibelang/packages/runtime && bun install --frozen-lockfile)
(cd vibelang/typescript/tsc && go build -trimpath -o ../built/local/tsc ./cmd/tsc)
ln -sfn "$PWD/vibelang/experiments/node_modules/effect" vibelang/packages/runtime/node_modules/effect
vibelang/typescript/built/local/tsc -p vibelang/packages/runtime/tsconfig.json
git clone -b vibe-alpha https://github.com/smithersai/opencode opencode
cd opencode
sh script/vibelang-local-toolchain.sh ../vibelang 98c3b01289a9
bun install --frozen-lockfile
bun run sidecars   # exits 1 at packages/simulation; see below
bun run --silent vibelang -p packages/desktop/tsconfig.json --customConditions vibelang-source
(cd packages/app && bun run typecheck && bun run test)
(cd packages/core && bun run typecheck && bun run test)
```

The label argument is the 12-character prefix the `package.json` pins name.
The script also writes the archives' hashes into `bun.lock`, because the
compiler binary differs per machine. `bun run sidecars` generates every
table package's declarations before it stops at `packages/simulation`,
except `desktop`'s, which it visits later; the `vibelang -p` line generates
those. Replace `app` with any package in the table. `desktop` also needs
Electron's binary: run `node install.js` in its `electron` package if the
install skipped it. One of two `desktop` runs timed out once in
`electron.vite.config.test.ts` (30 s limit); the file passes alone in 23 s. ripgrep
must be on `PATH`, or core's search tests try to download it. Run the tests
as a user without root permission bypass, with local port 8080 free: core's
lock tests expect an unwritable directory to fail, and its GitLab OAuth tests
listen on port 8080. In a root container whose port 8080 is taken, wrap the
test command in a private network namespace with loopback up, and drop
`CAP_DAC_OVERRIDE`, `CAP_DAC_READ_SEARCH` and `CAP_FOWNER` with
`setpriv --bounding-set`.
