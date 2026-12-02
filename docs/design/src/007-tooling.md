# Configuration and tooling

Sources: [VIP-30](../vips/0030-config-files.md), [VIP-32](../vips/0032-effect-version.md), [VIP-34](../vips/0034-compiler-and-tooling.md), [VIP-38](../vips/0038-effect-lint-built-in.md), [VIP-39](../vips/0039-vibex.md), [VIP-59](../vips/0059-eval-declarations.md), [VIP-82](../vips/0082-machine-syntax-mode.md). Declaration output (VIP-27) is in [Functions](001-functions.md#declaration-output).

## Config files

```json
{ "extends": "./tsconfig.base.json", "compilerOptions": { "strict": true }, "vibe": { "effectGlobals": false, "effectModules": false } }
```

`-p <file>` reads that file, even when another config is beside it. `-p <dir>` reads the first of these that exists in that directory:

1. `vibe.config.json`
2. `tsconfig.json`
3. `jsconfig.json`

Without `-p`, search the current directory for the CLI, or the source file’s directory for the language server, then each parent. Stop at the nearest directory containing any of the three names; apply the order above there. Explicit file arguments bypass config discovery, as in `tsc`; combining them with `-p` is an error.

```sh
# repo/vibe.config.json and repo/packages/a/tsconfig.json exist
cd repo/packages/a
vibelang                       # packages/a/tsconfig.json
vibelang -p ../../vibe.config.json # the explicitly named file
```

`vibe.config.json` accepts every `tsconfig.json` field, `extends` included; `jsconfig.json` has TypeScript’s implied defaults. Ordinary relative paths, including relative `extends` entries, resolve from the config that declares them. A leading `${configDir}` in a supported path field instead expands from the selected project config’s directory, even when that field is inherited. Fields retain their TypeScript meaning with one deliberate file-kind exception: `moduleDetection` applies ordinarily to `.ts` and `.js`, but every source `.vibe` file is an external module before binding and checking, independently of imports and prelude switches ([Modules and the top level](001-functions.md#modules-and-the-top-level)). None of its values enables shared script globals in `.vibe`; ordinary module emission, host rules and incompatible-option diagnostics still apply. The added top-level `"vibe"` section holds VibeLang's options in any of the three files. Plain `tsc` rejects unknown `compilerOptions` (TS5023) but ignores unknown top-level keys, so a repository's own TypeScript tooling keeps working.

For example, TypeScript’s [`${configDir}` substitution](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html#the-configdir-template-variable-for-configuration-files) keeps the inherited output directory local to the selected project while the ordinary source path stays relative to the base:

```jsonc
// configs/base.json
{ "compilerOptions": { "outDir": "${configDir}/dist", "rootDir": "./src" } }
// app/tsconfig.json
{ "extends": "../configs/base.json" }
// Effective paths: outDir is app/dist; rootDir is configs/src.
```

`.vibe` and `.vibex` are supported source extensions: `files` may list them, and `include`, `exclude` and the default `**/*` treat `.vibe` as they treat `.ts` and `.vibex` as they treat `.tsx` ([below](#vibex)). A compatibility sidecar is an emit output: discovery selects the source ahead of its sidecar, while an explicit `files` input keeps native overwrite protection (`TS5055`). The required sidecar write is independent of `noEmit` and `declaration: false` ([VIP-27](../vips/0027-declaration-output.md#decision), amended).

```json
{ "include": ["src"] }
```

This includes `src/user.vibe` without also checking its stale `src/user.d.vibe.ts`. With `vibe.sidecarDir`, a sidecar under that directory whose source exists at the mirrored path is left out the same way. So is a [module body](001-functions.md#module-declarations)'s declaration written beside a sidecar, such as `src/main.vibe.parse.d.ts`, while its source declares that body ([VIP-40](../vips/0040-module-declarations.md#emit-declarations-source-maps)).

Declaration sidecars are emit outputs like `.d.ts`. Under [VIP-27’s native overwrite amendment](../vips/0027-declaration-output.md#amendment-native-overwrite-protection-2026-11-02), a sidecar found through `include` yields to its source and emit may overwrite it. Listing both the source and its sidecar explicitly in `files` keeps the sidecar as an input: emit reports `TS5055`, exits `1`, and leaves its bytes untouched. The same rule applies in the `vibe.sidecarDir` directory.

A non-relative import reaching a known compatibility declaration uses its available mapped source only when TypeScript's final resolved path is outside `node_modules`. This includes package exports, `paths` and package `#imports`. Apply `realpath` and `preserveSymlinks` first; a retained logical dependency path keeps its declaration and native module identity. The rule also applies to the effective `sidecarDir` map ([VIP-27's dated amendment](../vips/0027-declaration-output.md#amendment-an-opt-in-sidecar-directory-2026-11-01)). Explicitly selected declarations remain inputs subject to the ordinary overwrite guard.

Compatibility declarations preserve the actual module selected by a source import. An explicit `./tag.vibe` remains that module even beside `tag.ts`, including re-exports and inferred import types, in either layout ([VIP-27](../vips/0027-declaration-output.md#amendment-an-opt-in-sidecar-directory-2026-11-01)).

Relative imports in relocated sidecars resolve from the actual output location, including references to native TypeScript modules and mirrored VibeLang declarations. Another project's checker does not inherit the producer's `rootDirs`. Workspace package imports use the owning config to keep a relocated sidecar and its source as one module; published packages retain declarations. Compiler cleanup removes only unchanged alternate-layout declarations it previously generated for the compiling project, preserving another project's declarations, outputs still shared with another project, and declarations without ownership records. Migration setup removes superseded adjacent outputs in the same layout change and preserves existing scalar path inheritance and virtual roots.

Sidecar placement follows TypeScript 5.9's declaration layout, with `vibe.sidecarDir` taking the place of `declarationDir`: an explicit `rootDir` supplies the source root, a composite project defaults to its config directory, and otherwise the root is the common source directory. An imported source outside the compiling config's directory is emitted by that compiling project, under its own `sidecarDir` if set or beside the source otherwise; its nearest config is irrelevant. An explicit `rootDir` that excludes the source reports `TS6059`. Through a project reference, only the owning project writes the source's sidecar under its own `sidecarDir`. Migration setup gives configs compiling outside sources their own `sidecarDir` unless references already keep those sources with their owner, and pairs the output directory with the source root in `rootDirs`. Config-relative mirrored-path examples assume `rootDir: "."`; root inference follows this rule.

```jsonc
// base.json
{ "vibe": { "effectGlobals": false, "severities": { "EK0801": "off" } } }
// child config
{ "extends": "./base.json", "vibe": { "effectModules": false } }
// effective vibe section
{ "effectGlobals": false, "effectModules": false, "severities": { "EK0801": "off" } }
```

`extends` inherits `vibe` key by key: child keys win and missing keys come from the base. `severities` merges entry by diagnostic code ([VIP-30](../vips/0030-config-files.md#decision)). An `extends` array merges bases left to right, later entries winning, before applying the child, as in TypeScript.

Write VibeLang settings in the root `vibe` object ([VIP-30](../vips/0030-config-files.md#decision)):

| Key | Meaning |
| --- | --- |
| `vibe.effectGlobals` | Boolean; default `true`. Put Effect's functions in scope ([VIP-6](../vips/0006-effect-globals.md)); `false` turns the function globals off. Qualified calls such as `Effect.sleep` remain available when `vibe.effectModules` is `true`. |
| `vibe.effectModules` | Boolean; default `true`. Put Effect's modules in scope ([VIP-14](../vips/0014-effect-modules-in-scope.md)); `false` requires imports. |
| `vibe.sidecarDir` | String; absent by default. Move compatibility declarations from beside their sources to the mirrored directory described above ([VIP-27](../vips/0027-declaration-output.md#decision)). Relative paths use the declaring config; a leading `${configDir}` uses the selected config. An empty string names the declaring directory and overrides inheritance; only absence inherits. |
| `vibe.severities` | Object; default `{}`. Maps VibeLang's own warning codes and assigned imported `EK38xx` codes to `"error"`, `"warning"`, `"suggestion"` or `"off"` ([VIP-30](../vips/0030-config-files.md#decision), [VIP-34](../vips/0034-compiler-and-tooling.md#decision), [VIP-38](../vips/0038-effect-lint-built-in.md#decision)). |
| `vibe.experimental` | Array of strings; absent by default. `["builtins"]` opts in to what is built from the open built-in set, VIPs 55 to 73: `task` and `workflow` declarations and the `Experimental.Durable`, `Experimental.Human`, `Experimental.Eval`, `Experimental.Scorer`, `Experimental.Memory`, `Experimental.Fuzz`, `Experimental.FuzzSimulation`, `Experimental.Test` and `Experimental.Patterns` modules. Without it, a file's first use of one is `EK3013`. VIP-33's platform modules under `Experimental` need no opt-in. Another entry, or a value that is not an array, is `EK3007` ([VIP-30](../vips/0030-config-files.md#decision), clarified). |
| `vibe.syntax` | String; `"both"` by default. Selects which surface spellings are admitted ([VIP-82](../vips/0082-machine-syntax-mode.md)): `"both"` accepts human and machine forms together; `"human"` rejects machine shorthands (`ef`, `ef*`, `unint`, `intr`) with `EK3014`; `"machine"` rejects each human long form that has a machine spelling (`effect function`, `effect function*`, `effect` methods, `uninterruptible`, `interruptible`) with `EK3014`; a long form `ef` cannot spell, such as an effect function expression, stays. Override per CLI invocation with `--syntax=both\|human\|machine`. Any other value is `EK3007`. |

### Human and machine syntax conversion

`vibe convert --to=machine|human [--write | --check] [--indent=0|1] [--stdin-filepath=<path>] [files-or-dirs...]` (and `vibe format --mode=machine|human`) losslessly converts `.vibe` and `.vibex` files between human and machine representations ([VIP-82](../vips/0082-machine-syntax-mode.md)). Every conversion verifies exact AST, `module` body, and comment/JSDoc equivalence with `SameProgram` before printing or writing; syntax errors or equivalence mismatches exit non-zero and leave files unchanged.

For example, `"sidecarDir": ".vibe/declarations"` with `"rootDir": "."` uses `"rootDirs": [".", ".vibe/declarations"]` for stock TypeScript resolution. These settings have no runtime translation. With both prelude switches `false`, write explicit imports as in TypeScript:

```ts
import { Effect } from "effect"
export const result = await Effect.runPromise(Effect.succeed(42)) // 42
```

### Diagnostic settings

```json
{ "vibe": { "severities": { "EK0801": "error", "EK4609": "off", "EK38100": "warning" } } }
```

Keys are whole printed codes: `EK3801` and `EK38100` identify different rules. Only VibeLang's own warnings and assigned imported lint codes are configurable. A VibeLang error code, any interim code in the [transitional table](900-appendices.md#transitional-compiler-diagnostics), including warnings, or an unknown code is a config error (`EK3006`), including when set to `"error"` ([VIP-30](../vips/0030-config-files.md#decision), [VIP-38](../vips/0038-effect-lint-built-in.md#decision)). For example, `{ "EK0801": "off" }` is valid, while `{ "EK4701": "off" }` and `{ "EK4814": "off" }` both report `EK3006`.

| Code | Default | Trigger | Repair |
| --- | --- | --- | --- |
| `EK3006` | Error | A disallowed code or a severity entry whose value is not one of the four strings, whatever its JSON type | Remove the code or use a permitted value. |
| `EK3007` | Error | An unknown `vibe` key or a wrong-typed value other than a severity entry, including a non-object `severities` | Remove the key or supply its declared type. |

Merge `extends` before validating each effective severity entry. An invalid entry reports `EK3006` and contributes no override; valid entries and independent options still apply. An invalid child entry displaces its inherited entry without restoring it: fall back to the Effect language-service setting where applicable, then the default. Other inherited codes remain. Configuration errors keep their ordinary exit and emit consequences ([VIP-30](../vips/0030-config-files.md#decision)).

```jsonc
// Effective-entry recovery: base.json
{ "vibe": { "effectGlobals": false, "severities": { "EK0801": "error", "EK4609": "off" } } }
// child: EK3006 on "bad"; EK0801 uses its default; EK4609 and EK0508 stay off.
{ "extends": "./base.json", "vibe": { "effectModules": false, "severities": { "EK0801": "bad", "EK0508": "off" } } }
```

```jsonc
// Other invalid configurations:
{ "vibe": { "effectGlobal": false } } // EK3007: use effectGlobals
{ "vibe": { "effectModules": "no" } } // EK3007: use a boolean
{ "vibe": { "severities": { "EK0801": 1 } } } // EK3006: use a severity string
{ "vibe": { "severities": [] } } // EK3007: use an object
{ "vibe": { "severities": { "EK4701": "error" } } } // EK3006: remove the entry
```

For VibeLang's own diagnostics, `"error"` fails both `vibelang` and `vibelang lint` and participates in `noEmitOnError`; `"warning"` prints without changing exit status; `"suggestion"` is shown only by the language server ([VIP-34](../vips/0034-compiler-and-tooling.md#decision)). For every code, `"off"` reports nothing. To fail CI on an own warning, set it to `"error"`. Imported diagnostics instead use the [Effect lint host rules](#effects-type-aware-lint) below.

The retired `trustedPackages` key is ignored in `vibe` and supported legacy sections, with warning `EK3010`: remove it. Npm functions follow the same foreign-callable contract as local TypeScript, including `unknown` without `@throws`; use a signature contract or an explicit `Effect.try` bridge ([VIP-4](../vips/0004-throw.md#decision), amended).

Module resolution is as in TypeScript, with `.vibe` and `.vibex` beside `.ts` and `.tsx`: NodeNext `./user.js` can resolve to `user.vibe`. A written `./x.ts` keeps native substitutions, including `x.tsx` and `x.d.ts`, but never falls back to VibeLang source; no native candidate means `TS2307`. Migration never writes `moduleSuffixes`.

Written `./x.vibe` and `./x.vibex` imports follow the `.ts`/`.tsx` twin's source-extension checks, including `TS5097` for a value import without `allowImportingTsExtensions` or `rewriteRelativeImportExtensions`. Native option restrictions apply. `rewriteRelativeImportExtensions` rewrites JavaScript specifiers, not declaration specifiers ([VIP-27](../vips/0027-declaration-output.md#decision)).

### Declaration import spelling

Declaration import spelling follows TypeScript's source and tsconfig rules ([Declaration output](001-functions.md#declaration-output)). `declarationImportStyle` is retired: root `vibelang.declarationImportStyle` and `compilerOptions.vibelang.declarationImportStyle` are ignored with nonfatal deprecation warning `EK3011` for every value, including invalid values (VIP-30, amended). No replacement option or spelling codemod is needed.

A published package carries JavaScript and ordinary `.d.ts` files. Compatibility `*.d.vibe.ts` and `*.d.vibex.ts` sidecars serve source tools and do not ship; published type exports point at the build’s ordinary declarations.

### Legacy severity maps

Both historical paths, root `vibelang.diagnostics` and `compilerOptions.vibelang.diagnostics`, are recognized in `vibe.config.json`, `tsconfig.json`, `jsconfig.json` and extended configs. Each maps supported printed legacy diagnostic codes to `"error"`, `"warning"` or `"off"`; `"suggestion"` is a value of the modern map, not a legacy one. Legacy replacement and inheritance behavior remains: a child without a legacy section inherits the effective base section, and adding only modern settings leaves it active. An explicit child legacy section replaces the inherited legacy section as a whole, rather than merging diagnostic entries; even an empty object or `null` clears the inherited legacy settings. The modern `vibe.severities` map still merges entry by code.

Until migrated, a supported legacy setting still controls its legacy diagnostic unless an effective modern entry for the same diagnostic or its explicitly mapped port overrides it. A reused numeric spelling alone does not establish that identity: newly assigned release errors cannot be disabled through an old map. A release-only code such as `EK0801` is not valid in a legacy map.

Each legacy map reports migration warning `EK3009`. Setting `EK3009` to `"off"` hides only this warning; it does not validate, migrate or disable the supported legacy settings.

```jsonc
// A supported legacy setting keeps applying, while its migration warning is hidden.
{ "vibelang": { "diagnostics": { /* old floating-Effect code */ "EK4801": "off" } }, "vibe": { "severities": { "EK3009": "off" } } }
// The explicit modern floatingEffect port takes precedence over the old setting:
{ "vibelang": { "diagnostics": { /* old floating-Effect code */ "EK4801": "off" } }, "vibe": { "severities": { "EK3801": "error" } } }
// Alternative historical location, in a separate config:
{ "compilerOptions": { "vibelang": { "diagnostics": { /* old floating-Effect code */ "EK4801": "warning" } } } }
```

Plain `tsc` ignores the custom root keys, but reports `TS5023` for `compilerOptions.vibelang`; VibeLang's legacy compatibility does not change that.

<a id="vibex"></a>

## JSX source files: `.vibex`

A `.vibex` file is a `.vibe` file read with TypeScript's JSX language variant ([VIP-39](../vips/0039-vibex.md)). Every JSX production, and its scanning, checking and emit, is `.tsx`'s; every VibeLang production is `.vibe`'s; where they compete for `<` in expression position, `.tsx`'s reading wins. The source-visible differences from `.vibe` are VIP-39's clash rows 1–5 and 39: write `x as T` for `<T>x`, `<T,>` for a generic arrow (`effect <T,>`, `async <T,>`, `catch <E,>`), and a space in `a < /re/`.

The `jsx` options and pragmas mean what they mean for `.tsx`, read through the configuration discovery above. A project without `jsx` gets `TS17004` at an element and `TS6142` at an import of a `.vibex` file. Under `react`, `react-jsx` and `react-jsxdev`, TypeScript transforms the element; under `preserve` and `react-native` the element stays in the output for the framework's compiler.

Relative specifiers resolve as follows, after TypeScript's `exports`, `imports`, `paths`, `moduleSuffixes` and resolution-mode rules select a lookup; NodeNext still requires extensions where `.ts` and `.tsx` do:

| Specifier | Tries, in order |
| --- | --- |
| `./App`, `./App.js` | `App.ts`, `App.tsx`, `App.vibe`, `App.vibex`, `App.d.ts`, then JavaScript |
| `./App.jsx` | `App.tsx`, `App.ts`, `App.vibex`, `App.vibe`, `App.d.ts`, `App.jsx`, `App.js` |
| `./App.vibe` | `App.vibe`, `App.vibex`, `App.d.ts` |
| `./App.vibex` | `App.vibex`, `App.vibe`, `App.d.ts` |

## TypeScript spellings with VibeLang forms

These built-in warnings suggest an accepted VibeLang form without changing the meaning of TypeScript-style source. They are warnings by default and use `vibe.severities`, independently of the imported Effect lint table. VibeLang provides these suggestions as text; source changes are explicit. A manual rewrite should use a form whose meaning does not depend on a compiler option that another project compiling the same file may set differently: a `Schema.optional(S)` field becomes `name?: T | undefined`, which maps to `Schema.optional(S)` under either `exactOptionalPropertyTypes` setting, while `Schema.optionalKey(S)`, which no spelling maps back to under both, keeps its TypeScript form, and a struct field whose codec has its own `undefined` arm, such as `Schema.optional(Schema.Undefined)`, keeps its constant. A warning does not itself rewrite code, and a warning-only run exits zero. Untagged `Data.Error` has no equivalent tagged declaration: keep its library form rather than adding a tag. An unsupported legacy repair is retired, rather than treated as a language requirement.

In the `EK4834`, `EK4835` and `EK4836` rows, the call is the direct operand of bare `try` in effect code. Parentheses and erased TypeScript expression forms (`as`, `satisfies`, `!`) around it still leave it the direct operand; the call is recognized by its resolved symbol, so an import alias counts and a local binding that shadows `Effect` does not. An operand of `fork` in any form, of `join`, of `try.all`, `try.race`, `try.any` or `try.allSettled` or one of its elements, an argument of an Effect API, the head of a `catch`, and a stored or returned Effect are not direct operands, and these rows do not warn on them: `fork Effect.catch(e, h)` keeps recovery in the child ([`fork` and `join`](002-running.md#fork-and-join)), and `fork Effect.fail(e)` fails the child, not the caller.

| Code | Trigger | Repair |
| --- | --- | --- |
| `EK4830` | A class written with `Data.TaggedError("Name")` | Use `error Name { … }` only when its tag and class behavior are preserved. |
| `EK4831` | A class written with `Context.Service` | Use `service Name { … }`, preserving the key with `static readonly key`. A class the module exports, by `export` or an export list, becomes `service Name: Shape { … }` with its written shape, because the body form adds a public `Name.Shape` that its declaration output lacked. |
| `EK4832` | A `const` holding `Schema.Struct({ … })` | Use `schema Name { … }` where the field mapping and associated type are preserved; a `Schema.optional(S)` field is `name?: T \| undefined`. In a declaration-emitting project, preserve an own type written as `Schema.Schema.Type<typeof Name>`, private or exported, because a `schema` declaration prints `typeof Name.Type`. |
| `EK4833` | A written `Effect.Effect<A, E, R>` type, except an interface's `extends` element, which `A!E!R` cannot spell | Use the equivalent `A!E!R` spelling, preserving `never` slots and required parentheses. |
| `EK4834` | `Effect.succeed(v)` or `Effect.fail(e)` as the direct operand of bare `try` in effect code | Use the value `v` or `throw e`. |
| `EK4835` | `Effect.catch`, `Effect.catchTag`, or `Effect.catchTags` as the direct operand of bare `try` in effect code | Use a `catch effect` handler, with `match` on the failure for tag cases and a typed `throw` for unmatched failures. |
| `EK4836` | `Effect.provide` or `Effect.provideService` as the direct operand of bare `try` in effect code | Use a `provide` statement with Layers or `Key = value`, preserving operand evaluation order. |
| `EK4837` | A class written with `Schema.TaggedError`, except one with spread fields or a user-written static `_tag` | Use `schema error Name { … }` when the schema and tag are preserved; an ordinary `error` would lose the schema. |
| `EK4839` | An Effect `Match` chain with a supported finisher, or a direct `Option.match(value, handlers)` call | Use `match`, or a function returning `match` for `Match.type`, only for patterns and handlers whose tests and results are preserved. Direct `Option.match` keeps subject evaluation, handler construction, property reads and the selected callback in their original order. Effect-valued callbacks stay cold, and an explicit `try` runs only the selected callback's result, in its arm. A call whose handlers hold an `Effect.gen` or `Effect.fn` generator is reported after that generator is rewritten. Retain comments between arguments, and check unsupported patterns, handlers and return types before changing a `Match` chain. |
| `EK4841` | A schema `const` immediately followed by its matching `typeof Name.Type` alias | Use the corresponding `schema Name = …` declaration where the schema mapping preserves both exports. |
| `EK4842` | An Effect module imported under a conflicting JavaScript global name | Rename that import and its resolved uses, such as `Array as Arr`, only where emitted public types keep their meaning. |

When replacing an `Effect.Effect` type by hand, retain the shorthand's required parentheses: `Effect.Effect<number> | null` becomes `(number!!) | null`, and `Effect.Effect<A, E | Error>` becomes `A!(E | Error)`. These added parentheses disappear in declaration output. If declaration emission would also remove parentheses already written in the source, or the rewrite would lose type-argument comments, keep the TypeScript spelling to avoid that loss. A differently named Effect namespace is retained when rewriting would change its spelling in declaration output.

A native `Schema.TaggedError` class with spread fields, or a native `Data.TaggedError` or `Schema.TaggedError` class with a user-written static `_tag`, keeps its class form without an error-declaration warning. Ordinary fields retain their existing advisory eligibility.

The `EK4833` advisory treats a custom qualified alias named `Effect` as an equivalent spelling only when its resolved type is Effect's own `Effect` interface and its written arguments match that type's success, error and requirements slots. An omitted slot must resolve to `never`. An exact forwarding alias may qualify; aliases whose parameter order, defaults, wrapped slots, added requirements or union branches would change the repaired type retain their spelling without this advisory.

For example, the `EK4830` repair may replace this class with `error Missing { id: string }` while preserving `Fail(Missing { id: "x" })`:

```vibe es
// expect-warning: EK4830
class Missing extends Data.TaggedError("Missing")<{ readonly id: string }> {}
effect function program() { throw new Missing({ id: "x" }) }
```

```ts effect
// TypeScript-form advisory reference
import { Data, Effect, Exit } from "effect"
class Missing extends Data.TaggedError("Missing")<{ readonly id: string }> {}
const result = Effect.runSyncExit(Effect.fail(new Missing({ id: "x" })))
if (Exit.isSuccess(result)) throw new Error("expected a failure")
const reason = result.cause.reasons[0]
if (reason._tag !== "Fail") throw new Error("expected a typed failure")
console.log(JSON.stringify([reason._tag, reason.error._tag, reason.error.id]))
```

Only the first line of `demo` warns. The other three run their Effect in a child fiber or as an element, where the suggested form would change meaning: a `throw` in place of `fork Effect.fail("boom")` would fail `demo` itself, while the child's failure lets `demo` go on and inspect it.

```vibe es
// expect-warning: EK4834
effect function demo(e: number!string, h: (x: string) => number!!) {
  const one = try Effect.succeed(1)              // EK4834
  const child = fork Effect.catch(e, h)          // no EK4835: recovery stays in the child
  const failedChild = fork Effect.fail("boom")   // no EK4834: it fails the child, not demo
  const both = try.all [Effect.succeed(one), e]  // no EK4834 on an element
  return [child, failedChild, both]
}
```

```ts effect
// TypeScript-form advisory reference
import { Effect } from "effect"
function demo(e: Effect.Effect<number, string>, h: (x: string) => Effect.Effect<number>) {
  return Effect.gen(function* () {
    const one = yield* Effect.succeed(1)
    const child = yield* Effect.forkChild(Effect.catch(e, h))
    const failedChild = yield* Effect.forkChild(Effect.fail("boom"))
    const both = yield* Effect.all([Effect.succeed(one), e], { concurrency: "unbounded" })
    return [child, failedChild, both]
  })
}
```

## The Effect version

VibeLang supports any stable Effect release in the `^4.1.0` semver range (`>=4.1.0 <5.0.0`), with the repository's tested baseline at `effect@4.1.6` (VIP-32, amended 2026-11-27). Every Effect TypeScript mapping in this specification, and the `Exit` guarantee of [Runtime guarantees](008-runtime.md), is verified against that tested baseline while core runtime constructs delegate to public Effect 4 APIs.

A migration upgrades the target repository to a supported Effect `^4.1.0` release first (the tested baseline `4.1.6`), on its own: it fixes what breaks and lands that commit with green tests. Only then does it convert files to `.vibe`, so each breakage shows its real cause. Repositories may upgrade across compatible `^4.1.0` patch and minor releases without forcing exact transitive `@effect/platform-*` overrides.

VibeLang declares `"effect": "^4.1.0"` in `peerDependencies`. The compiler reads the resolved `effect/package.json`; any version outside the stable `^4.1.0` range (`>=4.1.0 <5.0.0`), including `4.0.x`, `5.x`, and prereleases such as `4.1.6-next.1`, is `EK3201` in the CLI and editor ([VIP-32](../vips/0032-effect-version.md#decision)). For example, resolving `effect@4.0.3` reports: `The resolved effect is 4.0.3; VibeLang Y requires ^4.1.0 (tested on 4.1.6): upgrade both together.`, where `Y` is the VibeLang release. This is one project-level diagnostic on the configuration file or package manifest, independent of the number of files and use sites. Without a configuration file, use the nearest ancestor `package.json`, stopping at the path root; if none exists, the diagnostic has no source location. Each resolved unsupported `@effect/platform-*` peer likewise reports once, naming its resolved version, required `^4.1.0` range, and tested baseline.


An Effect construct whose installed Effect type cannot resolve reports `EK1011`; install the pinned peer before compiling. The stock-TypeScript mapper reports `EK9004` when the resolved Effect or platform package differs from its forms-table pin; align the package and table versions ([Appendix B](900-appendices.md#appendix-b-diagnostics)).

## Compiler and tooling requirements

Every VibeLang diagnostic says what is wrong and how to fix it. [Appendix B](900-appendices.md#appendix-b-diagnostics) assigns each VibeLang rule its `EK` code. Native lexical, syntax and static errors keep their `TS` codes, as in TypeScript, including independent errors in embedded expressions and types. A VibeLang production, placement rule, proposal early error or adopted reconciliation uses its owning VIP's code even when a TypeScript parser helper implements it; reuse an assigned code for the same rejection ([VIP-34](../vips/0034-compiler-and-tooling.md#decision)).

When emitted JavaScript needs `vibelang-runtime` and the package cannot resolve, report one `TS2307` naming that package, never unresolved names for its generated helpers.


The stock-TypeScript mapper reports `EK9001` when it cannot represent a source form safely; use the diagnosed explicit annotation or helper, or the native compiler. A rendered executable that does not parse as TypeScript is `EK9002`; report the source and use the native compiler. Its options must be an empty object: unsupported mapper options are `EK9003` ([Appendix B](900-appendices.md#appendix-b-diagnostics)).

### Explicit source changes

VibeLang ships no quick fixes or codemods of its own before its first release. TypeScript's built-in code fixes remain available. Compiling a file reports diagnostics without rewriting the source. The migration steps in this chapter describe edits to make by hand. Keep declarations, types, comments, evaluation order and behavior when changing source.

### Trailing-block migration

| Code | Trigger | Repair |
| --- | --- | --- |
| `EK1101` | A rejected trailing block | Pass the block as the last argument: `Layer.effect(Users) { … }` becomes `Layer.effect(Users, effect { … })`; `it.effect("loads") { … }` becomes `it.effect("loads", effect () => { … })`; a plain callback becomes `() => { … }`. |
| `TS2345`, `TS2554`, `TS2769`, or transitional `EK1023` | A legacy Effect-dual trailing block; `EK1023` applies when appending the block type-checks with changed meaning | Check the legacy dual signature first and place the callback in the original data-first or curried argument position. The compiler reports the applicable diagnostic without a duplicate `EK1101`. |

Use the pinned legacy source, compiler and options to determine the block's kind and argument position, never the callee's parameter type alone. Preserve runtime behavior and comments; printed comment placement and equivalent arrow layout may differ. Retain a comment between the call and its rejected trailing block when changing the source ([VIP-11](../vips/0011-trailing-blocks-denied.md#amendments)).

Parsing uses TypeScript's statement boundaries and recovery. Compatibility decoding supplies diagnosis and migration only, never an executable callback. `EK1101` suppresses only the redundant missing-separator `TS1005` for the same rejection; independent native errors remain. A newline before the block, an optional chain, a heritage clause and `provide` providers are outside this form.

### Editor refactors

Explicit editor refactors preserve evaluation order, coldness, types, comments and declaration output.

### Formatting and existing tools

VibeLang's formatter is the only formatter. Prettier and dprint reach it through plugins, so a repository's existing formatter command covers `.vibe` files. Oxfmt has no plugin interface, so a repository's Oxfmt format and check scripts run `vibelang-format` after Oxfmt ([VIP-34](../vips/0034-compiler-and-tooling.md)). It takes the repository's quote style and print width from that formatter's configuration, so `.vibe` and `.ts` files share them; a `dprint.json` also supplies its global `indentWidth`, `useTabs` and `newLineKind` and every `typescript` option, as dprint applies them to `.ts` files, with semicolons `"asi"` when it sets none. It preserves the `provide` line restrictions ([VIP-12](../vips/0012-provide.md)): never break after `provide`, before or after a provider-separating comma, or before the block’s `{`. A long provider list stays on one line. The formatter neither introduces nor removes `Layer.mergeAll(…)`; an author who writes it may break lines between its arguments ([example](005-services.md#syntax)). It preserves every line-sensitive and parenthesis-sensitive rule in [Appendix A](900-appendices.md#appendix-a-grammar): never insert or remove a line break or parentheses that change the parse. Its tests cover each such rule, including contextual keywords, Effect type slots, bodyless errors, field and variant separators, statement boundaries, `catch` arrows and `for concurrent` heads and bodies. Under the same compiler/options, formatting preserves parsed program meaning: bindings and scopes, operator and control-flow targets, evaluation order, receivers and call syntax, ordinary runtime values and effects, coldness, failures, interruption and finalizers. It preserves inferred and declared public types, declarations and throws contracts, and diagnostic codes, categories and occurrences; diagnostic locations and quoted source follow the formatted file. Comments and their code associations survive, including JSDoc, compiler/linter/tool directives and directive-prologue meaning. An unparsable file is reported and left unchanged; formatting is idempotent. Semantic changes are explicit source edits; formatting does not apply diagnostic repairs.

Ordinary layout and lexical-spelling normalization may change emitted JavaScript bytes. `Function.prototype.toString`, generated source text, source offsets, line/column and stack presentation may reflect the formatted text. This source-text boundary never permits changes to ordinary strings/data, tagged-template raw or cooked values, regex meaning, function names or lengths, property names or directive semantics. For example, changing an escaped string into an actual `use strict` directive changes meaning. Regenerate compiler-generated source-map and declaration-map provenance, including `sourcesContent`, for the formatted file; never retain stale maps. Preservation tests compare parsed source/emit structure, runtime behavior, types/declarations, diagnostics, comments/directives and maps; arbitrary regex stripping is unsound, and a finite structural oracle is not a proof of all program equivalence. Exact-byte tests remain useful where equality is expected, without restricting advertised native formatter style settings.

Type checkers use `.d.vibe.ts`; linters, Knip, bundlers and test runners read `.vibe`. A repository's Oxlint JS-plugin rules run on `.vibe` files wherever applicable to the source or emitted forms. Every tool is tested against the dogfood repositories. The language server prefers an in-program `./x.vibe` source to its stale adjacent or relocated `x.d.vibe.ts`.

Output names follow the native twin: `x.vibe` emits `x.js` and `x.d.ts` in `outDir`; `x.vibex` emits `x.jsx` under `"jsx": "preserve"`, otherwise `x.js`, with `x.d.ts` when declarations are enabled. JavaScript source-extension rewriting requires `rewriteRelativeImportExtensions`. Bundler plugins use the same names ([VIP-34](../vips/0034-compiler-and-tooling.md#decision)). Ordinary declarations use the native twin's relative specifiers; compatibility sidecars preserve the selected VibeLang source identity, relocated when needed. Neither extension flag rewrites declaration specifiers; see [Declaration output](001-functions.md#declaration-output) ([VIP-27](../vips/0027-declaration-output.md#decision)).

<a id="emitted-routes"></a>A specifier that begins with `#vibelang/emitted/` names a private route that migration setup writes into a package's `imports`, with a `vibelang-source` condition naming the routed source, so that tools reading sources reach compiled JavaScript. JavaScript and ordinary declaration output name that source by its own relative output, `./user.js`, as for a relative import; a compatibility sidecar keeps the source's relative name, `./user.vibe`. This covers imports, exports, `import x = require(…)`, `import(…)` and import types, including those declaration emit writes itself. So a route never reaches published code, and the program loads one copy of the module. A route that names no source this program emits stays as written.

### Transitional diagnostics

These [Appendix B compatibility codes](900-appendices.md#transitional-compiler-diagnostics) explain manual source changes; they do not run Effects or change omitted-slot or service semantics.

| Code | Default | Trigger | Repair |
| --- | --- | --- | --- |
| `EK4853` | Warning | An omitted requirement slot formerly inferred requirements | Write those requirements, or omit the whole return annotation to infer the contract (VIP-3). |
| `EK4854` | Warning | The retired abstract-class service spelling | Write `service`, retaining its contract and key (VIP-9). |
| `EK4855` | Warning | A service's cached `static readonly default` | Use an equivalent native `Context.Service` class, retaining its key, eager initialization, cached identity, field and type reads, mutable shape members and missing-provider failure; otherwise refuse (VIP-9). |
| `EK4856` | Warning | A type resolves to the retired global `Effect<A, E, R>` alias | Write `A!E!R` where it needs no new parentheses, otherwise `Effect.Effect<A, E, R>`, including heritage elements (VIP-3). |
| `EK4857` | Error | An immediate written `infer` channel belongs to the [legacy return-slot set](001-functions.md#legacy-written-infer-return-slots) | Write checker-proved channel types; only on an explicitly `effect`-marked callable with every channel `infer`, omit the annotation if preservation is proved (VIP-3). |

`EK4856` selects the resolved legacy symbol: local and imported types named `Effect` retain their TypeScript meaning. Keep existing parentheses, written default slots and the `Effect` namespace binding; otherwise refuse. Emitted declarations already use `Effect.Effect<…>` and stay unchanged. Remove the alias only with a coordinated compiler and docs release. Afterwards, a module-only `Effect<number>` is native `TS2709`; an unbound name follows TypeScript resolution ([VIP-3](../vips/0003-effect-type-shorthand.md#decision)).

The manual migrations below describe how to write retired forms as their VIP form or equivalent Effect TypeScript while keeping the original types and behavior. The legacy `fork(program, options)` call becomes `try Effect.forkChild(program, options)`. The user guide's *Migrating retired forms* page is explanatory, not normative.

### Ordinary mutable-marker migration

`EK3410` rejects a retired `mutable` marker on an ordinary interface or object-type property or index signature, or a plain `error` payload. Schema fields, schema errors, schema tuples and `data` bodies have separate rules. A method or identifier named `mutable` keeps its TypeScript meaning.

### Legacy data receiver methods

Receiver-type dot-method dispatch (such as `Option.some(1).map(f)`) is retired and removed (Will's 2026-12-01 decision, [VIP-14](../vips/0014-effect-modules-in-scope.md), [VIP-34](../vips/0034-compiler-and-tooling.md)). Call module functions directly (`Option.map(Option.some(1), f)`) or use syntactic pipe (`Option.some(1) |> Option.map(%, f)`, [VIP-23](../vips/0023-pipe.md)). `EK1402` is the retired diagnostic slot for legacy Effect data receiver methods; ordinary TypeScript reports `TS2339` on nonexistent members. Native/own methods, namespace calls, computed access and optional chains keep ordinary TypeScript semantics. No interim diagnostic is specified.

### Legacy prelude shorthand

The transitional compiler accepts these shorthands without a migration diagnostic.

| Written shorthand | Repair | After retirement |
| --- | --- | --- |
| Bare prelude `Scope` type | `Scope.Scope` | Native `TS2709` for using a module namespace as a type |
| Same-named module export, such as `Option<A>` or `FileSystem.of(impl)` | `Option.Option<A>` or `FileSystem.FileSystem.of(impl)` | Native `TS2709` for a namespace type or `TS2339` for an absent namespace member |

Written imports, local or ambient types, type parameters, already qualified exports and a namespace's own members keep their TypeScript meaning. These are TypeScript's errors on equivalent explicit namespace imports, not new `EK` codes. Remove compatibility only in a coordinated compiler and docs release; the [transitional inventory](900-appendices.md#transitional-compiler-diagnostics) records it.

### Legacy fork, try-statement and wire migration

| Code | Rejected form | Repair |
| --- | --- | --- |
| `EK1707` | Bare `fork { … }` | `fork effect { … }`; explicit Effect operands stay unchanged (VIP-2, VIP-17). |
| `EK0503` | A `try` statement in effect code | Explicit Effects, `catch effect` and native cleanup combinators (VIP-5). |
| `EK2401` | The resolved retired `wire` intrinsic | Explicit `Layer.provideMerge` composition replaces the rejected form; an unrelated local `wire` keeps its TypeScript meaning (VIP-24). |

For these retirements and the mutable-marker, receiver-method and prelude-shorthand retirements above, enforcement waits until every migration repository has zero remaining uses. This states the target, not completion of implementation or consumer migration. Apply the replacements [by hand](#explicit-source-changes).

### Empty legacy trust wrappers

`EK0407` retires the resolved `trusted(f, [])` wrapper. For each private direct synchronous call in an explicit Effect body, write an identity-mapped `Effect.try` and `Effect.orDie` bridge over `f`, captured at the original declaration. A reviewed `.ts` helper with `@throws {never}` is another replacement. Listed-failure wrappers are outside this migration.

### Legacy entry-dispatch migration

`EK2601` rejects the retired side-effect markers `vibelang/platform/node`, `vibelang/platform/bun` and `vibelang/platform/browser`, even without `main`: `legacy platform entry marker: write an explicit runner`.

Make this change only in a module that imports a legacy marker. An eligible legacy startup is an exported, non-default, zero-parameter function declaration `main` with a body and no checker-resolved top-level runner call under the pinned legacy compiler and options. Remove the marker and choose the explicit runner for eligible startup from this table.

| Marker | Explicit runner | Legacy service layer |
| --- | --- | --- |
| `node` | `NodeRuntime.runMain` from `@effect/platform-node/NodeRuntime` | `NodeServices.layer` |
| `bun` | The same Node runner | `BunServices.layer` from `@effect/platform-bun/BunServices` |
| `browser` | `BrowserRuntime.runMain` from `@effect/platform-browser/BrowserRuntime` | `BrowserServices.layer` |

Use a listed service layer only when the pinned legacy compiler selected it; preserve selected experimental layers and nesting order. A marker does not by itself add a layer. Pass `main()` for an Effect function, otherwise `Effect.sync(main)`, retaining the declaration's callable kind and public types. Without eligible startup, remove only the inert marker and keep any explicit runner. CommonJS does not justify retaining the retired dispatcher; introducing `import.meta.main` requires proof that the original host supports the same entry test; availability in `ImportMeta` declarations alone is insufficient. Preserve entry-only execution and import-only behavior. Before editing, confirm that the runner and layer exist and that the replacement can express the entry test and keep types, behavior and declarations. No retired dispatcher or fallback runner is a migration target. A remaining marker keeps `EK2601`; `main` alone is ordinary source, gets no entry diagnostic and causes no implicit startup ([VIP-26](../vips/0026-top-level-and-main.md#decision), [VIP-34](../vips/0034-compiler-and-tooling.md#decision)).

### Retired layer declarations

Legacy `layer Live: Service { … }` has no declaration production. Its transitional `EK2121` is an error. Write `Layer.succeed(Service, { … })` for eager members, or `Layer.effect(Service, effect { … })` for deferred setup, preserving declaration contracts and the Exit. Retain a captured or type-only `Layer` binding when changing the source.

## Effect's type-aware lint

```sh
vibelang lint -p tsconfig.json
```

```json
{ "compilerOptions": { "plugins": [{ "name": "@effect/language-service" }] }, "vibe": { "severities": { "EK3801": "warning" } } }
```

The existing Effect language-service configuration in `compilerOptions.plugins` selects the imported `effecttsgo/*` rules. They run on selected `.ts` and `.vibe` inputs, keeping the pinned upstream rule/file eligibility and declaration/library exclusions. VibeLang-specific language checks remain confined to `.vibe` ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)).

Compiler builds, the language server and `vibelang lint` use the same activation and selection: a resolved plugin entry named `@effect/language-service` enables the rules; `diagnostics: false` or `diagnosticSeverity: null` disables its diagnostics. Inheritance and native options follow the pinned upstream. A `vibe.severities` entry never re-enables disabled diagnostics. Until the [severity-key activation migration](#severity-key-activation-migration) retires the legacy shortcut, an assigned `EK38xx` key in a config without a resolved plugin entry still activates the whole default plugin, as the legacy release did, and reports `EK3012`; after that retirement, such a key alone activates nothing. Once enabled, severity resolves from `vibe.severities`, then the repository's Effect language-service configuration, then the rule's default ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)). An override can enable a default-off rule; every assigned imported code accepts all four severity values, even `"off"` for a default-error rule.

### Reporting and exit status

| Host | Imported diagnostic behavior |
| --- | --- |
| Compiler | Warnings affect exit status and `noEmitOnError` unless `ignoreEffectWarningsInTscExitCode` is `true`; errors use `ignoreEffectErrorsInTscExitCode`. Suggestions print when `includeSuggestionsInTsc` is `true` and affect exit/emission only when `ignoreEffectSuggestionsInTscExitCode` is `false`. Ignore options do not hide printed diagnostics. |
| Language server | Uses the same rule selection and categories, with the upstream options for that host. |
| `vibelang lint` | Emits no files, fails on errors, and exits `0` for warnings or suggestions alone. Compiler `*InTscExitCode` options do not apply. It accepts compiler options and files only, never an Oxlint config or lint-specific flags. |

Pinned defaults are `diagnostics: true`, `includeSuggestionsInTsc: true`, `ignoreEffectErrorsInTscExitCode: false`, `ignoreEffectWarningsInTscExitCode: false` and `ignoreEffectSuggestionsInTscExitCode: true`. Severity overrides change categories, not these options. The separate Oxlint integration keeps its own configuration ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)).

### Severity-key activation migration

`EK3012` is a migration warning when a resolved config has an assigned `EK38xx` severity key, `"off"` included, without a resolved Effect plugin entry: `an imported lint severity needs an explicit Effect plugin entry`. An existing resolved plugin entry named `@effect/language-service`, including a native disable setting, satisfies the rule. An unrelated plugin still leaves the Effect plugin entry missing.

Append `{ "name": "@effect/language-service" }` to the selected project's own `compilerOptions.plugins`. Copy inherited plugin entries before appending; never edit an external base. Retain explicit disables, severities, JSONC comments and unrelated settings in the project you are editing.

The legacy shortcut activated the whole default plugin even for an `"off"` key. Add no per-rule suppression or ignore flags: the plain entry must preserve diagnostic inclusion, categories, exit status and emission, except for `EK3012` itself. Confirm the new configuration against the legacy release. With the entry present, the compiler reports no `EK3012`. Retire implicit severity-key activation only after verifying the replacement against the legacy release ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)).

### VibeLang warnings

The following own warnings default to `"warning"`; they are separate from imported rules and the [TypeScript-form advisories](#typescript-spellings-with-vibelang-forms). They preserve the underlying behavior. An `effect { … }` expression statement builds and discards an unrun Effect; imported `floatingEffect` reports it as `EK3801`, as in TypeScript.

The rows for [VIP-55](../vips/0055-durable-tasks-workflows.md) and [VIP-58](../vips/0058-capabilities.md) apply when the project opts into experimental builtins.

| Warning | Code | Suggested fix |
| --- | --- | --- |
| A legacy catch clause tests its failure's type ([VIP-5](../vips/0005-try-runs-effects.md#decision)) | `EK2112` | Remove the annotation and test the value with `match` or `is`. |
| A legacy `Cause`-typed catch clause ([VIP-5](../vips/0005-try-runs-effects.md#decision)) | `EK2113` | Match `exit(program)` with `Exit.Success` and `Exit.Failure`. |
| A legacy `control class` spelling in editor semantic diagnostics; ordinary compilation rejects it with `EK3501` | `EK2120` | Migrate retired control syntax to ordinary Effects ([VIP-9](../vips/0009-service-declarations.md#decision), [VIP-35](../vips/0035-handlers-open.md)). |
| A plain `catch` handler returns an unrun Effect ([VIP-5](../vips/0005-try-runs-effects.md#decision)) | `EK0508` | `catch effect (e) => try …` |
| A plain call in effect code infers an Effect type argument outside a declared Effect position ([Inferred Effect arguments](002-running.md#inferred-effect-arguments); [VIP-1, amended](../vips/0001-effect-and-async-functions.md#amendment-inferred-effect-arguments-2026-11-03)) | `EK4802` | Write `try` for a direct Effect-valued argument when its written failure and requirement contract accepts it, or explicit type arguments to keep the program. |
| Imported lint severities have no resolved Effect plugin entry | `EK3012` | Add the `{ "name": "@effect/language-service" }` plugin entry to preserve legacy plugin activation explicitly. |
| A legacy severity map remains in the config | `EK3009` | Move the map's entries to root `vibe.severities` after resolving obsolete entries. |
| The retired `trustedPackages` key is ignored ([VIP-4](../vips/0004-throw.md), amended 2026-11-02) | `EK3010` | Remove the key; npm functions follow the ordinary foreign-callable contract. |
| A retired `declarationImportStyle` setting is ignored, for every value ([VIP-30](../vips/0030-config-files.md)) | `EK3011` | Remove the setting; declaration spelling follows the native TypeScript twin. |
| `using` in effect code | `EK0801` | Use `acquireDisposable` inside `scoped`. |
| An extractor's argument count cannot match its extraction list | `EK0703` | Use a bare class test or the matching number of subpatterns. |
| `await` on a `Fiber` ([VIP-5](../vips/0005-try-runs-effects.md#decision)) | `EK4609` | `await runPromise(Fiber.join(fiber))` in `async` code; `join fiber` in effect code |
| `await` on a `Deferred` ([VIP-5](../vips/0005-try-runs-effects.md#decision)) | `EK4610` | `await runPromise(Deferred.await(deferred))` in `async` code; `try Deferred.await(deferred)` in effect code |
| A written `retryPolicy` object literal sets neither `maxAttempts` nor `expirationMs`, so it never gives up ([VIP-55](../vips/0055-durable-tasks-workflows.md)) | `EK5509` | Bound the policy with `maxAttempts` or `expirationMs`. |
| A task whose body requires `HttpClient` or `ChildProcessSpawner` declares no `tier`, so it defaults to `"sealed"` ([VIP-58](../vips/0058-capabilities.md)) | `EK5801` | Declare `static readonly tier` as `"sealed"`, `"compensable"`, or `"irreversible"`. |

### Imported code inventory

The imported rules are pinned by [`UPSTREAM`](../../../typescript/tsc/internal/effecttsgo/UPSTREAM) to `@effect/tsgo@0.57.0`, commit `999942fa41462eb46dfcb2d718e7671db8e14156` ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)). The generated table below and [`lint-codes.json`](https://github.com/smithersai/vibelang/blob/main/docs/design/inventory/lint-codes.json) assign one stable code per rule, even for a rule with several upstream messages. CLI and editor print the code and rule name, for example `EK3801 floatingEffect: …`.

Keep `EK3801` for `floatingEffect`; the initial allocation sorts all remaining rule names from ordinal 2. Future additions append in sorted order after the highest reserved ordinal; removed rules keep their slots and a rule's code never changes once assigned ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)). Codes have the prefix `EK38` and a decimal ordinal of at least two digits: `EK3899` is followed by `EK38100`. This pin has 130 rules. Assignments live in `docs/tools/lint-code-assignments.json`.

A VIP-32 upstream bump runs `sh tsc/internal/effecttsgo/sync.sh <tag>` from `typescript/`, then `node docs/tools/lint-codes.mjs --write` regenerates the inventory and tables. Defaults are in the generated table; severity resolution is defined above.

<!-- lint-codes:start: generated by docs/tools/lint-codes.mjs; do not edit -->

Imported rules from `@effect/tsgo@0.57.0` (commit `999942fa41462eb46dfcb2d718e7671db8e14156`).

| Code | Rule | VIP | Chapter | Default severity |
| --- | --- | --- | --- | --- |
| `EK3802` | `effecttsgo/abortControllerInEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3803` | `effecttsgo/acquireReleaseDisposable` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3804` | `effecttsgo/allOfMapToForEach` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3805` | `effecttsgo/anyUnknownInErrorContext` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3806` | `effecttsgo/apiStabilityLeak` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3807` | `effecttsgo/asyncFunction` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3808` | `effecttsgo/catchAllTagDispatchToCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3809` | `effecttsgo/catchAllToMapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3810` | `effecttsgo/catchChainToFirstSuccessOf` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3811` | `effecttsgo/catchConditionalRefailToCatchIf` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3812` | `effecttsgo/catchDieToOrDie` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3813` | `effecttsgo/catchIfTagToCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3814` | `effecttsgo/catchRefailToTapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3815` | `effecttsgo/catchTagToCatchReason` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3816` | `effecttsgo/catchToIgnore` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3817` | `effecttsgo/catchToOrElseSucceed` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3818` | `effecttsgo/catchUnfailableEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3819` | `effecttsgo/classSelfMismatch` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3820` | `effecttsgo/cryptoRandomUUID` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3821` | `effecttsgo/cryptoRandomUUIDInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3822` | `effecttsgo/deterministicKeys` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3823` | `effecttsgo/duplicatePackage` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3824` | `effecttsgo/effectDoNotation` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3825` | `effecttsgo/effectFnIife` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3826` | `effecttsgo/effectFnImplicitAny` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3827` | `effecttsgo/effectFnOpportunity` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3828` | `effecttsgo/effectGenUsesAdapter` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3829` | `effecttsgo/effectInFailure` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3830` | `effecttsgo/effectInVoidSuccess` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3831` | `effecttsgo/effectMapFlatten` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3832` | `effecttsgo/effectMapVoid` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3833` | `effecttsgo/effectSleepZeroToYieldNow` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3834` | `effecttsgo/effectSucceedWithVoid` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3835` | `effecttsgo/errorPayloadShadowsName` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3836` | `effecttsgo/experimentalApiUsage` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3837` | `effecttsgo/extendsNativeError` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3838` | `effecttsgo/flatMapConditionalToFilterOrFail` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3839` | `effecttsgo/flatMapIgnoredParamToAndThen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3840` | `effecttsgo/flatMapToMap` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3841` | `effecttsgo/flatMapToTap` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3801` | `effecttsgo/floatingEffect` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3842` | `effecttsgo/floatingEffectInVitest` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3843` | `effecttsgo/genericEffectServices` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3844` | `effecttsgo/globalConsole` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3845` | `effecttsgo/globalConsoleInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3846` | `effecttsgo/globalDate` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3847` | `effecttsgo/globalDateInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3848` | `effecttsgo/globalErrorInEffectCatch` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3849` | `effecttsgo/globalErrorInEffectFailure` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3850` | `effecttsgo/globalFetch` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3851` | `effecttsgo/globalFetchInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3852` | `effecttsgo/globalRandom` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3853` | `effecttsgo/globalRandomInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3854` | `effecttsgo/globalTimers` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3855` | `effecttsgo/globalTimersInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3856` | `effecttsgo/instanceOfSchema` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3857` | `effecttsgo/layerMergeAllWithDependencies` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3858` | `effecttsgo/lazyEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3859` | `effecttsgo/lazyPromiseInEffectSync` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3860` | `effecttsgo/leakingRequirements` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3861` | `effecttsgo/mapSomeToAsSome` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3862` | `effecttsgo/matchEffectToMapBoth` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3863` | `effecttsgo/matchEffectToMatch` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3864` | `effecttsgo/missedPipeableOpportunity` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3865` | `effecttsgo/missingEffectContext` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3866` | `effecttsgo/missingEffectError` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3867` | `effecttsgo/missingEffectServiceDependency` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3868` | `effecttsgo/missingLayerContext` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3869` | `effecttsgo/missingPipeableSignature` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3870` | `effecttsgo/missingReturnYieldStar` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3871` | `effecttsgo/missingStarInYieldEffectGen` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3872` | `effecttsgo/multipleCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3873` | `effecttsgo/multipleEffectProvide` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3874` | `effecttsgo/nestedEffectGenYield` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3875` | `effecttsgo/newPromise` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3876` | `effecttsgo/newSchemaClass` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3877` | `effecttsgo/nodeBuiltinImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3878` | `effecttsgo/nonObjectEffectServiceType` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3879` | `effecttsgo/obsoleteMatchImport` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3880` | `effecttsgo/obsoleteSchemaImport` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3881` | `effecttsgo/optionMatchToFromOption` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3882` | `effecttsgo/outdatedApi` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3883` | `effecttsgo/overriddenSchemaConstructor` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3884` | `effecttsgo/preferBarrelImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3885` | `effecttsgo/preferEffectArray` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3886` | `effecttsgo/preferEffectRecord` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3887` | `effecttsgo/preferEffectString` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3888` | `effecttsgo/preferNamespaceImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3889` | `effecttsgo/preferSchemaOverJson` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3890` | `effecttsgo/preferSchemaTaggedError` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3891` | `effecttsgo/preferSchemaTypeProperty` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3892` | `effecttsgo/preferSucceedSomeOrNone` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3893` | `effecttsgo/preferTypedSchemaDecoder` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3894` | `effecttsgo/preferUnsafeConstructor` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3895` | `effecttsgo/processEnv` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3896` | `effecttsgo/processEnvInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3897` | `effecttsgo/promiseInEffectSuccess` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3898` | `effecttsgo/provideLayerSucceedToProvideService` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3899` | `effecttsgo/raceFirstWithSleepToTimeout` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38100` | `effecttsgo/redundantMapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38101` | `effecttsgo/redundantOrDie` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38102` | `effecttsgo/redundantSchemaTagIdentifier` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38103` | `effecttsgo/returnEffectInGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38104` | `effecttsgo/runEffectInsideEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38105` | `effecttsgo/runOfExitToRunExit` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38106` | `effecttsgo/schemaClassMissingBrand` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38107` | `effecttsgo/schemaClassObjectLiteral` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38108` | `effecttsgo/schemaLiteralNonFinite` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK38109` | `effecttsgo/schemaNumber` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38110` | `effecttsgo/schemaOpaqueInstanceMember` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK38111` | `effecttsgo/schemaStructWithTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38112` | `effecttsgo/schemaSync` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38113` | `effecttsgo/schemaSyncInEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38114` | `effecttsgo/schemaUnionOfLiterals` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38115` | `effecttsgo/scopeInLayerEffect` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38116` | `effecttsgo/serviceNotAsClass` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38117` | `effecttsgo/strictBooleanExpressions` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38118` | `effecttsgo/strictEffectProvide` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38119` | `effecttsgo/syncToSucceed` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38120` | `effecttsgo/timeoutCatchTagToTimeoutOrElse` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38121` | `effecttsgo/tryCatchInEffectGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38122` | `effecttsgo/unknownInEffectCatch` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38123` | `effecttsgo/unnecessaryArrowBlock` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38124` | `effecttsgo/unnecessaryEffectGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38125` | `effecttsgo/unnecessaryFailYieldableError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38126` | `effecttsgo/unnecessaryPipe` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38127` | `effecttsgo/unnecessaryPipeChain` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38128` | `effecttsgo/unnecessaryTypeofType` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38129` | `effecttsgo/unsafeEffectTypeAssertion` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38130` | `effecttsgo/unstableApiUsage` | 38 | [Tooling](007-tooling.md) | `warning` |

<!-- lint-codes:end -->

Tools that only analyze code, such as cycle checkers (madge) and dependency graphs, may run on VibeLang's compiled output. Formatters cannot; they read `.vibe` itself.

`vibelang lint` accepts the compiler’s options, including `-p`/`--project` and file arguments, with no lint-specific options; for example, `vibelang lint --project tsconfig.json` selects that project ([VIP-38](../vips/0038-effect-lint-built-in.md#decision)).

## Eval files (VIP-59)

[VIP-59](../vips/0059-eval-declarations.md#decision) accepts `*.eval.vibe` and `*.eval.vibex` as a toolchain file kind. An eval file exports one `Experimental.Eval.suite` or an array of suites as its default export. The specified command discovers those suites, can list them without invoking their targets, and uses recorded model calls unless live mode is selected. Bundlers must reject application imports of eval files. The file kind uses ordinary VibeLang syntax. File discovery and the `vibelang eval` command are implemented in the `vibelang` package, and the bundler refusal in `vibelang-vite` and `vibelang-unplugin`.
