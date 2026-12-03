# `.lang` Meta-DSL & Composable Language Kit Specification

> A declarative, self-hosting DSL for defining composable TypeScript-targeted languages, monads, and cross-file ontologies — compiled into a single stock TypeScript 7.1 `contentMapper` using a minimal (~65-line) upstream `tsgo` patch.

---

## 1. Core Architectural Separation

| Layer | Responsibility | Knows about files? | Knows about `tsgo`? |
|---|---|---|---|
| **`language`** | Syntax (`form`, `monad`, `rewrite`, `loader`), `ontology`, `rule`s, lowering to `target` | **No** | **No** |
| **`compose` / `bridge`** | Statically verified composition of multiple `language` packs | **No** | **No** |
| **`file` / `virtual`** | Volar-style mapping from files, directives, or embedded blocks to virtual documents | **Yes** | **No** |
| **Runtime Adapter (`lang-mapper`)** | Runs the compiled language DAG as a TS 7.1 `contentMapper` JSON-RPC process | **Yes** | **Yes (protocol only)** |
| **Minimal `tsgo` Patch** | `directive`, `checkFile` (`queryType` + `projectFileNames` + `fixes`/`category`), `transformEmit` | **Yes** | **Upstream TS 7.1 + ~65 LOC** |

---

## 2. Pure `language` Definition

A `language` is completely decoupled from file extensions. It declares **what it lowers into** via `target` (default: `typescript`).

```txt
language effect {
  target typescript
  codes "EK"
  runtime "vibelang-runtime"

  monad effect {
    bind try
    combinators all -> Effect.all, race -> Effect.race, forEach -> Effect.forEach
    throw -> Effect.fail
    type Effect<A, E = never, R = never>
    return A ! E ! R
    lower run $gen, bind yield*
    explicitColor true
    disallow async

    diagnostics {
      missingColor EK0101 "`try` can only be used inside an `effect` function"
      badBindType  EK0102 "Expected an `Effect` value after `try`"
    }
  }

  form brand {
    syntax "brand" name "=" base ("where" pred: expr)?
    lower via "./brand-lower.ts"
  }
}
```

### Higher-Level Language Targeting Another Language

```txt
language eth {
  target effect                          // lowers into `effect` -> `typescript`
  codes "ETH"
  runtime "@eth/runtime"

  loader solidity "./solc-loader.ts" version "1"

  rewrite unit bigint { ether = 1e18, gwei = 1e9, wei = 1 }
  rewrite stmt require(cond: expr) "else" msg: expr in action -> {
    if (!($cond)) throw new RequireFailed($msg)
  }

  form token {
    header name ("from" abi: file using solidity)? ("on" chain: Chain)?
    field symbol: string required
    field decimals: int = 18
    emit ontology object
  }

  ontology {
    object Token { key name, title symbol }

    action transfer on Token {
      tier irreversible                  // "sealed" | "compensable" | "irreversible"
      capabilities ["wallet:sign"]
      effects { reads ["balance"], writes ["balance"] }
    }

    rule PositiveCap on Token {
      code ETH0101
      severity error                     // overridable in tsconfig options: error | warning | off
      when mintable == true
      require cap > 0
      message "Mintable tokens must declare a positive cap"
      fix replace cap with "1"           // optional ESLint-style auto-fix
    }
  }
}
```

---

## 3. Statically Safe `compose` & `bridge`

Composing packs is checked **at language build time** — ambiguous or unsafe combinations fail before any user program compiles.

```txt
language vibelang {
  compose effect, data, match, schema, service, brand, durable, proofs

  bridge {
    // 1. Disambiguate colliding keywords/units/statements
    // rename durable.task -> job
    // scope eth.require inside eth.action

    // 2. Declare monad/color lattice explicitly
    durable.workflow extends effect.effect
    // lift effect.effect -> tx.tx via Tx.fromEffect
  }
}
```

### 5 Static Composition Invariants
1. **Disjoint syntax slots:** Every `form` keyword, `monad` color/bind, `rewrite` unit, and statement head occupies a typed syntactic slot. Collisions fail at compose-time unless `rename`d or `scope`d in `bridge`.
2. **Acyclic `target` DAG + automatic `spanmap` chaining:** `eth` → `effect` → `typescript` is topologically sorted; cycles are rejected; each lowering pass composes its `spanmap` back to the host file.
3. **Explicit monad/color lattice:** Two monads cannot silently nest or interact unless a `bridge` declares `extends`, `disallow`, or `lift A -> B via fn`.
4. **Disjoint diagnostic & hygienic identifier namespaces:** Diagnostic prefixes (`EK`, `ETH`, `DUR`) must be unique. Every lowered helper (`$gen`, `$Name$Definition`, `__eth`) is generated via **Babel-style scoped UID hygiene** (`scope.fresh(name)`), preventing collisions with user identifiers or sibling packs.
5. **Additive cross-file ontology graph:** Multiple packs may `extend object` or attach `rule`s / `allowedWhen` constraints onto shared ontology types; conflicting field types or duplicate rule IDs fail statically.

---

## 4. Volar-Style `file` & `virtual` Projections

Files bind languages and project one canonical virtual TS file plus zero or more `supplemental` or embedded virtual files:

```txt
// Whole-file custom extension
file "*.vibe" {
  virtual main.ts   = vibelang(self)
  virtual proofs.ts = proofs(self) supplemental   // type-checked by TS, erased from emit
}

// Directive-gated opt-in on stock .ts / .tsx (uses TS Patch #1)
file "*.ts" when directive "@vibe" {
  virtual main.ts = vibelang(self)
}

// Multi-language / embedded virtual files (Volar VirtualCode tree)
file "*.eth" {
  virtual main.ts      = eth(self)
  virtual contract.sol = extract(self, solidity)
}

file "*.vibe.md" {
  virtual code.ts = vibelang(blocks("vibe"))
}
```

---

## 5. Lowering IR Guarantees (Volar + Babel + ESLint)

### A. Per-Span Feature Flags (from Volar `CodeInformation`)
Every emitted mapping segment carries explicit editor feature flags:
```ts
type SpanFeatures = {
  verify?: boolean      // show TS diagnostics on this span (false -> DiagnosticDirective ignore)
  navigation?: boolean  // go-to-def / rename (false on duplicate synthetic copies)
  completion?: boolean  // autocomplete (false inside synthetic boilerplate)
  semantic?: boolean    // hover / inlay hints
}
```

### B. Patch-Only Splice Lowering (from Babel / `magic-string`)
Untouched TypeScript is **never reprinted**. Lowering produces minimal range splices (`insert` / `replace` / `move`) over the source buffer so comments, formatting, and untouched TS stay byte-for-byte intact and `spanmap`s remain compact and exact.

### C. Auto-Fixing, Configurable Rules (from ESLint)
Every `rule` supports:
- `severity: "error" | "warning" | "suggestion" | "off"` (overridable per project in `tsconfig.json` `contentMappers[].options.rules`)
- Optional `fix` edits (`{ description, edits: [{ fileName?, start, length, newText }] }`) surfaced over `checkFile` diagnostics.

---

## 6. Compilation onto the Minimal TS 7.1 Patch (`tsgo-contentmappers-ext.patch`)

| `.lang` Feature | TS 7.1 `contentMappers` Hook |
|---|---|
| `file "*.ts" when directive "@vibe"` | **Patch #1:** `contentMappers[].directive` |
| `loader`s (`from "./Coin.sol"`), runtime checks | **Stock:** `openProject` (`watchedFiles`, `configIdentity`, `optionDiagnostics`) |
| `form` + `monad` + `rewrite` + `virtual main` / `supplemental` + `SpanFeatures` | **Stock:** `transform` (`text`, `mappings`, `diagnostics`, `diagnosticDirectives`, `supplemental`) |
| Cross-file `ontology`, `rule`s (`severity` + `fix`), monad type checks, `$gen` error rewriting | **Patch #2:** `checkFile` (with `projectFileNames` eviction + reverse `queryType` + `category`/`fixes`) |
| Clean `.d.ts` & `.js` output | **Patch #3:** `transformEmit` |
| Grammars (Lark / Tree-sitter / TextMate), `SKILL.md`, docs, CLI, `run` | Pure JS packages reading compiled `.lang` IR — never touch `tsgo` |
