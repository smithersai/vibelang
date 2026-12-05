# vibelang

> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.

0.0.16 is the early alpha. It supports the core `.vibe` language — the base Effect DSL and foundation for vibing your own domain languages on TypeScript — including VIP-1 to VIP-41 and VIP-74 to VIP-83 (`brand`, `schema data`, tagged `catch`, `api`, `defer`, `sql`, FFI, machine mode).
Features built from open proposals (`task`, `workflow`, and the `Experimental.Durable`, `Human`, `Eval`, `Scorer`, `Memory`, `Fuzz`, `FuzzSimulation` and `Test` modules)
need `"vibe": { "experimental": ["builtins"] }` in `tsconfig.json`. Without it the compiler reports `EK3013`.
[What is in the alpha](https://vibelang.sh/setup/alpha) has the detail. Report a bug in [Issues](https://github.com/smithersai/vibelang/issues/new/choose).

The Vibe compiler and language server. Vibe lets you vibe your own language on TypeScript, so domain code reads like a spec, runs on Effect, and keeps the TypeScript ecosystem. Its built-in `.vibe` language ships typed errors, services, `brand` types, structured concurrency, and experimental durable workflows, compiled to JavaScript with TypeScript declarations. `vibelang` checks `.vibe` and `.ts` files
together and emits JavaScript that runs on Effect 4. Enable `declaration`
to emit `.d.ts` files. Documentation:
[vibelang.sh](https://vibelang.sh).

Built project references retain native exports through TypeScript barrels. Their declarations keep the native twin's relative import names, and consumers resolve the corresponding `.vibe` or `.vibex` declaration outputs.

Every public JavaScript entry, including `vibelang/eslint`, `vibelang/oxlint`,
`vibelang/knip`, `vibelang/prettier`, `vibelang/format`, `vibelang/ast-grep`,
`vibelang/metro` and `vibelang/babel`, ships TypeScript declarations. Strict
TypeScript configurations can import these entries with `bundler` or `node16`
module resolution without local declaration shims. The Node and Bun preloads
remain side-effect imports for their respective runtimes.

## Start a project

```sh
bun create vibelang@latest my-app
# or
npm create vibelang@latest my-app
```

## Add VibeLang to an existing project

```sh
npm install --save-exact effect@4.1.6 vibelang-runtime
npm install --save-dev vibelang
```

The compiler and runtime declare the same exact `effect` peer dependency, so package
managers can report an incompatible version during installation. Install exactly `effect@4.1.6`. The version is exact because the runtime reads
fiber internals and rejects other versions at load. Keep `@effect/platform-node`
and `@effect/vitest` at that same version when you use them. Existing projects
also need the `@effect/platform-node-shared` override. Follow
[the complete installation steps](https://vibelang.sh/setup/existing-project)
before adding those packages.

Generated JavaScript imports `effect` and `vibelang-runtime`, so both are runtime
dependencies. Point `vibe.config.json`, `tsconfig.json`, or `jsconfig.json` at your `.vibe` sources. Automatic discovery checks those names in that order in each directory before searching its parent; `-p path/to/config.json` selects an explicit file:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist",
    "rewriteRelativeImportExtensions": true
  },
  "include": ["src/**/*.vibe"]
}
```

| Command | What it does |
| --- | --- |
| `npx vibelang` | Check and compile the project in `tsconfig.json`, like `tsc` |
| `npx vibelang --watch` | Recompile on every save |
| `npx vibelang --lsp --stdio` | Run the language server for an editor |
| `npx vibelang agents init` | Set up Claude Code, Codex, opencode, Cursor and VS Code for `.vibe` files ([coding agents](https://vibelang.sh/setup/coding-agents)) |
| `npx vibelang --version` | Print the VibeLang and TypeScript versions |

`vibelang --ts-projection src/app.vibe < src/app.vibe` prints a JSON object
with virtual TypeScript in `text` and a source span map in `mappings`. Its
helper declarations ship as the types-only export `vibelang/prelude`. Source
tools can check that text with stock TypeScript beside the original source
when `vibelang`, `vibelang-runtime` and their pinned `effect` peer are installed.

For tests with Vitest, add [`vibelang-vite`](https://www.npmjs.com/package/vibelang-vite).

## Run .vibe modules in Node

```sh
node --import vibelang/register src/main.ts
```

`vibelang/register` lets Node import `.vibe` modules from source, so a
TypeScript entry point, a script, or a test that spawns `node` needs no `dist/`.
A committed loader record from `writeLoaderRecord` in `vibelang/project` can move with the checkout. It relocates recorded file paths and source-map sources while preserving emitted JavaScript bytes, including strings containing the old checkout path. Records from the older format are ignored and compiled again.

The first `.vibe` import compiles the project's `.vibe` files in the nearest
`tsconfig.json` above the module, once per process; every `.vibe` module of that
project comes from that compile. It checks and emits only `.vibe` sources
under the project's directory. Native TypeScript files supply types to those
modules, but their independent errors are not checked. A workspace package the project imports as
source only supplies types to it; that package's own compile checks it when
one of its `.vibe` modules loads. On a cold cache, the second project a process compiles starts the rest of the workspace's `.vibe` projects at once, one for each package the program's runtime dependencies reach, up to eight at a time, so a fresh checkout's start no longer pays for each project in turn. A project the tsconfig lists in `references`
supplies its types from its sources too, as in the editor, so no `vibelang -b`
has to build it first. Set `VIBELANG_PROJECT` to a tsconfig path to
choose another project, such as `tsconfig.test.json` for an example beside a
library; it compiles the modules in its directory, and a module of another
workspace package, such as a dependency linked to its source, still compiles
with that package's own `tsconfig.json`. When the project leaves a module out,
the loader looks for the tsconfig of the package that holds it, as
`vibelang/project` does below. A module keeps its source URL, so a `.ts` file imported
by both a TypeScript and a `.vibe` module loads once. A `module` declaration in
`main.vibe` is a module of its own, `main.vibe.text.js` beside it, which is not
on disk; the hook serves it from the same compile. Errors in the loaded source and project-wide errors are thrown at the import;
unrelated source diagnostics do not block a clean module. Warnings in the loaded source and project-wide ones,
including an Effect lint error that `ignoreEffectErrorsInTscExitCode` keeps out
of the build's exit status, print once per compile on standard error,
prefixed `vibelang/register:` (`vibelang/bun:` under Bun), and the module loads. The hook turns on Node's source-map support,
so a stack trace names `.vibe` lines. It uses `module.registerHooks` (added in Node 22.15).
Use Node 22.22.3 (22.x) or Node 24.11.1 or later for the synchronous loader fixes
needed by the runtime bridge. `VIBELANG_REGISTER_DEBUG=1` prints each project's
compile time with the time of each stage (the cache lookup, the snapshot of its
inputs, the compiler, reading its output, and the cache write), or that it came
from the cache, and at exit the time the hook took in all.

A long-running process compiles a project again when it imports a `.vibe`
module that changed after the project compiled, or that did not exist yet, so
a watcher that re-imports an edited file under a new URL gets its new code. The
errors carry a `code`, as Node's module errors do: `ERR_VIBELANG_COMPILE` when
the loaded source has errors or a project-wide error prevents compilation,
`ERR_VIBELANG_PROJECT` when no project includes the module, and
`ERR_VIBELANG_OUTPUT` when the project includes the module but supplies no loader output.

### The compile cache

A project's compile is cached on disk, so the next process that imports the same
project reuses it instead of compiling again. Cache lookup takes milliseconds;
it does not include loading Effect or the rest of process startup. One Linux x64
review run measured about 0.5 s for a warm Node start, including loading Effect,
with 38 ms spent reading the cache, versus 1.3 s with the cache disabled. These
are single-machine observations. `vibelang/register`,
`vibelang/bun`, `vibelang-vite`, and `vibelang-unplugin` share the cache. A
cached compile is reused only while all of these are unchanged:

| Input | What counts as a change |
| --- | --- |
| Sources | A file the compile read, by content; a dependency's file by size, modification time, and inode |
| Project files | A file added to or removed from a directory the tsconfig's `include` scans |
| Configuration | The tsconfig, every config it `extends`, and the configs its `references` name; for another workspace package's `.vibe` source in the program, that package's `tsconfig.json`, whose settings it is checked with |
| Packages | The `package.json` nearest each source, and the lockfiles and package-manager state (`node_modules/.modules.yaml`, `.package-lock.json`, and so on) in the project's directory and above |
| Compiler | The compiler file, and the native binary the `vibelang` launcher runs |

A failed compile is never cached, and neither is one whose sources changed
while it ran. Entries are written to a temporary file and renamed into place,
so any number of processes can share a cache directory.

| Setting | Effect |
| --- | --- |
| `VIBELANG_CACHE_DIR=<dir>` | Keep the cache in `<dir>` |
| `VIBELANG_DISABLE_CACHE=1` | Compile in every process; read and write no cache |
| Default | `vibelang-cache-<uid>` in the system's temporary directory, readable only by you |

If the directory named by `TMPDIR` does not exist or names a file, compiler scratch output and the default cache use its nearest existing parent directory. Importing a module leaves the application temporary path untouched. Explicit cache-directory options still name the exact directory to create.

The cache keeps one entry per project. It does not see a file that changes
module resolution from outside the project's `include` and outside
`node_modules`, or a `node_modules` link changed by hand rather than by a
package manager; edit the importing file, or delete the cache directory.

### Loader records

A cache starts empty in every CI run and every fresh checkout, so each such
process compiled every workspace package whose `.vibe` modules it reached,
even when the package's current JavaScript was committed under
`.vibelang/js/`: nothing proved that JavaScript current, and emit is
type-directed. A loader record is that proof. It is the loader's own compile
of a project, committed at `<project dir>/.vibelang/js/.loader/<tsconfig
name>.json`, with every input named by content rather than by timestamp:

| Input | What the record holds |
| --- | --- |
| Sources | The digest of each file the compile read, dependencies included |
| Project files | Each `include` directory's file names |
| Configuration | The digests of the configs the cache tracks |
| Packages | The digests of the nearest `package.json` files and of the lockfiles from the project's directory up to the workspace's |
| Compiler | The digest of the native binary |

Paths are relative to the workspace, the nearest directory at or above the
project that holds a lockfile, so a record holds in any checkout. On a cache
miss, a loader checks the record input by input, about 150 ms for a workspace of
five packages and 3,000 files; when all hold it uses the recorded result and
caches it, and when any differs it compiles as before. A record only ever
saves a compile: a stale one costs nothing but the compile.
`VIBELANG_DISABLE_CACHE=1` turns records off too.

A stale record is compiled once, not once per process. The first
`vibelang/register` process that finds the record stale takes a lock,
`<project dir>/.vibelang/loader/<tsconfig name>.json.lock`, compiles, and
writes a refreshed record beside it,
`<project dir>/.vibelang/loader/<tsconfig name>.json`. Processes that find the
lock taken wait for it, then load the refreshed record, so test children
started together, or each with a `TMPDIR` of its own, share one compile. The
refreshed record is checked by content like the committed one, so no process
loads output its sources no longer match; after another edit, the next process
refreshes it again. A lock whose owner died on this host, or older than ten
minutes, is taken over. When the compile fails, each waiting process compiles
on its own and reports the errors. The directory holds a `.gitignore` of its
own and lies outside `.vibelang/js`, so it is neither committed nor packed. The
committed record is left as it was: `checkLoaderRecord` still reports it stale
until you write it again.

A record names each `package.json` its compile read, so a build step that
rewrites `package.json` files writes its records after that rewrite.
`checkLoaderRecord` checks a record against the current tree and returns
`{ modules }`, or the `{ miss }` a cold loader would see. To write a record
after changing a package:

```sh
node -e 'import("vibelang/project").then(p => console.log(p.writeLoaderRecord({ project: process.argv[1] })))' packages/protocol/tsconfig.json
```

A project with a type error gets no record.

A private project compile that fails checking or declaration serialization leaves existing compatibility declarations unchanged: it creates no sidecars and removes no previous layout. Sidecar writes and cleanup are published only after checking and declaration serialization succeed. A loader can still serve an unaffected module from its private JavaScript output.

## Run eval suites

Default-export an `Experimental.Eval.suite` or an array of suites from a
`*.eval.vibe` or `*.eval.vibex` file. Enable `vibe.experimental: ["builtins"]`
in the project config. Use `vibelang eval --list` to list cases and
`vibelang eval [path...]` to run them against committed baselines.
The default run replays model recordings. Use `--live` to record missing
language-model calls and `--update` to write baselines beside the eval files.

## Run Playwright with .vibe modules

```sh
NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=vibelang/register" npx playwright test
```

The preload enables `vibelang-source` package exports and imports, preserving Node’s existing conditions. A workspace dependency can load its source before its default JavaScript is built.

The preload serves native imports from Playwright configurations and test
workers. Native stack frames keep their source locations even when the runner installs a custom stack formatter. Select a native configuration explicitly
with `--config playwright.config.vibe`. Keep Playwright's discoverable
`.spec.ts` test entries and import `.vibe` modules from them.

The same `NODE_OPTIONS` setting supports `node src/main.vibe` and Node child
processes that inherit the environment. The preload must run before the entry.

## Run .vibe modules in Bun

Imports and re-exports preserve source filenames containing spaces, `#`, `%` and Unicode text. Each compiled import resolves from its original source spelling. Written `.js` imports keep their native literal filename, including when the same module also imports a different percent-containing source filename.

The runtime preload does not replace Bun's built-in `bun check --no-script` checker. Check `.vibe` projects with `vibelang -b`, or use `bun run check` with a `"check": "vibelang -b"` package script. Migration setup translates supported forced Bun checker commands in any flag order and preserves their build mode and selected projects.

Use Bun `1.4.2` or newer for the runtime loader. Bun `1.3.13` can return an asset path instead of a module for computed imports that a plugin resolves, and Bun `1.4.0` can corrupt Unicode import paths.

```sh
bun --preload vibelang/bun src/main.ts
```

`vibelang/bun` is the same loader for Bun, through a runtime plugin: `bun run`,
`bun test`, and a `preload` in `bunfig.toml` (top level for `bun run`, under
`[test]` for `bun test`). It compiles each project once per process, or loads it
from the compile cache, honors `VIBELANG_PROJECT`, and throws the loaded source's errors and project-wide errors at the import. Bun 1.4.2 reads a source map only from a module it runs without transpiling, so
a stack frame names the `.vibe` line when the module's emitted JavaScript is ASCII and needs nothing from Bun's
transpiler. In any other module a frame names the `.vibe` file with the line of its compiled JavaScript. `bun
test` discovers only its own test file names, so a Bun suite is a `.test.ts`
file that imports `.vibe` modules. The preload reads a module's imports when
Bun first resolves it by path (the entry, a relative or absolute import), and
leaves a bare specifier to Bun; `VIBELANG_BUN_DEBUG=1` prints how many
resolutions reached it.

A package may name its emitted JavaScript, committed under
`.vibelang/js/`, as its `default` export, for consumers that
load no plugin, such as the `bun build` CLI and plain `node`. Both loaders run
the source instead: `vibelang/register` follows the output’s source map or
generated source header, and `vibelang/bun` loads a re-export of that
source, so it has one instance whichever way it is imported. A mapless mirrored
path redirects only when one source matches the project’s inherited `jsx` mode;
ambiguous siblings leave the emitted module in place. The Bun re-export preserves
live named and `default` bindings, and adds no `default` to a source that lacks one. With the
package's [loader record](#loader-records), a process with a cold cache runs
that source from the recorded compile instead of compiling the package. Export inspection lives in the packaged
`bun-export-surface.mjs` helper, independently of Bun module registration and
resolution, and checks the namespace without executing the source.

The Bun preload resolves a missing `.ts` import to its sibling `.vibe` source
when the import is relative, absolute or mapped by `paths` in `tsconfig.json`.
A native launcher or test can retain a literal import after migration. Existing native files keep their priority.
Alias lookup keeps the config's inherited paths and substitution order. This
runtime fallback does not change the compiler's handling of written `.ts` imports.
The command-line entry itself must name an existing file; update that path when
migrating the entry.

For computed dynamic imports, use a relative or absolute source path, such as
`const name = "./src/feature.vibe"; await import(name)`. The preload does not
resolve a computed bare alias such as `import(alias)` where `alias` is
`"@/feature.ts"` to its migrated `.vibe` sibling; use a literal alias import
instead. Bun can invoke runtime resolver hooks for computed `.ts` aliases;
this fallback requires the preload's rewrite of literal imports. For computed
extensionless bare aliases, Bun does not invoke runtime resolver hooks;
see this [Bun runtime limitation](https://github.com/oven-sh/bun/issues/40579).

## Bundle .vibe modules with Metro

Save the config as `metro.config.cjs` in a package whose `package.json` has
`"type": "module"`, which a VibeLang app has; a `metro.config.js` there is
loaded as an ES module, where `require` is not defined.

```js
// metro.config.cjs
const { getDefaultConfig } = require("expo/metro-config") // or @react-native/metro-config
const { withVibeLang } = require("vibelang/metro")

module.exports = withVibeLang(getDefaultConfig(__dirname))
```

`withVibeLang` takes a Metro config, a promise of one, or a function that
returns either. It adds `vibe` to `resolver.sourceExts`, after TypeScript's
extensions, and sets `vibelang/metro` as `transformer.babelTransformerPath`. The
app's own Babel transformer, the one the config named or Metro's default, still
transforms every module: for a `.vibe` module it receives the module's
JavaScript from the project's compile, and the syntax tree it returns is moved
back to `.vibe` positions, so the bundle's source maps name `.vibe` lines.
Metro's transform cache keys a module by its own text, but a `.vibe` module's
JavaScript also depends on the modules it imports: after a change that alters
how an importer compiles, restart Metro with `--reset-cache`.

A `module` declaration compiles to a module of its own, `main.vibe.text.js` for
`module text` in `main.vibe`, which is not on disk, and Metro bundles only files
it found when it started. So `withVibeLang` writes a stand-in for each
declaration in the `.vibe` and `.vibex` files under `projectRoot` and
`watchFolders`, outside `node_modules` and dot directories, at
`node_modules/.cache/vibelang-metro` in the project root. The resolver sends a
declaration's name to its stand-in, and the app's transformer receives the
declaration's JavaScript under the output's own name beside the `.vibe` file,
as it would a sibling `.ts` file. Wrap the config Metro runs, watch folders
included. Metro reports a declaration added after it started by name: restart
Metro to bundle it.

## Read .vibe modules from Babel and other one-file tools

A tool that parses one file at a time cannot read a `.vibe` module's source.
Babel reads it through the `vibelang/babel` preset:

```js
// babel.config.cjs
module.exports = { presets: ["babel-preset-expo", "vibelang/babel"] }
```

The file is `babel.config.cjs` for the same reason as `metro.config.cjs`.

The preset parses a `.vibe` module from its project's JavaScript and moves the
syntax tree back to `.vibe` positions, so the React Compiler checks and
memoizes the module, and its diagnostics name `.vibe` lines. A tool called as
`transform(filename, text, options)`, such as oxc-transform-react, takes
`toolArguments(filename, text, options)` from `vibelang/emit`, which replaces a
`.vibe` module's source with its JavaScript. Both read the module's source from
disk: text that differs, such as JavaScript a bundler plugin already compiled,
passes through unchanged.

## Compile projects from a tool

`vibelang/project` is the whole-project compile that `vibelang-vite`,
`vibelang-unplugin`, `vibelang/register`, and `vibelang/bun` share. `projects({
root, project, compiler })` serves each `.vibe` module from one compile per
tsconfig. A module compiles under the tsconfig that holds it, found as TypeScript's language
service finds it: each config from the module's directory up to its package's,
nearest first, each followed by its `references`. A composite referenced project must list
the source among its roots, as TypeScript requires. The loader additionally
discovers closed sibling projects. When none of those holds the
module, a `tsconfig.json` elsewhere in the package does, such as a
`worker/tsconfig.json` that includes `../db`: the first by path that lists the
module, else the first by path that imports it. Sibling discovery does not enter
nested packages. Custom-named configs must be selected explicitly or referenced. `project` stands for
the config of `root`'s own directories. When `project` sits above or beside `root`, as a
nested Vite root's `../tsconfig.json` does, it compiles from its package's directory instead, so every module it includes
loads, inside `root` or not. `load(file)` returns
the module's JavaScript, its source map, and its source diagnostics and project-wide diagnostics, for a
`.vibe` file or for the output of one of its `module` declarations,
`main.vibe.text.js` beside `main.vibe`, which `moduleDeclarationSource(path)`
recognizes;
`invalidate()` makes every project compile again on its next load, or load from
the cache when nothing changed. A compile runs `vibelang -p <tsconfig>
--loader-root <root>`, which type-checks and emits only the `.vibe` files under
`root` (under the package's directory, for a project above or beside `root`), the modules it serves; the project's `.ts` files only supply types. When the compiler is the `vibelang` launcher, the compile
runs the native compiler the launcher would run, without starting Node for it.

The public `compileProjectSync` and `projectBackend().compile` results include
errors and warnings from every project input, including native TypeScript
files. Their output maps contain the project’s own `.vibe` modules. Public
compiles use a separate cache from loader compiles and never reuse a narrowed
loader record. `errors` holds the errors that fail a `vibelang -p` build;
an imported Effect lint error that the plugin's `ignoreEffectErrorsInTscExitCode`
keeps out of the build's exit status is reported in `warnings` instead, so it
fails no module load. A warning never fails a load either: an imported Effect
warning that makes `vibelang -p` exit non-zero, as it does unless
`ignoreEffectWarningsInTscExitCode` is set, is in `warnings`. Suggestions are
in neither list. `compileProjectSync`, `projectBackend`, and
`projects` take `cache: false` to turn the cache off, or `cache: { directory }`
to move it.

Asynchronous project compiles preserve Unicode file names and diagnostic text,
including in large compiler output.

Await `close()` on the object returned by `projectBackend` or `projects` when
the tool stops using it. It gives an active compile 500 ms to finish, sends
`SIGTERM`, and after another 500 ms sends `SIGKILL` and closes its output
pipes. It waits for the child and releases its handles before resolving.
Repeated `close()` calls are safe; later `compile()` or `load()` calls on
that object reject. Create a new backend for a later build.

`projectImports({ project })` lists a project's module graph without
type-checking it: `files` is every file of the program, and `imports` is every
import its `.ts` and `.vibe` files write, as `{ importer, specifier, file }`
with the file the compiler resolved the specifier to, `.vibe` files included.
Type-only imports are listed too; a tool that needs only run-time edges reads
the importer's syntax. `errors` holds the diagnostics that stopped the compiler
from reading the project, such as an unknown compiler option. A dependency
checker or a circular-import guard reads this graph instead of resolving
`.vibe` specifiers itself.

```js
import { formatDiagnostic, projectImports } from "vibelang/project"

const { imports, errors } = projectImports({ project: "packages/app/tsconfig.json" })
if (errors.length) throw new Error(errors.map(formatDiagnostic).join("\n"))
for (const { importer, specifier, file } of imports) console.log(importer, specifier, file)
```

## Tools that read source files

A snippet builder or documentation tool reads source text with `vibelang/source`:

```js
import { readFileSync } from "node:fs"
import { listSources, resolveSource } from "vibelang/source"

const files = listSources("snippets")
const file = resolveSource("snippets/example.ts")
if (file === undefined) throw new Error("Missing snippet")
const text = readFileSync(file, "utf8")
```

`listSources(directory)` returns sorted absolute paths for immediate `.ts`,
`.tsx`, `.vibe` and `.vibex` source files. It excludes declaration outputs,
including compatibility sidecars, and directories; file symlinks are followed.
Call it for each snippet directory the tool owns.

`resolveSource(file)` prefers an existing exact file. Only an absent `.ts`
or `.tsx` source name tries its `.vibe` or `.vibex` sibling. Missing files
and directories return `undefined`; other filesystem errors propagate.
Declaration paths never redirect. This is an opt-in source-text lookup:
module imports retain the compiler's ordinary resolution rules.

Check native snippets with `projectBackend().compile(project)` from
`vibelang/project`, using the returned `files` to confirm each selected
source was checked and `errors` to associate diagnostics with its resolved
path. Diagnostics retain `TS` or `EK` codes and one-based source positions.
An expected-error snippet must have its own error; a missing source,
configuration error or compiler failure must fail the build separately.
Recognize expected-error names in both languages, such as `.error.ts` and
`.error.vibe`. Keep warning policy explicit.

Use the project cache instead of a stamp based only on `.ts` names or mtimes;
it tracks native sources, dependencies, configs and compiler changes. Await
`close()` when finished. Module loader hooks do not change `readFile` or
directory enumeration.

`findBinary()` from `vibelang/binary` returns the path of the native compiler: `VIBELANG_BINARY`, a checkout's build, or the installed platform package. If no compiler is installed, it throws an error with code `ERR_VIBELANG_BINARY`. The override must select a compiler executable; selecting the package's JavaScript launcher reports an error instead of starting it recursively.

`isVibeLangFile(file)` says whether a file is VibeLang source: a `.vibe` or `.vibex` file, or a TypeScript source whose first line is `// @vibe`. `hasVibeDirective(file, text)` answers from text you already hold. Virtual module IDs containing a NUL byte are not filesystem paths: `isVibeLangFile(file)` and `fileHasVibeDirective(file)` return `false` without reading them.

## Editor support

This package ships the VS Code extension. In a project with `vibelang` installed:

```sh
code --install-extension node_modules/vibelang/editor/vibelang.vsix
cursor --install-extension node_modules/vibelang/editor/vibelang.vsix
```

The extension starts the project's own `vibelang` as the language server.

## Agent skill

The package ships an agent skill for writing VibeLang, `node_modules/vibelang/skills/vibelang/SKILL.md`: every form, rule and idiom of this version, with [measured token counts](https://vibelang.sh/vibelang-features/117-token-counts). Point an agent's instructions at it (D292). `npx vibelang agents init` copies it into a repository for Claude Code, Codex, opencode, Cursor and VS Code, with the language server and a check after each edit.

## Format .vibe files with dprint

For TypeScript filenames marked with `// @vibe`, use `vibelang format --check` or `vibelang format --write`. Default discovery and explicit paths include `.tsx`, `.ts`, `.mts` and `.cts`; unmarked TypeScript files stay unchanged.


The package ships a [dprint](https://dprint.dev) plugin for `.vibe` files. Use
dprint 0.64.3 or later for `npm:` plugin resolution. Add
it beside dprint's TypeScript plugin, and add `vibe` to `includes`:

```json
{
  "includes": ["**/*.{ts,vibe}"],
  "excludes": ["**/node_modules", "**/dist", "**/*.d.ts", "**/*.d.vibe.ts", "**/*.d.vibex.ts"],
  "plugins": [
    "https://plugins.dprint.dev/typescript-0.97.1.wasm@3be85494ff8141c412535e659cbe3d764ed3a740375c929be48393ed20a9d429",
    "npm:vibelang/dprint-plugin.json"
  ]
}
```

The `.d.ts`, `.d.vibe.ts` and `.d.vibex.ts` excludes skip the declarations the compiler regenerates beside each `.vibe` source on every build; without them `dprint check` fails after a build.

The formatter and `vibelang/prettier` recognize `.vibe` and `.vibex`. Include `**/*.{vibe,vibex}` in dprint's `includes`; `vibelang-format` discovers both by default. JSX in `.vibex` uses the host's TSX mode, keeping comments, text, entities and the comma in `<T,>` generic arrows.


`dprint fmt` and `dprint check` then format `.vibe` files with the
configuration's `typescript` settings, so they read like the project's `.ts`
files. See [Format with dprint](https://vibelang.sh/setup/formatting).

## Format with Prettier or a JavaScript API

Add `vibelang/prettier` to Prettier's `plugins`, or pass
`--plugin vibelang/prettier`. It recognizes `.vibe` and `.vibex` and
delegates the whole file to VibeLang's formatter. Prettier's `singleQuote`
and `printWidth` control the quote style and line width; other Prettier
layout options do not change the result.

`vibelang/format` exposes the same formatter to JavaScript integrations:

```js
import { formatSource } from "vibelang/format"

const formatted = formatSource(source, filePath)
```

`formatSource(text, filePath)` formats a supplied buffer, including an unsaved
file whose path is ignored or under `node_modules`. The full path selects the
repository's quote style and line width. A formatting error names the supplied
file path and preserves the underlying formatter message. File-scanning commands
`vibelang-format --write` and `vibelang-format --check` apply ignore rules
when selecting files. See [developer tools](https://vibelang.sh/setup/developer-tools#prettier-and-oxfmt)
for configuration formats and Oxfmt integration.

## Build an ast-grep grammar

`vibelang/ast-grep` exports `buildAstGrep(output)`, also available as
`vibelang-ast-grep [output]` (`--help` prints its usage). It compiles every shipped tree-sitter grammar
into one shared library and returns its absolute path. It requires a C
compiler; Windows developers use WSL. Register the library and the appropriate
`vibe` or `vibex` grammar in `sgconfig.yml`. See
[ast-grep setup](https://vibelang.sh/setup/developer-tools#ast-grep) for language
symbols, trust settings and rule migration.

## Lint .vibe and .vibex files with ESLint

`vibelang/eslint` is an ESLint parser for `.vibe` and `.vibex` files: it gives ESLint the
tree typescript-eslint gives for TypeScript, so the same rules and plugins
apply. Install `eslint` and `typescript-eslint` 8 beside `vibelang`:

```js
// eslint.config.js
import tseslint from "typescript-eslint"
import vibelang from "vibelang/eslint"

export default tseslint.config({
  files: ["src/**/*.{vibe,vibex}"],
  extends: [tseslint.configs.recommended],
  languageOptions: { parser: vibelang }
})
```

`.vibex` JSX has the same tree, tokens and tag references as TypeScript JSX.
Rules such as `react/jsx-key`, `react-hooks/rules-of-hooks` and
`solid/no-destructure` run on the source, including comments inside JSX.

Rules that need type information don't run on `.vibe` or `.vibex` files;
`vibelang --noEmit` checks types. For typed lint of `.ts` files that import
`.vibe` or `.vibex` modules, pass typescript-eslint the program `typedProgram` builds, in
which each `.vibe` module reads as its declaration:

```js
import { typedProgram } from "vibelang/eslint"

const parserOptions = {
  programs: [typedProgram({ project: "tsconfig.json", tsconfigRootDir: import.meta.dirname })]
}
```

Without `project`, `typedProgram()` discovers the nearest `vibe.config.json`,
`tsconfig.json`, or `jsconfig.json`, in that order per directory, starting at
`tsconfigRootDir` (the working directory by default). An explicit `project`
selects that config file.

The
[Devtools page](https://vibelang.sh/getting-started/012-devtools) lists the node types of VibeLang's own forms
and shows the whole configuration.

## Run Oxlint's native rules

`vibelang/oxlint` runs native Oxlint rules on a temporary TypeScript projection
of `.vibe` and `.vibex` sources, then maps diagnostics back to the original
source. Reports on generated code are dropped. Migration setup wires this
through `node .vibelang/oxlint.mjs --vibe-native`; use the
[Oxlint integration](https://vibelang.sh/setup/developer-tools#oxlint) for
configuration and rule coverage. File-list runners also accept `--fix` for the
ESLint pass's fixes to selected authored source files; the native projection is
never fixed.

## Find unused code with Knip

`vibelang/knip` is a [Knip compiler](https://knip.dev/features/compilers) for
`.vibe` and `.vibex` files. It gives Knip a module's imports, re-exports, dynamic imports,
export names, JSX tag references and namespace member reads, from the compiler's ESTree, and the
`vibelang-runtime` import its JavaScript has. Knip takes a compiler only from a
configuration that is code. Default aliases such as `export default value`
retain their binding so Knip can report duplicate exports. Bracket access such as `Users["find"]` counts as a
namespace member read; an unknown computed key retains all namespace exports,
as Knip does for TypeScript:

```js
// knip.config.js
import vibelang from "vibelang/knip"

export default { compilers: { vibe: vibelang, vibex: vibelang }, ignore: ["**/*.d.vibe.ts", "**/*.d.vibex.ts"] }
```

When TypeScript barrels also write type-only relative `.js`/`.jsx` imports or re-exports pointing to `.vibe`/`.vibex` modules (for example `export type { Public } from "./model.js"`), use the exported `compilers` map so Knip resolves them to native source even when generated forwarding `.d.ts` sidecars are present:

```js
// knip.config.js
import { compilers } from "vibelang/knip"

export default { compilers, ignore: ["**/*.d.vibe.ts", "**/*.d.vibex.ts"] }
```

## How the package finds the native compiler

`vibelang` is a small Node launcher. In 0.0.13, the native compiler comes from one of six
optional dependencies, and npm installs the one that matches your platform:
`vibelang-darwin-arm64`, `vibelang-darwin-x64`, `vibelang-linux-arm64`,
`vibelang-linux-x64`, `@smthrs/cli-win32-arm64`,
`@smthrs/cli-win32-x64`. The launcher
runs `VIBELANG_BINARY` when set, then `native/vibelang` (`native/vibelang.exe` on Windows) beside the package in a
VibeLang checkout, then the platform package. If you installed with optional
dependencies omitted, reinstall without that option. The launcher forwards
arguments, standard streams, signals, and the exit status. Set `VIBELANG_BINARY` to the native compiler executable, not the package's `bin/vibelang` JavaScript launcher. The launcher and bundler backend reject that recursive override, including aliases of the launcher.

Package metadata is available through `vibelang/package.json`.

## License

Apache-2.0. The compiler is a modified version of the TypeScript 7 compiler
(typescript-go); see `LICENSE` and `NOTICE`.

## Develop the compiler

From the VibeLang repository root:

```sh
sh scripts/build-vibelang.sh      # writes packages/compiler/native/vibelang, typescript/built/local/tsc and dprint-plugin.json
packages/compiler/bin/vibelang --version
node --test packages/compiler/test/*.test.mjs
```

A checkout's launcher prefers `native/vibelang`, so projects that link to the
checkout use a rebuilt compiler without reinstalling.

### Watch source modules in Bun

With the `vibelang/bun` preload configured, `bun test --watch` reruns tests after an imported `.vibe` source changes, including through re-exports. `bun --watch --preload vibelang/bun src/main.ts` restarts an application after those changes. Each restart reads the changed source and reuses a cached compile only while its inputs remain unchanged.

### Bun test types

Install Bun's declarations before adding a `.test.ts` suite to the project:

```sh
bun add -d @types/bun
```

In the tsconfig that includes the tests, add `"bun"` to `compilerOptions.types` (the starter sets `types: []`):

```json
{ "compilerOptions": { "types": ["bun"] } }
```

Keep any existing type names in that array. Run `vibelang -p tsconfig.json` to check every selected project file, including native TypeScript tests selected by `include`. The preload checks and emits only the project's own `.vibe` files under its package directory, including sibling directories selected by that project's config. Selected native TypeScript files supply types to those modules, but their independent errors are not checked. Errors in the loaded `.vibe` module and project-wide errors fail its import; an unrelated `.vibe` module's errors do not. In `bunfig.toml`:

```toml
[test]
preload = ["vibelang/bun"]
```

For a module exporting `greeting(name)` as an Effect, create `src/greeting.test.ts`:

```ts
// TypeScript (.ts)
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { greeting } from "./greeting.vibe"

test("greeting", () => {
  expect(Effect.runSync(greeting("Bun"))).toBe("Hello, Bun!")
})
```

Run `bun test`. Use `Effect.runPromise` in an async test when the Effect is asynchronous; provide any required services before running it.

The source loaders use the project program for type-directed emit, with the
same checking scope as the preload described above. Run
`vibelang -p tsconfig.json` to check every selected project file.

In a mixed migrated package, emitted native TypeScript entries under `.vibelang/js` resolve back to their original sources under the Node and Bun source hooks. Relative source imports and package imports therefore share module instances.

Bundler and loader compiles preserve the project declaration layout under `vibe.sidecarDir`, including inherited settings. Returned source maps continue to name the original source files.

### Bundlers loaded by Bun tests

A runtime loader does not configure a separate bundler. With Bun 1.4.4 or later,
preload `vibelang-unplugin/rolldown/register` or
`vibelang-unplugin/esbuild/register` to route literal ESM bundler imports
through their native adapters. The preload includes `vibelang/bun` and
shares its parsed source-import pass, so ordinary strings and type-only
imports keep their meaning. Use the explicit adapter for computed imports
or CommonJS calls. Literal bundle entry filenames remain unchanged.

## Last resort: keep TypeScript file names

Prefer the CLI, plugins, loaders and editor integrations above with `.vibe` or `.vibex` files. Only when a project cannot rename its TypeScript files, consider the experimental [TypeScript shim](https://vibelang.sh/setup/typescript-shim). It runs the compiler as `tsc`, but stock readers can accept a marked file with different meaning.

Loader diagnostics distinguish sources outside the compilation root from sources absent from a project. An outside source needs a containing root or its own package and project; a source excluded by `tsconfig.json` still receives `include` guidance.
