# chatops: a language for <repo>/.smithers/flows/convert-repo/test/fixtures/chat-client

Declare support threads and the turns sent to a model provider.

A durable conversion flow read the repository, drafted its ontology, gated the draft, scaffolded the language, ported the slice "threads" and verified it. This is the pull request body; the explainer page the language's build generated is `explainer.html` beside it.

## Before

- 4 files; 4 types, 1 schema, 1 service, 1 error, 2 functions exported (.vibe read with vibelang --estree; .ts with an export-line pass).
- Entry points: `src/threads.ts` (main).
- `node --test test/*.test.mjs` exited 0 before any change, over 1 test file.

The slice "threads" in the code:

| Kind | Name | Where |
| --- | --- | --- |
| schema | `StoredThread` | src/store.vibe:3 |
| service | `ThreadStore` | src/store.vibe:9 |
| type | `Role` | src/threads.ts:3 |
| type | `Provider` | src/threads.ts:5 |
| type | `Thread` | src/threads.ts:10 |
| type | `Turn` | src/threads.ts:16 |
| error | `TurnRejected` | src/threads.ts:23 |
| function | `sendTurn` | src/threads.ts:26 |

The slice's source before the port:

`src/store.vibe`:

```vibe
// Where the chat client keeps threads between sessions.

export schema StoredThread {
  id: string
  title: string
  provider: string
}

export service ThreadStore {
  load(id: string): StoredThread!!
}

export effect function titleOf(id: string): string!!ThreadStore {
  const store = try ThreadStore
  const thread = try store.load(id)
  return thread.title
}
```

`src/threads.ts`:

```ts
// The chat client's model: a provider answers threads, and a thread holds turns.

export type Role = "user" | "assistant"

export interface Provider {
  readonly id: string
  readonly model: string
}

export interface Thread {
  readonly id: string
  readonly title?: string
  readonly provider: Provider
}

export interface Turn {
  readonly id: string
  readonly thread: Thread
  readonly role: Role
  readonly text: string
}

export class TurnRejected extends Error {}

/** Sends a user turn to the thread's provider and returns the provider's answer as the next turn. */
export function sendTurn(turn: Turn, answer: (text: string) => string): Turn {
  if (turn.role !== "user") throw new TurnRejected("Only a user turn is sent to the provider.")
  return { id: `${turn.id}-reply`, thread: turn.thread, role: "assistant", text: answer(turn.text) }
}
```

## After

- Language `chatops`, files `*.chat`, rule codes `CH`: 3 forms (provider, thread, turn), 3 object types, 2 links, 1 action, 1 rule.
- Ontology accepted on draft 2 of at most 3; rejected drafts: 1 (LK0302, LK0308).
- Slice ported on attempt 1: `node --test test/*.test.mjs` still exits 0, 1 of 1 test files are byte for byte unchanged, and `language.ts` keeps every object type, field, link, enum value, action and rule code of the accepted ontology.
- The port changed no source file of the repository, so the test command's second run shows only that the copy is intact. Nothing compares the language's programs with the behavior of the original code.
- Verified with the language's own scripts: `build` exit 0, `test` exit 0.
- Recorded: skipped: jj is not installed on this host; Record commits to a bookmark with jj.

`examples/support.chat`:

```chatops
// The support slice of the chat client: one provider, one thread and the user's first turn.

provider Scripted {
  model "scripted-echo"
}

thread Billing {
  title "Billing help"
  via Scripted
}

turn Opening {
  in Billing
  role user
  text "My invoice shows the wrong month."
}
```

### The port as a diff

The language repository against the scaffold create-vibelang wrote:

````diff
diff --git a/scaffold/README.md b/language/README.md
index ee09704..b37cad3 100644
--- a/scaffold/README.md
+++ b/language/README.md
@@ -1,65 +1,21 @@
 # chatops
 
-> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.
-
-`chatops` is VibeLang plus one declaration form, `greet`, built with the VibeLang language kit. A `.chat` file is a VibeLang module whose `greet` declarations the kit lowers, line for line, to typed constants, so compiler errors and stack traces point at the `.chat` lines.
+`chatops` declares the providers, threads and turns of a chat client. A `.chat` file is a VibeLang module whose declarations the kit lowers, line for line, to typed constants.
 
 ```chatops
-greet Ada {
-  who "Ada Lovelace"
+provider Scripted {
+  model "scripted-echo"
 }
 
-greet Grace {
-  who "Grace Hopper"
-  tone formal
-  times 2
+thread Billing {
+  title "Billing help"
+  via Scripted
 }
 ```
 
-`tone` is one of `warm`, `formal` or `brief` (default `warm`); `times` is at most 3 (rule `GR2001`).
-
-## First steps
-
-```sh
-npm run build    # write generated/ from language.ts; commit generated/
-npm run test     # the checks CI runs
-```
-
-`npm run build` writes `generated/`: the definition as JSON, the grammars, the editor files, the SKILL an agent reads, an explainer page and a playground. It also fills the `vibelang` field of `package.json`. Run it after every change to `language.ts` or `examples/`, and commit the result.
-
-`npm run test` runs, in order:
-
-```sh
-vibe-lang build --check    # generated/ is current
-vibe-lang check            # every .chat file lowers and type-checks, and the rules hold
-vibe-lang test             # goldens in test/cases, then the recorded examples in test/replay
-vibe-lang skill --check    # every block in the generated SKILL checks
-vibe-lang health --write   # docs, corpus and registry field; writes generated/health.json
-```
-
-## Run and replay
+A turn is sent to its provider only when its role is `user` (rule `CH2101`).
 
 ```sh
-vibe-lang run examples/hello.chat                    # says each greeting through the Greeter service
-vibe-lang replay examples/hello.chat                 # the same, answered from test/replay/hello.replay.json
-vibe-lang replay examples/hello.chat --record --live # records the Greeter calls again
+npm run build
+npm run test
 ```
-
-`Greeter` is listed in `run.effects` in `language.ts`, so its calls are recorded at the service boundary and replayed in tests: `vibe-lang test` replays every example that has a recording and compares its output with `test/replay/<name>.stdout.txt`. The scripted `Greeter` in `src/index.vibe` needs no network and no credentials.
-
-## Files
-
-| Path | What it is |
-| --- | --- |
-| `language.ts` | The definition: forms, enums, rules, the run entry and the bin |
-| `src/index.vibe` | The runtime: the `Greeting` type, the `Greeter` service and `runProgram` |
-| `examples/` | Real programs; goldens, the SKILL examples and recordings come from here |
-| `corpus/` | Programs for `vibe-lang health`; the first line says `// corpus: ok` |
-| `test/cases/` | Goldens, rewritten by `vibe-lang test --update` |
-| `test/replay/` | Recorded service calls and the output they produced |
-| `bin/chatops.mjs` | The language's own bin: the kit's commands under the name `chatops` |
-| `generated/` | Written by `vibe-lang build`; never edit it by hand |
-
-## Requirements
-
-Node 22.22.3 (22.x) or Node 24.11.1 or later. The kit packages (`vibelang-lang-*`) are not on npm yet, so `npm install` works only against a linked VibeLang checkout, and replay needs a `vibelang-runtime` with `Test.recordService`.
diff --git a/language/examples/support.chat b/language/examples/support.chat
new file mode 100644
index 0000000..fc7ea07
--- /dev/null
+++ b/language/examples/support.chat
@@ -0,0 +1,16 @@
+// The support slice of the chat client: one provider, one thread and the user's first turn.
+
+provider Scripted {
+  model "scripted-echo"
+}
+
+thread Billing {
+  title "Billing help"
+  via Scripted
+}
+
+turn Opening {
+  in Billing
+  role user
+  text "My invoice shows the wrong month."
+}
diff --git a/scaffold/language.ts b/language/language.ts
index 7b55282..eac0a17 100644
--- a/scaffold/language.ts
+++ b/language/language.ts
@@ -1,17 +1,17 @@
-// A draft the gate accepts: the chat client's ontology, no surface forms yet.
+// The chatops language: the ontology drafted from the chat client, with surface forms for the ported slice (threads).
 import { defineLanguage } from "vibelang-lang"
 
 export default defineLanguage({
-  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
-  doc: "The providers, threads and turns of a chat client.",
+  kit: 1, name: "chatops", extension: ".chat", codes: "CH",
+  doc: "Declare providers, threads and turns of a chat client.",
+  runtime: { module: "chatops", dev: "./src/index.vibe" },
   enums: { Role: ["user", "assistant"] },
-  forms: {},
+  forms: {
+    provider: { type: "Provider", doc: "A model provider.", fields: { model: { type: "string", required: true, doc: "The model the provider calls." } } },
+    thread: { type: "Thread", doc: "A conversation.", fields: { title: { type: "string", doc: "What the thread is about." }, provider: { key: "via", type: "Provider", required: true, doc: "The provider that answers." } } },
+    turn: { type: "Turn", doc: "One message in a thread.", fields: { thread: { key: "in", type: "Thread", required: true, doc: "The thread it belongs to." }, role: { type: "Role", required: true, doc: "Who speaks." }, text: { type: "string", required: true, doc: "What is said." } } },
+  },
   ontology: {
-    objects: {
-      Provider: { key: "id", fields: { id: { type: "string", required: true }, model: { type: "string", required: true } } },
-      Thread: { key: "id", title: "title", fields: { id: { type: "string", required: true }, title: { type: "string" }, provider: { type: "Provider", required: true } } },
-      Turn: { key: "id", fields: { id: { type: "string", required: true }, thread: { type: "Thread", required: true }, role: { type: "Role", required: true }, text: { type: "string", required: true } } },
-    },
     actions: {
       sendTurn: {
         on: "Turn", tier: "compensable", capabilities: ["model:call:*"],
diff --git a/scaffold/package.json b/language/package.json
index b53f85b..7ebe68d 100644
--- a/scaffold/package.json
+++ b/language/package.json
@@ -39,8 +39,19 @@
     "extension": ".chat",
     "definition": "language.ts",
     "language": "generated/language.json",
-    "hash": "",
+    "hash": "b2c9bb25fc081446ba21c805334ee7260ec1845d668e5a054ef3ebaf3158d5aa",
     "compiler": "0.0.15",
+    "skill": "generated/skills/chatops/SKILL.md",
+    "grammar": {
+      "lark": "generated/chatops.lark",
+      "treeSitter": "generated/tree-sitter",
+      "textmate": "generated/syntaxes/chatops.tmLanguage.json"
+    },
+    "explainer": "generated/explainer.html",
+    "playground": "generated/playground.html",
+    "mcp": {
+      "command": "vibe-lang mcp --stdio"
+    },
     "health": "generated/health.json"
   }
 }
diff --git a/scaffold/src/index.vibe b/language/src/index.vibe
index 30cd7ce..f197c0c 100644
--- a/scaffold/src/index.vibe
+++ b/language/src/index.vibe
@@ -1,56 +1,21 @@
-// The runtime of the language: the type every `greet` declaration lowers to, the Greeter service and the run entry.
+// The runtime of the chatops language: the types every declaration lowers to.
 
-export schema Tone = "warm" | "formal" | "brief"
+export schema Role = "user" | "assistant"
 
-export schema Greeting {
+export schema Provider {
   name: string
-  who: string
-  tone: Tone
-  times: Schema.Int
+  model: string
 }
 
-/**
- * The effect a program performs. `vibe-lang replay` records and replays its calls (run.effects). The fixed key
- * names it in test/replay recordings, so they stay valid when the package is renamed.
- */
-export service Greeter {
-  static readonly key = "Greeter"
-  greet(who: string, tone: Tone, times: number): string!!
-}
-
-function phrase(who: string, tone: Tone): string {
-  if (tone === "formal") return `Good day, ${who}.`
-  if (tone === "brief") return `Hi ${who}.`
-  return `Hello, ${who}!`
-}
-
-/** A scripted Greeter: deterministic, offline, no credentials. Replace it with a real service when you have one. */
-export const GreeterScripted = Layer.succeed(Greeter, {
-  greet: (who: string, tone: Tone, times: number) => succeed(Array.from({ length: times }, () => phrase(who, tone)).join(" ")),
-})
-
-export interface LiveOptions {}
-
-/** The layer `vibe-lang run` provides (run.provide). Build real clients lazily, so replay needs no credentials. */
-export function live(options: LiveOptions = {}) {
-  return GreeterScripted
-}
-
-export interface RunOptions {
-  readonly only?: string
-}
-
-function isGreeting(value: unknown): value is Greeting {
-  return typeof value === "object" && value !== null && "who" in value && "tone" in value && "times" in value
+export schema Thread {
+  name: string
+  title?: string
+  provider: Provider
 }
 
-/** Says every exported greeting, one line each. */
-export effect function runProgram(exports: Readonly<Record<string, unknown>>, options: RunOptions = {}): void!!Greeter {
-  const greeter = try Greeter
-  for (const [name, value] of Object.entries(exports)) {
-    if (options.only !== undefined && options.only !== name) continue
-    if (!isGreeting(value)) continue
-    const text = try greeter.greet(value.who, value.tone, value.times)
-    try Console.log(`greet ${name}: ${text}`)
-  }
+export schema Turn {
+  name: string
+  thread: Thread
+  role: Role
+  text: string
 }
diff --git a/language/test/cases/support.golden.json b/language/test/cases/support.golden.json
new file mode 100644
index 0000000..feb7f22
--- /dev/null
+++ b/language/test/cases/support.golden.json
@@ -0,0 +1,42 @@
+{
+  "lowered": "import * as __chatops from \"../src/index.vibe\"; // The support slice of the chat client: one provider, one thread and the user's first turn.\n\nexport const Scripted: __chatops.Provider = { name: \"Scripted\", model: \"scripted-echo\" }\n\n\n\nexport const Billing: __chatops.Thread = { name: \"Billing\", title: \"Billing help\", provider: Scripted }\n\n\n\n\nexport const Opening: __chatops.Turn = { name: \"Opening\", thread: Billing, role: \"user\", text: \"My invoice shows the wrong month.\" }\n\n\n\n\n",
+  "declarations": [
+    {
+      "kind": "provider",
+      "form": "provider",
+      "type": "Provider",
+      "name": "Scripted",
+      "line": 3,
+      "exported": true,
+      "lowered": {
+        "start": 142,
+        "end": 232
+      }
+    },
+    {
+      "kind": "thread",
+      "form": "thread",
+      "type": "Thread",
+      "name": "Billing",
+      "line": 7,
+      "exported": true,
+      "lowered": {
+        "start": 234,
+        "end": 340
+      }
+    },
+    {
+      "kind": "turn",
+      "form": "turn",
+      "type": "Turn",
+      "name": "Opening",
+      "line": 12,
+      "exported": true,
+      "lowered": {
+        "start": 342,
+        "end": 478
+      }
+    }
+  ],
+  "diagnostics": []
+}
````

Last lines of the test script:

```
ok   examples/support.chat
test: 1 golden passed, 0 failed; 0 extension steps passed, 0 failed.
generated/skills/chatops/SKILL.md: 4 blocks ok, 0 failed, 0 not checked, 743 tokens
health chatops: passing; 8 claims checked; corpus 0 (0 ok, 0 gaps, 0 pending, 0 failing)
```

This flow commits to a bookmark and never pushes; the pull request is opened from that bookmark.
