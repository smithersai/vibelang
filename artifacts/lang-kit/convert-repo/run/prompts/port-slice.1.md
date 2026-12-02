# Task: port the slice "threads" of <repo>/.smithers/flows/convert-repo/test/fixtures/chat-client into its language

You are the PortSlice step of a durable conversion flow. The working directory is the new language repository, made with `create-vibelang --lang`; its `language.ts` is the ontology the gate accepted. Follow step 3 and step 5 of the codebase-to-language skill (`vibe-lang skills get codebase-to-language`).

- Goal of the language: Declare support threads and the turns sent to a model provider.
- The original repository is a working copy at CONVERT_REPO. Its test command `node --test test/*.test.mjs` must still pass there, and its test files must stay byte for byte as they are.
- Add forms to `language.ts` only for what the slice writes by hand; keep the ontology. Put the types the forms lower to in `src/index.vibe` (set `runtime.dev`).
- The gate compares your `language.ts` with the accepted ontology: every object type, field (its kind, type, list and required), link, enum value, action (its object, tier and capabilities) and rule code stays. A form's declaration name may take the place of an object's key field. Add; do not replace.
- Add at least one real program of the slice under `examples/`, taken from the repository's own data, and run `vibe-lang test --update` once to write its golden.
- Rewrite README.md for this language: the template's text documents a `greet` form it no longer has, and `health` checks every block in it.
- Do not hand-edit `generated/`. Do not add a fix, codemod or migrate command.

## The accepted ontology (language.ts)

```ts
// A draft the gate accepts: the chat client's ontology, no surface forms yet.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  doc: "The providers, threads and turns of a chat client.",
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

## Inventory (from ReadRepo)

- schema `StoredThread` (src/store.vibe:3)
- service `ThreadStore` (src/store.vibe:9)
- function `titleOf` (src/store.vibe:13)
- type `Role` (src/threads.ts:3)
- type `Provider` (src/threads.ts:5)
- type `Thread` (src/threads.ts:10)
- type `Turn` (src/threads.ts:16)
- error `TurnRejected` (src/threads.ts:23)
- function `sendTurn` (src/threads.ts:26)

Test files that must not change:
- test/threads.test.mjs
