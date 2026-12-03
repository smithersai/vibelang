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

The packs other than effect still use `EK` codes in their docs; each now has its own prefix, because a composition's prefixes are unique (spec section 3, invariant 4). Renumbering those codes is part of porting each pack.

Check them with `sh packages/lang-compose/test/run.sh`: every pack parses, `vibelang` composes clean with the bridge `durable.workflow extends effect.effect`, and all eleven compose together.
