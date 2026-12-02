# tweet-fixture: a language for https://github.com/roninjin10/fucorytweetlang

Compose, judge and schedule posts on X from shower thoughts.

A durable conversion flow read the repository, drafted its ontology, gated the draft, scaffolded the language, ported the slice "schedule" and verified it. This is the pull request body; the explainer page the language's build generated is `explainer.html` beside it.

## Before

- 67 files; 14 types, 35 schemas, 5 services, 12 errors, 70 functions, 56 values exported (.vibe read with vibelang --estree; .ts with an export-line pass).
- Entry points: `bin/fucorytweetlang.mjs` (bin), `dist/index.d.ts` (exports), `dist/index.js` (exports), `dist/flows/Flows.d.ts` (exports), `dist/flows/Flows.js` (exports), `package.json` (exports).
- `npm test` exited 0 before any change, over 12 test files.

The slice "schedule" in the code:

| Kind | Name | Where |
| --- | --- | --- |
| value | `ScheduleAction` | src/flows/Flows.ts:51 |
| value | `ScheduleFlow` | src/flows/Flows.ts:77 |
| value | `scheduleRuntime` | src/flows/Flows.ts:152 |
| schema | `ScheduledPost` | src/runtime/Model.vibe:138 |
| schema | `Scheduled` | src/runtime/Model.vibe:149 |
| function | `scheduledOf` | src/runtime/Program.vibe:33 |
| error | `BadInstant` | src/runtime/Schedule.vibe:9 |
| function | `parseInstant` | src/runtime/Schedule.vibe:22 |
| function | `toIso` | src/runtime/Schedule.vibe:46 |
| function | `due` | src/runtime/Schedule.vibe:52 |
| function | `upcoming` | src/runtime/Schedule.vibe:58 |
| function | `describe` | src/runtime/Schedule.vibe:64 |
| service | `ScheduleStore` | src/runtime/Store.vibe:15 |

The slice's source before the port:

`src/flows/Flows.ts` (first 80 of 153 lines):

```ts
/**
 * Smithers flows over the fucorytweetlang runtime.
 *
 * Each `Action` is one journaled step with a schema for its payload, success
 * and error; each `Flow` is a pure plan over actions. The implementations
 * delegate to the VibeLang runtime services (`Grok`, `ScheduleStore`,
 * `Poster`), so a flow run is resumable, every step is cached by payload, and
 * the same plan drives the CLI, a cron job or a Smithers worker.
 */
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter } from "@smthrs/flows"
import { Node } from "@smthrs/plan"
import { NodeHost } from "@smthrs/platform-node"
import { Effect, Layer, Schema } from "effect"
import { compose } from "../runtime/Compose.vibe"
import { ComposeResult, Posted, ScheduledPost, TweetSpec } from "../runtime/Model.vibe"
import { parseInstant, toIso } from "../runtime/Schedule.vibe"
import { enqueue, nextId, update } from "../runtime/Store.vibe"
import { Poster } from "../runtime/X.vibe"

/** Bumped whenever an implementation changes behaviour, so cached steps are not reused across versions. */
export const IMPLEMENTATION_VERSION = "1"

export class FlowError extends Schema.TaggedError<FlowError>()("FlowError", {
  stage: Schema.String,
  reason: Schema.String
}) {}

const describe = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>
    const parts = [record["_tag"], record["reason"], record["message"]].filter((part): part is string => typeof part === "string")
    if (parts.length > 0) return parts.join(": ")
  }
  return String(error)
}

const toFlowError = (stage: string) => (error: unknown) => new FlowError({ stage, reason: describe(error) })

const options = { implementationVersion: IMPLEMENTATION_VERSION, nondeterministic: true } as const

/** Runs the compose pipeline for one spec. */
export const ComposeAction = Action.make("fucorytweetlang/Compose", {
  ...options,
  payload: { spec: TweetSpec },
  success: ComposeResult,
  error: FlowError
})

/** Stores a passed result in the schedule at an instant. Fails if the result did not pass the gate. */
export const ScheduleAction = Action.make("fucorytweetlang/Schedule", {
  ...options,
  payload: { result: ComposeResult, at: Schema.String },
  success: ScheduledPost,
  error: FlowError
})

/** Posts one scheduled post and records the outcome in the store. */
export const PublishAction = Action.make("fucorytweetlang/Publish", {
  ...options,
  payload: { post: ScheduledPost },
  success: ScheduledPost,
  error: FlowError
})

const capture = Node.capture

/** Shower thought in, scored candidate out. */
export const ComposeFlow = Flow.make("fucorytweetlang/ComposeFlow", {
  payload: Schema.Struct({ spec: TweetSpec }),
  success: ComposeResult,
  error: FlowError,
  body: capture({ version: IMPLEMENTATION_VERSION }, (payload) => ComposeAction.call({ spec: payload.spec }))
})

/** Compose, then put the winner in the schedule. */
export const ScheduleFlow = Flow.make("fucorytweetlang/ScheduleFlow", {
  payload: Schema.Struct({ spec: TweetSpec, at: Schema.String }),
  success: ScheduledPost,
  error: FlowError,
```

`src/runtime/Model.vibe` (first 80 of 214 lines):

```vibe
// The data every fucorytweetlang program is made of. A `.tweet` file's
// `voice`, `thought`, `rubric`, `tweet`, `thread` and `schedule` declarations
// lower to plain values of these schemas, so the runtime, the Smithers flows
// and the CLI all speak the same types.

// Who is talking. A voice is the single biggest lever against slop: the
// model drafts as this person, with their examples as the target register.
export schema Voice {
  name: string
  handle?: string
  about: string
  soundsLike?: string
  never: ReadonlyArray<string>
  examples: ReadonlyArray<string>
}

// The raw input: a shower thought. Deliberately unpolished.
export schema Thought {
  name: string
  text: string
  context?: string
}

// How the judge scores a draft. Every dimension is 1 (bad) to 5 (great),
// except `slop`, where 1 means none and 5 means unmistakably machine-written.
export schema Dimension = "specificity" | "hook" | "insight" | "voice" | "clarity" | "slop" | "overall"

export const DIMENSIONS: ReadonlyArray<Dimension> = [
  "specificity",
  "hook",
  "insight",
  "voice",
  "clarity",
  "slop",
  "overall",
]

export schema Gate {
  dimension: Dimension
  op: ">=" | "<="
  value: Schema.Finite
}

export schema Rubric {
  name: string
  gates: ReadonlyArray<Gate>
}

// `single` is one post. `thread` is a chain of self-replies. `long` is a
// Premium long post (up to 25,000 weighted characters).
export schema Format = "single" | "thread" | "long"

// Live context the model may read before drafting: "x" lets Grok search X,
// "web" lets it search the web. Empty means draft from the thought alone.
export schema SearchSource = "x" | "web"

// The default pipeline a `tweet` runs. `draft` asks the model for
// `variants` candidates, `lint` drops the ones that trip the slop linter,
// `judge` scores the rest, `humanize` rewrites the best one in the voice,
// `gate` applies the rubric before anything may publish.
export schema Stage = "draft" | "lint" | "judge" | "humanize" | "gate"

export const DEFAULT_STAGES: ReadonlyArray<Stage> = ["draft", "lint", "judge", "humanize", "gate"]

export schema TweetSpec {
  name: string
  thought: Thought
  voice: Voice
  format: Format
  max: Schema.Int
  variants: Schema.Int
  rubric: Rubric
  model: string
  search: ReadonlyArray<SearchSource>
  posts?: Schema.Int
  stages?: ReadonlyArray<Stage>
}

// One candidate from the model. `posts` has one entry for a single post and
// one per post for a thread. `angle` is the model's one-line statement of the
```

`src/runtime/Program.vibe` (first 80 of 90 lines):

```vibe
// Runs a lowered `.tweet` program. The compiler turns every declaration into
// an exported constant; this walks a module's exports, composes every
// `TweetSpec`, and, when asked, puts every `Scheduled` into the store. It is
// what `fucorytweetlang run` drives, and what a program's own `main` can call.

import { compose, formatResult } from "./Compose.vibe"
import type { ComposeResult, Scheduled, TweetSpec } from "./Model.vibe"
import { Scheduled as ScheduledSchema, TweetSpec as TweetSpecSchema } from "./Model.vibe"
import { parseInstant, toIso } from "./Schedule.vibe"
import { enqueue, nextId } from "./Store.vibe"

export interface ProgramOptions {
  // Only compose the spec with this name.
  readonly only?: string
  // Print JSON instead of prose.
  readonly json?: boolean
  // Put passed `schedule` declarations into the schedule store.
  readonly schedule?: boolean
}

export interface ProgramReport {
  readonly results: ReadonlyArray<ComposeResult>
  readonly scheduled: ReadonlyArray<string>
}

const isSpec = Schema.is(TweetSpecSchema)
const isScheduled = Schema.is(ScheduledSchema)

export function specsOf(exports: Record<string, unknown>): ReadonlyArray<TweetSpec> {
  return Object.values(exports).filter((value): value is TweetSpec => isSpec(value))
}

export function scheduledOf(exports: Record<string, unknown>): ReadonlyArray<Scheduled> {
  return Object.values(exports).filter((value): value is Scheduled => isScheduled(value))
}

export effect function runProgram(exports: Record<string, unknown>, options: ProgramOptions = {}) {
  const specs = specsOf(exports).filter((spec) => options.only === undefined || spec.name === options.only)
  const schedules = scheduledOf(exports).filter((entry) =>
    options.only === undefined || entry.spec.name === options.only
  )
  const results: Array<ComposeResult> = []
  const byName = new Map<string, ComposeResult>()

  for (const spec of specs) {
    const result = try compose(spec)
    results.push(result)
    byName.set(spec.name, result)
    if (options.json === true) {
      try Console.log(try Effect.try(() => JSON.stringify(result, null, 2)))
    } else {
      try Console.log(formatResult(result))
      try Console.log("")
    }
  }

  const scheduled: Array<string> = []
  if (options.schedule === true) {
    for (const entry of schedules) {
      const result = byName.get(entry.spec.name) ?? (try compose(entry.spec))
      const best = result.best
      if (!result.passed || best === undefined) {
        try Console.log(`${entry.name}: not scheduled, ${entry.spec.name} did not pass the gate`)
        continue
      }
      const instant = try parseInstant(entry.at)
      const id = try nextId(entry.spec.name)
      const now = try Clock.currentTimeMillis
      try enqueue({
        id,
        spec: entry.spec.name,
        posts: best.draft.posts,
        at: toIso(instant),
        status: "pending",
        createdAt: toIso(now),
        postedIds: [],
      })
      scheduled.push(id)
      try Console.log(`${entry.name}: scheduled ${id} for ${toIso(instant)}`)
    }
```

## After

- Language `tweet-fixture`, files `*.tweet`, rule codes `TW`: 5 forms (voice, thought, rubric, tweet, schedule), 5 object types, 4 links, 1 action, 4 rules.
- Ontology accepted on draft 1 of at most 3.
- Slice ported on attempt 1: `npm test` still exits 0, 12 of 12 test files are byte for byte unchanged, and `language.ts` keeps every object type, field, link, enum value, action and rule code of the accepted ontology.
- The port changed no source file of the repository, so the test command's second run shows only that the copy is intact. Nothing compares the language's programs with the behavior of the original code.
- Verified with the language's own scripts: `build` exit 0, `test` exit 0.
- Recorded: skipped: jj is not installed on this host; Record commits to a bookmark with jj.

`examples/launch-thread.tweet`:

```tweet-fixture
// A thread with a strict rubric, scheduled for Tuesday 9am Pacific (the
// highest-engagement hour in Buffer's 8.7M-post study), with Grok reading X
// for live context before drafting.
//
//   vibe-lang run examples/launch-thread.tweet --schedule
//   tweet-fixture publish-due

voice Will {
  handle "@fucory"
  about "Builds compilers and developer tools: Tevm, VibeLang, Smithers."
  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
  never "hashtags", "emoji", "engagement bait", "announcement voice"
  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
  example "every DSL is a confession about what the team couldn't agree on in plain code."
}

thought Origin {
  "a friend joked on twitter that a DSL composed my tweet. so we made the joke real: fucorytweetlang, a vibelang superset with voice, thought, rubric, tweet, thread and schedule forms. the compiler lowers it to vibelang, grok drafts and judges, smithers runs the workflow."
  context "launch of github.com/roninjin10/fucorytweetlang. the audience is engineers who already distrust AI-written posts."
}

rubric Launch {
  specificity >= 4
  hook >= 4
  voice >= 4
  slop <= 1
  overall >= 4
}

thread LaunchThread from Origin {
  voice Will
  posts 4
  variants 4
  rubric Launch
  search x
}

schedule LaunchTuesday {
  post LaunchThread
  at "2026-12-02 09:00 America/Los_Angeles"
}
```

`examples/shower-thought.tweet`:

```tweet-fixture
// The smallest useful program: one voice, one thought, one tweet.
//
//   vibe-lang run examples/shower-thought.tweet
//
// tweet-fixture is VibeLang plus six forms. Everything below `tweet` is
// ordinary VibeLang and could be left out; `run` composes every exported
// tweet on its own.

voice Will {
  handle "@fucory"
  about "Builds compilers and developer tools: Tevm, VibeLang, Smithers. Posts about what he shipped, measured or broke this week."
  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
  never "hashtags", "emoji", "engagement bait", "announcement voice", "we're excited"
  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
  example "every DSL is a confession about what the team couldn't agree on in plain code."
  example "the best code review comment i got this year was 'why does this exist'. it didn't, after."
}

thought Parking {
  "parking lots are the only place where everyone agrees that the lines are the law"
  context "noticed while walking to the office. probably about how conventions beat enforcement."
}

tweet ParkingLines from Parking {
  voice Will
  max 240
  variants 6
}
```

`examples/with-main.tweet`:

```tweet-fixture
// A `.tweet` file is a VibeLang module. Declarations lower to typed constants,
// so plain VibeLang below can use them: here `main` composes the tweet and
// prints the draft.
//
//   vibe-lang run examples/with-main.tweet

import { compose, live } from "../src/index.vibe"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"

voice Terse {
  about "An infrastructure engineer who measures everything and writes like a changelog."
  never "hashtags", "emoji"
  example "p99 went from 840ms to 61ms. the fix was a missing index on org_id. the other 3 weeks were me not believing it."
}

tweet CacheDelete "we made the build 40% faster by deleting the build cache" {
  voice Terse
  max 200
  variants 5
  model "grok-4.3"
}

export effect function main() {
  provide live({ dryRun: true }) {
    const draft = try compose(CacheDelete)
    try Console.log(`main: ${draft}`)
  }
}

NodeRuntime.runMain(main())
```

### The port as a diff

The language repository against the scaffold create-vibelang wrote (first 400 of 815 lines; all of it is `port.diff` beside this file):

````diff
diff --git a/scaffold/README.md b/language/README.md
index 2550b72..c5026c0 100644
--- a/scaffold/README.md
+++ b/language/README.md
@@ -1,65 +1,8 @@
-# tweet-fixture
+# tweet
 
-> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.
-
-`tweet-fixture` is VibeLang plus one declaration form, `greet`, built with the VibeLang language kit. A `.tweet` file is a VibeLang module whose `greet` declarations the kit lowers, line for line, to typed constants, so compiler errors and stack traces point at the `.tweet` lines.
-
-```tweet-fixture
-greet Ada {
-  who "Ada Lovelace"
-}
-
-greet Grace {
-  who "Grace Hopper"
-  tone formal
-  times 2
-}
-```
-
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
-vibe-lang check            # every .tweet file lowers and type-checks, and the rules hold
-vibe-lang test             # goldens in test/cases, then the recorded examples in test/replay
-vibe-lang skill --check    # every block in the generated SKILL checks
-vibe-lang health --write   # docs, corpus and registry field; writes generated/health.json
-```
-
-## Run and replay
+The language for tweet, ported from the kit fixture of the same name.
 
 ```sh
-vibe-lang run examples/hello.tweet                    # says each greeting through the Greeter service
-vibe-lang replay examples/hello.tweet                 # the same, answered from test/replay/hello.replay.json
-vibe-lang replay examples/hello.tweet --record --live # records the Greeter calls again
+vibe-lang check
+vibe-lang test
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
-| `bin/tweet-fixture.mjs` | The language's own bin: the kit's commands under the name `tweet-fixture` |
-| `generated/` | Written by `vibe-lang build`; never edit it by hand |
-
-## Requirements
-
-Node 22.22.3 (22.x) or Node 24.11.1 or later. The kit packages (`vibelang-lang-*`) are not on npm yet, so `npm install` works only against a linked VibeLang checkout, and replay needs a `vibelang-runtime` with `Test.recordService`.
diff --git a/language/examples/launch-thread.tweet b/language/examples/launch-thread.tweet
new file mode 100644
index 0000000..74452bf
--- /dev/null
+++ b/language/examples/launch-thread.tweet
@@ -0,0 +1,41 @@
+// A thread with a strict rubric, scheduled for Tuesday 9am Pacific (the
+// highest-engagement hour in Buffer's 8.7M-post study), with Grok reading X
+// for live context before drafting.
+//
+//   vibe-lang run examples/launch-thread.tweet --schedule
+//   tweet-fixture publish-due
+
+voice Will {
+  handle "@fucory"
+  about "Builds compilers and developer tools: Tevm, VibeLang, Smithers."
+  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
+  never "hashtags", "emoji", "engagement bait", "announcement voice"
+  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
+  example "every DSL is a confession about what the team couldn't agree on in plain code."
+}
+
+thought Origin {
+  "a friend joked on twitter that a DSL composed my tweet. so we made the joke real: fucorytweetlang, a vibelang superset with voice, thought, rubric, tweet, thread and schedule forms. the compiler lowers it to vibelang, grok drafts and judges, smithers runs the workflow."
+  context "launch of github.com/roninjin10/fucorytweetlang. the audience is engineers who already distrust AI-written posts."
+}
+
+rubric Launch {
+  specificity >= 4
+  hook >= 4
+  voice >= 4
+  slop <= 1
+  overall >= 4
+}
+
+thread LaunchThread from Origin {
+  voice Will
+  posts 4
+  variants 4
+  rubric Launch
+  search x
+}
+
+schedule LaunchTuesday {
+  post LaunchThread
+  at "2026-12-02 09:00 America/Los_Angeles"
+}
diff --git a/language/examples/shower-thought.tweet b/language/examples/shower-thought.tweet
new file mode 100644
index 0000000..33b72c8
--- /dev/null
+++ b/language/examples/shower-thought.tweet
@@ -0,0 +1,28 @@
+// The smallest useful program: one voice, one thought, one tweet.
+//
+//   vibe-lang run examples/shower-thought.tweet
+//
+// tweet-fixture is VibeLang plus six forms. Everything below `tweet` is
+// ordinary VibeLang and could be left out; `run` composes every exported
+// tweet on its own.
+
+voice Will {
+  handle "@fucory"
+  about "Builds compilers and developer tools: Tevm, VibeLang, Smithers. Posts about what he shipped, measured or broke this week."
+  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
+  never "hashtags", "emoji", "engagement bait", "announcement voice", "we're excited"
+  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
+  example "every DSL is a confession about what the team couldn't agree on in plain code."
+  example "the best code review comment i got this year was 'why does this exist'. it didn't, after."
+}
+
+thought Parking {
+  "parking lots are the only place where everyone agrees that the lines are the law"
+  context "noticed while walking to the office. probably about how conventions beat enforcement."
+}
+
+tweet ParkingLines from Parking {
+  voice Will
+  max 240
+  variants 6
+}
diff --git a/language/examples/with-main.tweet b/language/examples/with-main.tweet
new file mode 100644
index 0000000..1e0ba95
--- /dev/null
+++ b/language/examples/with-main.tweet
@@ -0,0 +1,30 @@
+// A `.tweet` file is a VibeLang module. Declarations lower to typed constants,
+// so plain VibeLang below can use them: here `main` composes the tweet and
+// prints the draft.
+//
+//   vibe-lang run examples/with-main.tweet
+
+import { compose, live } from "../src/index.vibe"
+import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
+
+voice Terse {
+  about "An infrastructure engineer who measures everything and writes like a changelog."
+  never "hashtags", "emoji"
+  example "p99 went from 840ms to 61ms. the fix was a missing index on org_id. the other 3 weeks were me not believing it."
+}
+
+tweet CacheDelete "we made the build 40% faster by deleting the build cache" {
+  voice Terse
+  max 200
+  variants 5
+  model "grok-4.3"
+}
+
+export effect function main() {
+  provide live({ dryRun: true }) {
+    const draft = try compose(CacheDelete)
+    try Console.log(`main: ${draft}`)
+  }
+}
+
+NodeRuntime.runMain(main())
diff --git a/scaffold/language.ts b/language/language.ts
index d50b71e..01311f1 100644
--- a/scaffold/language.ts
+++ b/language/language.ts
@@ -1,31 +1,146 @@
-// The ontology-only draft for fucorytweetlang (the real repository): thoughts, voices, tweet specs and scheduled
-// posts, the 280-character rule and the publish action. The port is the kit's tweet fixture, which keeps all of it.
+// The shared tweet fixture language (design 5.3): fucorytweetlang's six keywords, renamed tweet-fixture.
 import { defineLanguage } from "vibelang-lang"
 
 export default defineLanguage({
-  kit: 1, name: "tweet-fixture", extension: ".tweet", codes: "TW", runtime: { module: "tweet-fixture" },
+  kit: 1,
+  name: "tweet-fixture",
+  extension: ".tweet",
   doc: "Compose, judge and schedule posts on X from shower thoughts.",
-  enums: { Format: ["single", "thread", "long"] },
-  forms: {},
-  ontology: {
-    objects: {
-      Thought: { key: "name", fields: { name: { type: "string", required: true }, text: { type: "string", required: true }, context: { type: "string" } } },
-      Voice: { key: "name", fields: { name: { type: "string", required: true }, handle: { type: "string" }, about: { type: "string", required: true } } },
-      TweetSpec: { key: "name", fields: { name: { type: "string", required: true }, thought: { type: "Thought", required: true }, voice: { type: "Voice" }, format: { type: "Format" }, max: { type: "int" } } },
-      Scheduled: { key: "name", fields: { name: { type: "string", required: true }, spec: { type: "TweetSpec", required: true }, at: { type: "string", required: true } } },
+  codes: "TW",
+  runtime: { module: "tweet-fixture", dev: "./src/index.vibe" },
+  exportAll: true,
+  enums: {
+    Dimension: ["specificity", "hook", "insight", "voice", "clarity", "slop", "overall"],
+    Format: ["single", "thread", "long"],
+    SearchSource: ["x", "web"],
+    Stage: ["draft", "lint", "judge", "humanize", "gate"],
+  },
+  forms: {
+    voice: {
+      type: "Voice",
+      doc: "Who is talking. The model drafts as this person.",
+      fields: {
+        handle: { type: "string" },
+        about: { type: "string", required: true },
+        soundsLike: { key: "sounds like", type: "string" },
+        never: { type: "string", list: true, repeat: true, default: [] },
+        examples: { key: ["example", "examples"], type: "string", list: true, repeat: true, default: [] },
+      },
+    },
+    thought: {
+      type: "Thought",
+      doc: "The raw input: a shower thought.",
+      header: { inline: "text" },
+      positional: "text",
+      body: "optional",
+      fields: {
+        text: { type: "string", required: true },
+        context: { type: "string" },
+      },
+    },
+    rubric: {
+      type: "Rubric",
+      doc: "Score gates a draft must meet.",
+      fields: {
+        gates: {
+          key: false, repeat: true, default: [],
+          pattern: [
+            { name: "dimension", type: "Dimension" },
+            { name: "op", type: [">=", "<="] },
+            { name: "value", type: "number" },
+          ],
+          error: "A gate is `<dimension> >= n` or `<dimension> <= n`.",
+        },
+      },
+    },
+    tweet: {
+      keywords: ["tweet", "thread"],
+      type: "TweetSpec",
+      doc: "One post (tweet) or a chain of self-replies (thread) composed from a thought.",
+      header: { from: "thought", inline: "thought" },
+      fields: {
+        thought: { key: false, type: "Thought", required: true },
+        voice: { type: "Voice", default: { const: "DEFAULT_VOICE" } },
+        format: { type: "Format", default: { keyword: { tweet: "single", thread: "thread" } } },
+        max: { type: "int", default: { when: { format: "long" }, then: 25000, else: 280 } },
+        variants: { type: "int", default: 6 },
+        rubric: { type: "Rubric", default: { const: "DEFAULT_RUBRIC" } },
+        model: { type: "string", default: { const: "DEFAULT_MODEL" } },
+        search: { type: "SearchSource", list: true, default: [] },
+        posts: { type: "int" },
+        stages: { type: "Stage", list: true },
+      },
     },
+    schedule: {
+      type: "Scheduled",
+      doc: "Post a spec at an instant.",
+      fields: {
+        spec: { key: ["post", "tweet", "thread"], type: "TweetSpec", required: true },
+        at: { type: "string", required: true },
+      },
+    },
+  },
+  ontology: {
     rules: {
       FitsFormat: {
         on: "TweetSpec", code: "TW2101", at: "max",
         require: { any: [{ path: "format", equals: "long" }, { path: "max", lte: 280 }] },
         message: "A single post or thread post holds at most 280 characters; only `format long` goes to 25000.",
+        because: "X rejects longer posts unless the post is long-form.",
       },
     },
     actions: {
       publish: {
-        on: "Scheduled", tier: "irreversible", capabilities: ["net:post:https://api.x.com/**"],
-        allowedWhen: [{ code: "TW2202", at: "at", require: { path: "at", matches: "^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} \\S+$" }, message: "`at` is a date and time such as \"2026-12-02 09:00 America/Los_Angeles\"." }],
+        on: "Scheduled",
+        doc: "Put the post on X at its instant.",
+        tier: "irreversible",
+        capabilities: ["net:post:https://api.x.com/**"],
+        allowedWhen: [
+          {
+            code: "TW2201", at: "spec",
+            require: { path: "spec.rubric.gates", some: { all: [{ path: "dimension", equals: "slop" }, { path: "op", equals: "<=" }] } },
+            message: "Publish is allowed only when the rubric caps `slop`.",
+            because: "A scheduled post publishes unattended, so the slop gate is the last check.",
+          },
+          {
+            code: "TW2202", at: "at",
+            require: { path: "at", matches: "^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} \\S+$" },
+            message: "`at` is a date and time such as \"2026-12-02 09:00 America/Los_Angeles\".",
+          },
+          {
+            code: "TW2203", at: "spec",
+            require: { any: [{ path: "spec.stages", exists: false }, { path: "spec.stages", includes: "gate" }] },
+            message: "A scheduled post must run the gate stage.",
+          },
+        ],
       },
     },
   },
+  run: {
+    call: "runProgram",
+    provide: "live",
+    options: { only: "string", schedule: "boolean", json: "boolean" },
+    provideOptions: { dryRun: { flag: "live", type: "boolean", negate: true }, storePath: { flag: "store", type: "string" } },
+    effects: ["Grok", "Poster"],
+  },
+  skill: {
+    budget: 1800,
+    donts: ["Do not write `never hashtags`; list items are quoted strings."],
+    examples: { voice: "examples/shower-thought.tweet#Will", schedule: "examples/launch-thread.tweet#LaunchTuesday" },
+  },
+  cli: {
+    bin: "tweet-fixture",
+    commands: {
+      draft: { summary: "Draft posts from a thought given on the command line.", flags: ["voice", "variants", "max", "thread", "long", "model", "search", "context", "name", "json"] },
+      lint: { summary: "Lint one post.", flags: ["max", "allow-links"] },
+      schedule: { summary: "Manage the local schedule queue.", subcommands: ["add", "list", "cancel"], flags: ["at", "name", "force"] },
+      "publish-due": { summary: "Publish every scheduled post that is due.", flags: ["live"] },
+      daemon: { summary: "Run publish-due on an interval.", flags: ["every", "live"] },
+      post: { summary: "Post now.", flags: ["force", "live"] },
+      tweets: { summary: "Import, pull or summarise past posts.", subcommands: ["import", "pull", "stats"], flags: ["handle", "limit"] },
+      voice: { summary: "Derive or show a voice.", subcommands: ["derive", "show"], flags: ["name", "examples", "out"] },
+      deck: { summary: "Serve the review deck.", flags: ["host", "port", "live"] },
+      prompt: { summary: "Print the skill." },
+    },
+  },
 })
diff --git a/scaffold/package.json b/language/package.json
index bca6161..9bff0fe 100644
--- a/scaffold/package.json
+++ b/language/package.json
@@ -39,8 +39,19 @@
     "extension": ".tweet",
     "definition": "language.ts",
     "language": "generated/language.json",
-    "hash": "",
+    "hash": "cb9ddb240fee3bef312db25be3a95288b4e2134cc90f4a4c06cef18fcc15b88f",
     "compiler": "0.0.15",
+    "skill": "generated/skills/tweet-fixture/SKILL.md",
+    "grammar": {
+      "lark": "generated/tweet-fixture.lark",
+      "treeSitter": "generated/tree-sitter",
+      "textmate": "generated/syntaxes/tweet-fixture.tmLanguage.json"
+    },
+    "explainer": "generated/explainer.html",
+    "playground": "generated/playground.html",
+    "mcp": {
+      "command": "tweet-fixture mcp --stdio"
+    },
     "health": "generated/health.json"
   }
 }
diff --git a/language/src/Model.vibe b/language/src/Model.vibe
new file mode 100644
index 0000000..49dac78
--- /dev/null
+++ b/language/src/Model.vibe
@@ -0,0 +1,69 @@
+// The data a tweet-fixture program is made of: every form lowers to a plain value of one of these schemas.
+
+export schema Voice {
+  name: string
+  handle?: string
+  about: string
+  soundsLike?: string
+  never: ReadonlyArray<string>
+  examples: ReadonlyArray<string>
+}
+
+export schema Thought {
+  name: string
+  text: string
````

Last lines of the test script:

```
ok   examples/launch-thread.tweet
ok   examples/shower-thought.tweet
ok   examples/with-main.tweet
replay: 3 examples have no recording
test: 3 goldens passed, 0 failed; 0 extension steps passed, 0 failed.
generated/skills/tweet-fixture/SKILL.md: 6 blocks ok, 0 failed, 0 not checked, 1775 tokens
health tweet-fixture: passing; 11 claims checked; corpus 0 (0 ok, 0 gaps, 0 pending, 0 failing)
```

This flow commits to a bookmark and never pushes; the pull request is opened from that bookmark.
