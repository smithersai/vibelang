# vibelang-lang-compose

The composition compiler of the VibeLang language kit ([spec](../../docs/plugins/tooling/lang-dsl-spec.md) section 3, work item C of the [plugin-architecture plan](../../docs/plugins/tooling/plugin-architecture-plan.md)), and `formatLang`, the `.lang` formatter. It works on the IR that [`vibelang-lang-dsl`](../lang-dsl) parses; it is a separate package only to keep each under the 40 kB source limit. No dependencies, no `node:` imports. Private, version 0.0.1.

```js
import { readLang } from "vibelang-lang-dsl/node"
import { compileComposition, formatLang } from "vibelang-lang-compose"

const packs = ["effect", "service", "schema", "data", "match", "brand", "durable", "proofs", "syntax", "vibelang"].map((p) => readLang(`packs/${p}/${p}.lang`))
const composition = compileComposition(packs, { root: "vibelang" }) // throws CompositionError (LK07xx)
const text = formatLang(packs[0])                                    // canonical .lang text
```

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

## Formatter

`formatLang(document)` prints canonical text: two-space indentation, one statement per line, the fewest parentheses that keep a predicate's nesting, `'raw'` strings for text with backslashes. `parseLang(formatLang(d)).document` deep-equals `d` for every construct. A language that has an `extension` but no file binding gets `file "*.x" { virtual main.ts = <name>(self) }`, which is how the kit's `language.ts` fixtures were converted.

## Tests

`sh packages/lang-compose/test/run.sh`: the packs compose clean, each invariant fails with its code at the `.lang` text that breaks it, and the formatter round-trips the kitchen sink, the kit fixtures, the template and every pack.

License: Apache-2.0.
