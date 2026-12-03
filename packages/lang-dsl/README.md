# vibelang-lang-dsl

The `.lang` front-end of the VibeLang language kit ([spec](../../docs/plugins/tooling/lang-dsl-spec.md), work item C of the [plugin-architecture plan](../../docs/plugins/tooling/plugin-architecture-plan.md)). A language is configured only through `.lang` text. This package parses that text into the kit's JSON IR (`LanguageDefinition` of [`vibelang-lang`](../lang)). The formatter (`formatLang`) and the composition compiler (`compileComposition`, the `Composition` type) are in [`vibelang-lang-compose`](../lang-compose); the two are separate packages only to keep each under the 40 kB source limit. `vibelang-lang-mapper` (`packages/lang-mapper`, built in parallel) runs a composition.

The package has no dependencies and no `node:` imports, except `vibelang-lang-dsl/node`, which reads files. It is private, version 0.0.1. `vibelang-lang-cli` loads every definition file through `importDefinition` of `vibelang-lang-dsl/node`, so `language.lang` is found first, before a legacy `language.ts`, `.mjs` or `.json`.

```js
import { parseLang } from "vibelang-lang-dsl"
import { readLang } from "vibelang-lang-dsl/node"

const { document, diagnostics } = parseLang(text, { file: "language.lang" }) // never throws; LK06xx diagnostics
const doc = readLang("packs/vibelang/vibelang.lang")                          // throws LangError
```

## Grammar

Statements end at a line break, `;` or `,`. Strings are `"json-escaped"` or `'raw'`. Comments are `//` and `/* */`. Words may contain inner hyphens (`publish-due`). A block such as `prelude`, `run`, `skill` or `cli` takes either one item inline or `{ items }`.

```txt
document  := (language | file)*
language  := "language" NAME "{" (
               "target" NAME                            // what it lowers into; default typescript. `uses` is LK0608
             | "codes" STR | "doc" STR | "compiler" STR | "exportAll" BOOL | "nameField" NAME|false
             | "runtime" STR ("dev" STR)?
             | "hooks" STR                               // the kit's hooks module (IR: a string)
             | "hooks" ((lower|check|emit|module) "via" STR)+ // pack hooks (IR: { lower?, check?, emit?, module? })
             | "enum" NAME "{" NAME, ... "}"
             | "prelude" { namespace NAME; values NAME, ...; types NAME, ... }
             | "loader" NAME STR? ("hook" NAME)? "version" STR ("options" { k: literal, ... })?
             | "rewrite" "unit" (bigint|number) "{" NAME "=" (1eN | INT), ... "}"   // 1eN: N decimals; INT: times
             | "rewrite" "match" NAME STR "as" STR ("hook" NAME)?
             | "rewrite" "stmt" NAME pattern ("in" FORM, ...)? "->" (STR | "{" template "}")
             | "form" NAME "{" formStmt* "}"
             | "monad" NAME "{" bind NAME; combinators k -> fn, ...; throw -> fn; type RAW; return RAW;
                              lower run RAW, bind RAW; explicitColor BOOL; disallow NAME, ...; doc STR;
                              diagnostics { NAME CODE STR ... } "}"
             | "ontology" "{" object NAME { key NAME; title NAME; doc STR; field ... }?
                              | extend object NAME { field ... }
                              | rule NAME on TYPE { code; severity error|warning|suggestion|off; when PRED;
                                                    require PRED; at PATH; message STR; because STR;
                                                    fix replace PATH with STR (description STR)? }
                              | action NAME on TYPE { doc; tier; capabilities [..]; effects { reads [..], writes [..] };
                                                      allowedWhen { <rule body> }* }
                              | reserved NAME, ... | constructors { NAME NAME, ... } "}"
             | "compose" NAME, ...
             | "bridge" "{" rename L.x -> NAME | scope L.x inside L.y | L.m extends L.n
                            | lift L.m -> L.n via RAW | disallow L.m with L.n "}"
             | "run" { call NAME; provide NAME; options { k: string|boolean|number, ... };
                       provideOptions { k: FLAG TYPE negate?, ... }; effects NAME (schema NAME)?, ... }
             | "skill" { budget NUM; dont STR; example FORM STR }
             | "cli" { bin STR; command NAME STR { usage STR; subcommands W, ...; flags W, ... }? }
             ) "}"
formStmt  := keywords W, ... | type NAME | doc STR | extern BOOL | positional NAME | body required|optional
           | header (from F | inline F | "lead" F | F), ...      // or the spec's pattern: header name ("on" x: T)?
           | emit record | emit call STR (meta STR)? (body F)? (prefix STR)?
           | emit ontology object|action (backing STR)? (lead STR)? | emit hook NAME
           | field NAME (":" TYPE | ":" "(" pattern ")")? MOD* ("{" MOD* "}")?
           | syntax pattern | lower via STR | slot NAME           // a `syntax` form (IR: syntaxForms)
MOD       := list | repeat | required | inBody | key (none | W, ... | [W, ...]) | "=" DEFAULT
           | role W | loader W | collect W | as STR | doc STR | error STR | dialect (W | by F { k: W, ... })
DEFAULT   := literal | const NAME | keyword { kw: literal, ... } | when F == literal (and ...)* then literal else literal
TYPE      := string | int | number | boolean | word | ENUM | FORM-TYPE | code:KIND | expr|block|params|foreign | [STR, ...]
pattern   := ( STR | NAME (":" TYPE)? | "(" pattern ("|" pattern)* ")" "?"? )*
PRED      := PRED or PRED | PRED and PRED | not PRED | ( PRED ) | all(PRED, ...) | any(PRED, ...)
           | PATH (== | != | > | >= | < | <=) (literal | PATH) | PATH in [..] | PATH exists | PATH absent
           | PATH includes literal | PATH matches STR | PATH some (PRED) | PATH every (PRED) | PATH count (==|>=|<= N)+
file      := "file" STR ("when" "directive" STR)? "{" ("virtual" NAME "=" (LANG "(" SRC ")" | SRC) "supplemental"?)* "}"
SRC       := self | blocks(STR) | extract(SRC, LANG)
```

What the IR adds to `LanguageDefinition` (see [index.d.mts](index.d.mts); vibelang-lang's shape table accepts all of it): `target`, `compose`, `bridge`, `monads`, `syntaxForms` (forms with `syntax`, lowered by a pack hook), `hooks` as `string | { lower?, check?, emit?, module? }`, rule `severity` and `fix`, `ontology.extensions`, loader `module`. `forms` is always present. `extension` is not a statement: it comes from the first plain `file "*.x" { virtual main.ts = <language>(self) }` binding, because languages do not know about files. File bindings stay at the document level (`LangDocument.files`) and in `Composition.files`; they are not part of a definition, so a definition's hash does not depend on them. A form without `type` gets its id capitalised (`token` -> `Token`).

Every definition `parseLang` makes carries a non-enumerable function under `Symbol.for("vibelang.lang.locate")` (exported as `LOCATE`; `locate(definition, path)` calls it): it maps an IR path to where the text writes it. vibelang-lang's `validateDefinition` (LK03xx) and `compileComposition` (LK07xx) use it to place their diagnostics in the `.lang` file. [`src/codes.json`](src/codes.json) explains LK0601 to LK0608.

## Tests

`sh packages/lang-dsl/test/run.sh`. The tests parse the kit fixtures (their IR and hash must equal the committed `generated/language.json`), every example in the spec and a kitchen-sink file with every construct, and check every LK06xx diagnostic's code, span and text. `sh packages/lang-compose/test/run.sh` round-trips all of them, and every pack in `packs/`, through `formatLang`.

License: Apache-2.0.
