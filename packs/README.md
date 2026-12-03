# VibeLang packs

Each pack is a language defined in the `.lang` DSL ([spec](../docs/plugins/tooling/lang-dsl-spec.md)): `packs/<name>/<name>.lang` declares its keywords and forms, monads, diagnostic prefix and hook modules. `packs/vibelang/vibelang.lang` composes them and binds the files (`*.vibe`, `*.vibex`, and `*.ts`/`*.tsx` with `// @vibe`).

These are skeletons (plugin-architecture plan, work item C). The hook modules they name (`./src/lower.ts`, `./src/check.ts`, `./src/emit.ts`) are written by the porting workers (item E) against the runtime contract in the [plan](../docs/plugins/tooling/plugin-architecture-plan.md).

| Pack | Prefix | Targets | Declares |
| --- | --- | --- | --- |
| effect | EK | typescript | monad `effect` (bind `try`), `effect { }`, `error`, `fork`, `join`, `for concurrent` / `for try`, interruption blocks, tagged `catch`, `A!E!R` |
| service | SV | effect | `service`, `provide` |
| schema | SC | effect | `schema` (error, data, service kinds) |
| data | DT | effect | `data` |
| match | MT | typescript | `match`, `is` |
| brand | BR | typescript | `brand` |
| durable | DUR | effect | monad `workflow` (bind `try`), `task`, `workflow`, `spawn` |
| proofs | PF | typescript | `theorem`, `spec function`, `proof` |
| agent | AG | effect | no syntax (library modules) |
| jsx | JX | typescript | no syntax of its own (`.vibex` is projected to `.tsx`) |
| syntax | SX | typescript | `\|>`, `module` |

## Diagnostic codes

A composition's prefixes are unique (spec section 3, invariant 4), so effect keeps `EK` and every other pack reports under the prefix in its `.lang` file. `packs/<p>/codes.json` maps each legacy Go-mapper code the pack owns to its new code, keeping the number: `{ "EK8301": "BR8301" }` (effect's map is the identity). A legacy code is in exactly one map; ownership follows the docs' code families (07xx match, 09xx/12xx/30xx service, 15xx schema, 16xx/28xx data, 23xx/40xx/44xx syntax, 39xx jsx, 43xx proofs, 55xx/56xx/58xx durable, 83xx brand, the rest effect). A pack's hook reports the number only (`code: 8301`); lang-mapper adds the pack's prefix. Moving a code to another pack means moving its entry between the two maps.

Check them with `sh packages/lang-compose/test/run.sh`: every pack parses, `vibelang` composes clean with the bridge `durable.workflow extends effect.effect`, and all eleven compose together.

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
2. Optionally add fixtures: `packages/lang-mapper/test/fixtures/<p>/app/src/*` inputs with Go goldens in `goldens/<rel>.json` (see `fixtures/brand/generate.mjs`), and `parity.json` `{ "composition": "<path to a .lang>" }` when the pack needs a stand-in composition (brand uses `test/packs/vibe-prelude/vibe.lang`; the default is `packs/vibelang/vibelang.lang`).
3. Run `node test/parity.mjs --pack <p>` (fixtures) or `--corpus --pack <p>` and work down the top reasons.
4. Register each difference that belongs to another, unported pack as accepted, keyed by the golden's path without `.json`, with the reason: `test/fixtures/<p>/accepted.json` for fixtures (`{ "22.vibe": "effect function + try: the effect pack's lowering" }`), `packs/<p>/parity-accepted.json` for the corpus (`{ "typescript/vibelang/cases/x/main.vibe": "..." }`). Fixture mode fails while any difference is unaccepted; corpus mode reports only. Remove an entry when the other pack lands and the golden matches.


## Analyzers (checkFile and transformEmit)

Type-aware rules run after the host's type check, in each pack's `check` hook over `ctx.virtual` (the lowered text, its AST and the span map back) with `ctx.queryType`; `.d.ts` cleanup runs in `emit` hooks. A rule whose default category is `off` reports only when the project turns its code on (`contentMappers[].options.rules: { "EK3801": "error" }`). `packages/lang-mapper/test/check-parity.mjs` replays the Go goldens as the lowering and compares the analyzers' codes and positions with the acceptance cases:

```sh
node test/check-parity.mjs [--pack durable] [--all]                 # in process, queryType answers found: false
VIBELANG_TSGO_REQUIRE=1 node test/check-parity.mjs --tsgo [--filter RE] [--located] [--dts-diff]   # patched tsgo + lang-mapper
node --test test/packs-check.test.mjs                               # focused fixtures with a scripted queryType
```

Differences that wait on another pack's lowering are listed with their reason in `test/check-parity-accepted.json`.
