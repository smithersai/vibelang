---
name: codebase-to-language
description: "Turn an existing codebase into a language built with the VibeLang language kit: inventory its ontology, write an ontology-only language.ts first, add surface forms only where they save tokens, and port an existing superset lowerer as code-bearing forms pinned by a differential. Use when asked to convert a repository, model a domain as a language, or replace a hand-written lowerer."
---

# Convert a codebase to a language

Work in this order. Each step ends with checks that pass; do not start the next step on a red one.

## Hard don'ts

- Never clone, install, build or run elizaOS/eliza or `@elizaos/*` code outside a Cloudflare Sandbox. Clone it inside the sandbox, pass it no host credentials, and share no caches with trusted repositories.
- Do not add a fix, codemod or migrate command, or anything that edits user source; diagnostics may carry advice only.
- Do not hand-edit `generated/`; change the definition or `examples/` and run `vibe-lang build`.
- Do not invent examples. Every example is a real program under `examples/` that checks clean.

## 1. Inventory the ontology

Read the code, not the docs. List:

- Objects: nouns with identity (a key field) such as orders, threads, contracts.
- Links: fields that hold another object's key.
- Actions: entry points that change state outside the process (a payment, a post, a transfer). Note their effects and capabilities.
- Rules: guards and validations, with the error text the code already uses.

## 2. Write an ontology-only `language.ts`

No surface forms yet. This already gives `check`, `context`, `explainer` and `health`.

```ts language.ts
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  enums: { Role: ["user", "assistant"] },
  forms: {},
  ontology: {
    objects: {
      Provider: { key: "id", fields: { id: { type: "string", required: true }, model: { type: "string", required: true } } },
      Thread: { key: "id", title: "title", fields: { id: { type: "string", required: true }, title: { type: "string" }, provider: { type: "Provider", required: true } } },
      Turn: { key: "id", fields: { id: { type: "string", required: true }, thread: { type: "Thread", required: true }, role: { type: "Role", required: true }, text: { type: "string", required: true } } },
    },
    actions: {
      sendTurn: {
        on: "Turn", tier: "compensable", capabilities: ["model:call:*"],
        allowedWhen: [{ code: "CH2101", at: "role", require: { path: "role", equals: "user" }, message: "Only a user turn is sent to the provider." }],
      },
    },
  },
})
```

```sh
vibe-lang check
vibe-lang build
vibe-lang context --focus Thread
vibe-lang health --json
```

`vibe-lang build` writes `generated/` (the explainer among it); `health` fails on stale generated files, so build before it.

Every rule has a code with the language's prefix and the message a user should read. Keep domain rules out of capability metadata: only an action's tier, capabilities and effects go there.

## 3. Add forms where a surface saves tokens

Add a form only for something people write often and by hand. A form is data: keys, types, defaults, a header. Check each new form against a real program in `examples/`:

```tweet
thought Parking "parking lots are the only place where everyone agrees that the lines are the law"

tweet ParkingLines from Parking {
  max 240
  variants 6
}
```

```vibe
// lowered
export const Parking: __tweetfixture.Thought = { name: "Parking", text: "parking lots are the only place where everyone agrees that the lines are the law" }
```

Then `vibe-lang build`, `vibe-lang test --update` once to write goldens, and `vibe-lang skill --check`.

## 4. A codebase that already has a superset lowerer

When the codebase compiles its own language to VibeLang (a hand-written lexer, header regular expressions, literal rewrites), port it instead of redesigning it:

- Top-level declarations become forms. Forms that hold host code use `code:expression`, `code:type`, `code:params` and `code:block` fields, emitted with `emit: { call }`, `{ ontology: "object" | "action" }` or, last, a `hook`.
- Literal rewrites (`1 ether`, `7 days`, checksummed addresses) become `rewrite.literals`; line rewrites such as `require ... else` become `rewrite.statements`.
- Effectful steps (an external compiler, a file read) become named `loaders` implemented in the hooks module and injected in tests.
- Pin the port with a differential: run the old lowerer read-only over its own example programs, commit its outputs as references, and require byte-equal output from the kit. Record every form as declarative, hook or not ported, with the reason.

```ts language.ts
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "ledger-slice", extension: ".led", runtime: { module: "ledger-slice" },
  prelude: { namespace: "__led", values: ["RequireFailed"] },
  rewrite: {
    literals: [{ kind: "unit", type: "bigint", units: { wei: { decimals: 0 }, ether: { decimals: 18 }, days: { times: "86400" } } }],
    statements: [{ keyword: "require", pattern: [{ name: "cond", type: "code:expression" }, { lit: "else" }, { name: "message", type: "string" }], as: "if (!($cond)) throw new $ns.RequireFailed({ where: $name.str, message: $message.raw })" }],
  },
  forms: {
    query: {
      type: "Query",
      emit: { call: "query", meta: "{ name: $name.str }", body: "run", prefix: "effect ($params) =>" },
      header: { parts: [{ field: "params" }] },
      fields: { params: { key: false, type: "code:params" }, run: { key: false, type: "code:block" } },
    },
  },
})
```

The kit's eth-lang slice is such a port. Its lowering keeps the old lowerer's output:

```eth
query Floor on Local (floor: bigint = 1 ether) {
  require floor > 0n else "floor must be positive"
  return floor + 7 days
}
```

```vibe
// lowered
export const Floor = __eth.query({ name: "Floor", chain: Local, params: [{ name: "floor", type: "bigint", optional: true }] }, effect (floor: bigint = 1000000000000000000n) => {
  if (!(floor > 0n)) throw new __eth.RequireFailed({ where: "Floor", rule: "floor > 0n", message: "floor must be positive" })
  return floor + 604800n
})
```

## 5. Port one slice, tests green

Port one vertical slice end to end (one object, one action, one example program), then widen. A slice is done when all of these pass:

```sh
vibe-lang build --check
vibe-lang check
vibe-lang test
vibe-lang skill --check
vibe-lang health
```

Then move the next slice. Keep the old implementation until the differential and the language's own tests both pass on the new one.

---

# Task: draft the ontology of <repo>/.smithers/flows/convert-repo/test/fixtures/chat-client

You are the DraftOntology step of a durable conversion flow. Follow steps 1 and 2 of the skill above: inventory the ontology, then write an ontology-only `language.ts`.

- Goal of the language: Declare support threads and the turns sent to a model provider.
- Slice to port in a later step: threads
- Write the definition to the file named by the CONVERT_OUTPUT environment variable. It default-exports `defineLanguage({...})` imported from "vibelang-lang".
- `forms` is `{}`. Objects, links, enums, actions and rules only. Pick a lowercase `name`, an `extension` of your own (a dot and a word), a `codes` prefix of two capital letters, and `runtime: { module: <name> }`.
- Every rule has a code with that prefix and the message the code already uses. Capability patterns use the VIP-58 action vocabulary.
- Change no file of the repository; the working directory is a copy of it.

## Inventory (from ReadRepo)

Repository: <repo>/.smithers/flows/convert-repo/test/fixtures/chat-client (4 files)

Exported declarations:
- schema `StoredThread` (src/store.vibe:3)
- service `ThreadStore` (src/store.vibe:9)
- function `titleOf` (src/store.vibe:13)
- type `Role` (src/threads.ts:3)
- type `Provider` (src/threads.ts:5)
- type `Thread` (src/threads.ts:10)
- type `Turn` (src/threads.ts:16)
- error `TurnRejected` (src/threads.ts:23)
- function `sendTurn` (src/threads.ts:26)

Entry points:
- main: src/threads.ts (package.json)

Test files (PortSlice must leave them unchanged):
- test/threads.test.mjs

## The gate rejected draft 1

Write a corrected definition to the same file. The diagnostics, as JSON:

```json
[
  {
    "file": "language.ts",
    "line": 1,
    "column": 1,
    "category": "error",
    "code": "LK0302",
    "text": "$.ontology.objects.Thread.fields.provider.type: unknown type `Provider`. Valid types: string, int, number, boolean, word, Role, Thread, Turn, code:expression, code:type, code:block, code:params, code:foreign.",
    "origin": "kit"
  },
  {
    "file": "language.ts",
    "line": 1,
    "column": 1,
    "category": "error",
    "code": "LK0308",
    "text": "$.ontology.actions.sendTurn.allowedWhen[0].code: `XX2101` must be `CH` and four digits.",
    "origin": "kit"
  }
]
```

The rejected draft:

```ts
// A draft the gate rejects: a field names a type that does not exist, and a rule code is outside the prefix.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  enums: { Role: ["user", "assistant"] },
  forms: {},
  ontology: {
    objects: {
      Thread: { key: "id", fields: { id: { type: "string", required: true }, provider: { type: "Provider", required: true } } },
      Turn: { key: "id", fields: { id: { type: "string", required: true }, thread: { type: "Thread", required: true }, role: { type: "Role", required: true } } },
    },
    actions: {
      sendTurn: {
        on: "Turn", tier: "compensable", capabilities: ["model:call:*"],
        allowedWhen: [{ code: "XX2101", at: "role", require: { path: "role", equals: "user" }, message: "Only a user turn is sent to the provider." }],
      },
    },
  },
})
```
