# VibeLang packs

Each pack is a language defined in the `.lang` DSL ([spec](../docs/plugins/tooling/lang-dsl-spec.md)): `packs/<name>/<name>.lang` declares its keywords and forms, monads, diagnostic prefix and hook modules. `packs/vibelang/vibelang.lang` composes them and binds the files (`*.vibe`, `*.vibex`, and `*.ts`/`*.tsx` with `// @vibe`).

These are skeletons (plugin-architecture plan, work item C). The hook modules they name (`./src/lower.ts`, `./src/check.ts`, `./src/emit.ts`) are written by the porting workers (item E) against the runtime contract in the [plan](../docs/plugins/tooling/plugin-architecture-plan.md).

| Pack | Prefix | Targets | Declares |
| --- | --- | --- | --- |
| effect | EK | typescript | monad `effect` (bind `try`), `effect { }`, `error`, `fork`, `join`, `for concurrent` / `for try`, interruption blocks, tagged `catch`, `A!E!R` |
| service | SV | effect | `service`, `provide`, retired `layer` |
| schema | SC | effect | `schema` (error, data, service kinds) |
| data | DT | effect | `data` |
| match | MT | effect | `match`, `is` |
| brand | BR | typescript | `brand` |
| durable | DUR | effect | monad `workflow` (bind `try`), `task`, `workflow` (ported: `src/lower.ts`) |
| proofs | PF | effect | `theorem`, `spec function`, `proof`, and the `proofs.ts` supplemental (ported: `src/lower.ts`) |
| agent | AG | effect | no syntax (library modules) |
| jsx | JX | typescript | no syntax of its own (`.vibex` is projected to `.tsx`) |
| syntax | SX | typescript | `\|>`, `module` |

Proofs targets effect so its erasure runs a stage before effect's: no other pack of that stage reads proof syntax, as in the Go mapper, where proof syntax "erases before every other mark is taken". Durable writes the effect language (`effect function call(…)` stays for the effect pack) and imports its runtime helpers (`$task`, `$workflow`, `$handoff`, `type $Handoff`) with `ctx.prelude.use`; the effect pack's prelude line must absorb an earlier stage's prelude line from the same module, as the stand-in `packages/lang-mapper/test/packs/vibe-prelude/lower.ts` does, and must leave a `supplemental` virtual without a prelude line unless it uses a prelude name.

## Diagnostic codes

A composition's prefixes are unique (spec section 3, invariant 4), so effect keeps `EK` and every other pack reports under the prefix in its `.lang` file. `packs/<p>/codes.json` maps each legacy Go-mapper code the pack owns to its new code, keeping the number: `{ "EK8301": "BR8301" }` (effect's map is the identity). A legacy code is in exactly one map; ownership follows the docs' code families (07xx match, 09xx/12xx/30xx service, 15xx schema, 16xx/28xx data, 23xx/40xx/44xx syntax, 39xx jsx, 43xx proofs, 55xx/56xx/58xx durable, 83xx brand, the rest effect). A pack's hook reports the number only (`code: 8301`); lang-mapper adds the pack's prefix. Moving a code to another pack means moving its entry between the two maps. A pack that reports a code another pack owns (EK9001, the effect pack's unprojected form, for a form the pack leaves unlowered) sets `owner: "effect"` on the diagnostic, and the code takes that pack's prefix. Diagnostics of the stages merge in source order, each stage keeping its own order.

Check them with `sh packages/lang-compose/test/run.sh`: every pack parses, `vibelang` composes clean with the bridge `durable.workflow extends effect.effect`, and all eleven compose together.

A form vibelangmapper copies without lowering what it holds (a computed schema key that needs the compiler) is frozen: `ctx.edit.freeze(start, end)` for written text, a `{ frozen: text }` part for synthesized text. Edits and diagnostics of other packs inside it, in that stage and the later ones, are dropped.

## Helpers and the prelude line

A pack that writes a runtime helper (`$service`) calls `ctx.prelude.use("vibelang-ts-mapper/prelude", "$service")` and writes the local name it returns (an alias when the file spells the word). When the pack's stage targets another stage, the engine does not render that import: it hands the names on, and the effect pack's prelude rule takes them with `ctx.prelude.take(module)` into its one import line. Names nobody takes are rendered as an ordinary import. Prelude names in synthesized text (`Effect`, `Layer`, `Schema`) are written bare, and the effect pack imports them as free names, unless the file declares the name, in which case `prelude.use` gives the alias (`Layer as Layer_1`).

## Parity

`packages/lang-mapper/test/parity.mjs` projects inputs with lang-mapper and compares each with the Go mapper's golden (text, segments with kind and features, diagnostics, supplemental views; UTF-8 byte offsets). Golden codes are renamed through the union of the `codes.json` maps before comparing, so a port must report the new prefix. Run it from `packages/lang-mapper`:

```sh
node test/parity.mjs --pack brand                 # test/fixtures/brand: 49 goldens, every difference must be accepted
node test/parity.mjs --corpus                     # all 4435 goldens (artifacts/plugin-arch/goldens) with packs/vibelang/vibelang.lang
node test/parity.mjs --corpus --pack durable      # only the goldens that use durable's keywords or own one of its codes
node test/parity.mjs --corpus --pack match --filter '^typescript/vibelang/cases/match' --show 3 --top 20
```

It prints the differences (`--show N` of them, with the first differing bytes), a per-pack table in corpus mode (goldens touching the pack, matches, and the same for goldens that touch only that pack), the top mismatch reasons (`--top N`; the first differing token of the text, or the missing/extra codes), and `parity: matched/total`. Other options: `--composition C`, `--goldens DIR --root SRC`, `--accepted FILE`, `--require-all`.

The porter's loop:

1. Write `packs/<p>/src/lower.ts` (and `check.ts`/`emit.ts`) as `packs/<p>/<p>.lang` names them; a hook module that does not exist yet is skipped, so the composition loads at every step.
2. Optionally add fixtures (`test/fixtures/generate-from-go.mjs <p>` builds them from the Go tests' string literals, with `generate.json` and `extra.txt`; service and schema use it): `packages/lang-mapper/test/fixtures/<p>/app/src/*` inputs with Go goldens in `goldens/<rel>.json` (see `fixtures/brand/generate.mjs`), and `parity.json` `{ "composition": "<path to a .lang>" }` when the pack needs a stand-in composition (brand uses `test/packs/vibe-prelude/vibe.lang`; the default is `packs/vibelang/vibelang.lang`).
3. Run `node test/parity.mjs --pack <p>` (fixtures) or `--corpus --pack <p>` and work down the top reasons.
4. Register each difference that belongs to another, unported pack as accepted, keyed by the golden's path without `.json`, with the reason: `test/fixtures/<p>/accepted.json` for fixtures (`{ "22.vibe": "effect function + try: the effect pack's lowering" }`), `packs/<p>/parity-accepted.json` for the corpus (`{ "typescript/vibelang/cases/x/main.vibe": "..." }`). Fixture mode fails while any difference is unaccepted; corpus mode reports only. Remove an entry when the other pack lands and the golden matches.

Some differences are intentional: where vibelangmapper reprints a statement list or a loop around a form, a pack lowers with splices (spec 5B) and never reprints untouched TypeScript, so the bytes differ. Such a fixture is accepted with the reason `splice lowering (spec 5B): type-check + runtime equivalent` and must pass `test/equivalence.mjs`, which `test/equivalence.test.mjs` runs for every pack: both projections are type-checked by the patched tsgo against a stub prelude carrying the runtime's match helpers (same diagnostic codes at the same source spans), then transpiled and run on sample inputs (same output, function results and bound names). `node test/equivalence.mjs --pack <p> [--corpus] [--filter RE] [--show N]` checks a pack's fixtures (or its corpus goldens in `packs/<p>/parity-accepted.json`); `--all` checks every accepted one, which tells an equivalent difference from a semantic one. A top-level `is` binding, whose lets vibelangmapper leaves undeclared (EK9001), carries the longer reason `… once vibelangmapper's undeclared top-level is lets (EK9001) are declared`, and the Go projection is compared with those names declared.

Packs that target effect (data, match, brand) write the prelude's names and helpers; the effect pack's prelude rule writes the one import line. A pack imports a helper or a shadowed prelude name with `ctx.prelude.use("vibelang-ts-mapper/prelude", name)` (hygienic: `$noMatch_1` when the file spells `$noMatch`), and the prelude rule folds those imports into its line. Until the effect pack lands, `test/packs/vibe-prelude/packs.lang` composes data, match and brand with a stand-in for that rule, so `--composition test/packs/vibe-prelude/packs.lang` compares them byte for byte; the data and match fixtures use it. Generate fixtures from Go tests with `test/fixtures/generate-go.mjs`.

## Analyzers (checkFile and transformEmit)

Type-aware rules run after the host's type check, in each pack's `check` hook over `ctx.virtual` (the lowered text, its AST and the span map back) with `ctx.queryType`; `.d.ts` cleanup runs in `emit` hooks. A rule whose default category is `off` reports only when the project turns its code on (`contentMappers[].options.rules: { "EK3801": "error" }`). `packages/lang-mapper/test/check-parity.mjs` replays the Go goldens as the lowering and compares the analyzers' codes and positions with the acceptance cases:

```sh
node test/check-parity.mjs [--pack durable] [--all]                 # in process, queryType answers found: false
VIBELANG_TSGO_REQUIRE=1 node test/check-parity.mjs --tsgo [--filter RE] [--located] [--dts-diff]   # patched tsgo + lang-mapper
node --test test/packs-check.test.mjs                               # focused fixtures with a scripted queryType
```

Differences that wait on another pack's lowering are listed with their reason in `test/check-parity-accepted.json`.
