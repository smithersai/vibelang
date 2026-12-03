# vibelang-lang-dsl

The `.lang` front-end of the VibeLang language kit ([spec](../../docs/plugins/tooling/lang-dsl-spec.md), work item C of the [plugin-architecture plan](../../docs/plugins/tooling/plugin-architecture-plan.md)). A language is configured only through `.lang` text. This package parses that text into the kit's JSON IR (`LanguageDefinition` of [`vibelang-lang`](../lang)), formats IR back to text, and compiles a set of languages into a statically checked `Composition`. `vibelang-lang-mapper` (`packages/lang-mapper`, built in parallel) runs that composition.

The package has no dependencies and no `node:` imports, except `vibelang-lang-dsl/node`, which reads files. It is private, version 0.0.1.

```js
import { compileComposition, formatLang, parseLang } from "vibelang-lang-dsl"
import { readLang } from "vibelang-lang-dsl/node"

const { document, diagnostics } = parseLang(text, { file: "language.lang" }) // never throws; LK06xx diagnostics
const composition = compileComposition([readLang("packs/vibelang/vibelang.lang"), ...packs]) // throws CompositionError (LK07xx)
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

What the IR adds to `LanguageDefinition` (see [index.d.mts](index.d.mts)): `target`, `compose`, `bridge`, `monads`, `syntaxForms` (forms with `syntax`, lowered by a pack hook), `hooks` as `string | { lower?, check?, emit?, module? }`, rule `severity` and `fix`, `ontology.extensions`, loader `module`. `forms` is always present. `extension` is not a statement: it comes from the first plain `file "*.x" { virtual main.ts = <language>(self) }` binding, because languages do not know about files. File bindings stay at the document level (`LangDocument.files`) and in `Composition.files`; they are not part of a definition, so a definition's hash does not depend on them. A form without `type` gets its id capitalised (`token` -> `Token`).

`formatLang(document)` prints canonical text, and `parseLang(formatLang(d)).document` deep-equals `d`. A language that has an `extension` but no file binding gets `file "*.x" { virtual main.ts = <name>(self) }`.

## Composition

`compileComposition(inputs, { root?, files? })` takes definitions or `LangDocument`s and checks the five invariants of spec section 3:

| Invariant | Code |
| --- | --- |
| Disjoint syntax slots: form keywords, statement heads, units, literals, monad colors and binds. A bridge `rename` or `scope` resolves a collision; monads the lattice relates may share a bind. | LK0701 |
| An acyclic `target` DAG ending in `typescript` | LK0702 |
| An explicit monad lattice: every two monads are related by `extends`/`lift` or `disallow`ed, without cycles or contradictions | LK0703 |
| Unique diagnostic prefixes (not LK, TS), codes under their language's prefix and used once, unique helper namespaces | LK0704 |
| An additive ontology: one declaring language per object type, `extend object` elsewhere, agreeing field types, unique rule ids and action names | LK0705 |

Bridge references that name nothing are LK0706, bad file bindings LK0707, bad `compose` lists LK0708. `checkComposition` returns `{ composition?, diagnostics }` instead of throwing. Diagnostics of definitions made by `parseLang` are placed at the `.lang` text; others at 1:1 with `language`. [`src/codes.json`](src/codes.json) explains each code.

The `Composition` type is exported from [index.d.mts](index.d.mts). It is plain JSON, and later versions only add optional members. This example:

```txt
language effect {
  codes "EK"
  runtime "vibelang-runtime"
  monad effect { bind try; lower run $gen, bind yield* }
}
language eth {
  target effect
  codes "ETH"
  runtime "@eth/runtime"
  hooks lower via "./src/lower.ts"
  form token { type Token; field symbol: string required }
  rewrite unit bigint { ether = 1e18 }
}
file "*.eth" { virtual main.ts = eth(self) }
```

compiles (`compileComposition(document, { root: "eth" })`) to:

```jsonc
{
  "kit": 1,
  "root": "eth",
  "order": ["eth", "effect", "typescript"],          // each language before its target; typescript last
  "languages": { "eth": { "kit": 1, "name": "eth", "extension": ".eth", "target": "effect", /* ... */ }, "effect": { /* ... */ } },
  "bridge": { "rename": [], "scope": [], "extends": [], "lift": [], "disallow": [] },   // entries carry `language`
  "files": [{ "glob": "*.eth", "virtuals": [{ "name": "main.ts", "language": "eth", "source": { "self": true } }] }],
  "monadLattice": { "monads": { "effect.effect": { "language": "effect", "name": "effect", "bind": "try", "parents": [] } }, "extends": [], "lifts": [], "disallow": [] },
  "diagnosticPrefixes": { "EK": "effect", "ETH": "eth" },
  "namespaces": { "effect": "__effect", "eth": "__eth" },
  "slots": [
    { "slot": "color", "token": "effect", "language": "effect", "owner": "effect" },
    { "slot": "bind", "token": "try", "language": "effect", "owner": "effect" },
    { "slot": "declaration", "token": "token", "language": "eth", "owner": "token" },
    { "slot": "unit", "token": "ether", "language": "eth", "owner": "ether" }
  ],
  "ontology": { "objects": { "Token": { "language": "eth", "extendedBy": [], "fields": { "symbol": { "language": "eth", "type": "string" } } } }, "rules": {}, "actions": {} }
}
```

## Tests

`sh packages/lang-dsl/test/run.sh`. The tests parse the kit fixtures (their IR and hash must equal the committed `generated/language.json`), every example in the spec, every pack in [`packs/`](../../packs), and a kitchen-sink file with every construct, then round-trip each through `formatLang`.

License: Apache-2.0.
