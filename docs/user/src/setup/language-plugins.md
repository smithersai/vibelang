# Language plugins

VibeLang uses stock TypeScript when you omit `vibe.config.json`. Effect syntax and Smithers workflows are independent plugins. The default compiler and starter include neither plugin nor their runtimes.

Install the plugins you want as project dependencies. Put their package names in a `vibe.config.json` beside the project's `tsconfig.json`. An empty list uses standard TypeScript.

```json
{ "plugins": [] }
```

A plugin exports a name, the syntax forms it owns, and a transform. The transform receives a filename, the current source text, the TypeScript compiler API, and any configuration options. It returns a list of source edits and can report diagnostics against the source it received. Offsets use UTF-16 code units, the same convention as the TypeScript API.

For example, a configuration can name two independently installed packages:

```json
{
  "plugins": ["your-project-syntax", "your-validation-syntax"]
}
```

The compiler first runs syntax plugins, then plugins that declare `phase: "validation"`. The latter can check or erase verification annotations against the lowered TypeScript. Within each phase the compiler uses list order, respecting any `before` and `after` constraints the enabled plugins declare. A cycle produces a configuration error. A plugin sees the source produced by earlier plugins. If two plugins register the same form, compilation stops with a diagnostic naming both packages. Package installation alone does not enable syntax.

## Available development plugins

| Plugin | When to enable it | Project configuration entry |
| --- | --- | --- |
| [Effect syntax](https://github.com/smithersai/vibelang-effect) | Write typed Effect computations with `effect function` and `try`. | `vibelang-effect` |
| [Proofs](https://github.com/smithersai/vibelang-proofs) | Check theorem declarations and supported contracts during compilation. | `vibelang-proofs` |
| [Smithers](https://github.com/smithersai/vibelang-smithers) | Declare durable tasks and workflows, or add the optional Smithers build setup. | `vibelang-smithers` |

These repositories are private during development. If you have access, run `npm pack` in each plugin repository you need and install the resulting tarballs in your project. The public npm 0.0.x compiler uses the legacy design.

For example, this project enables two independent features:

```json
{
  "plugins": ["vibelang-effect", "vibelang-proofs"]
}
```

The same project can use TypeScript for the rest of its code. Removing a plugin from the list makes its syntax unavailable on the next build.

## Add Effect syntax

You can use the Effect library from ordinary TypeScript with standard imports. To write `effect function` and `try`, install the `vibelang-effect` tarball and `effect@4.1.1`. Set `vibe.config.json` to `{"plugins":["vibelang-effect"]}`.

Save this as `src/twice.ts` and run `npx --no-install vibe run src/twice.ts`. It prints `42`.

```ts
import { Effect } from "effect"

effect function twice(n: number) {
  const value = try Effect.succeed(n)
  return value * 2
}

console.log(Effect.runSync(twice(21)))
```

## Run a Smithers workflow

Smithers uses the Effect runtime. Its `task` and `workflow` declarations work with just the Smithers plugin enabled. Add `vibelang-effect` only if you also want standalone Effect syntax.

The [Smithers plugin](https://github.com/smithersai/vibelang-smithers) compiles a `task` to a Smithers action and a `workflow` to a Smithers flow. Install the packed development compiler and plugin in an ESM project. Use `effect@4.1.1` with `@smthrs/flow@1.0.0-rc.23` and `@smthrs/plan@1.0.0-rc.23`. The generated module imports both Smithers packages. Set `vibe.config.json` to `{"plugins":["vibelang-smithers"]}`.

Save this as `src/double.vibe` and run `vibe run src/double.vibe` with a NodeNext project.

```ts
import { Effect, Layer } from "effect"
import { Durable } from "vibelang-smithers/runtime"

task Double {
  effect call(n: number): number { return n * 2 }
}

export workflow Twice {
  effect call(n: number): number { return try Double(n) }
}

const layer = Layer.provideMerge(Twice.layer, Durable.memory)
const run = Twice.execute({ n: 4 }, { executionId: "example" })
console.log(await Effect.runPromise(Effect.all([run, run]).pipe(Effect.provide(layer))))
```

Both calls return `8`. Smithers executes the task once for this execution ID. Inspect the plan with `Twice.body({ n: 4 })`. The memory layer lasts for the lifetime of the provided scope. To resume across processes, register the flow with Smithers’ [Node runtime](https://github.com/smithersai/smithers/tree/main/packages/smithers/flows/platform-node) and retain the execution ID.

Inside a workflow, `try Double(n)` plans a step. To call a model, install `@smthrs/agent@1.0.0-rc.23` and give a bodyless task a Smithers seat.

```ts
task Engineer {
  static readonly seat = "anthropic:offline"
  effect call(prompt: string): string
}

workflow History {
  effect call() {
    try Engineer("Build the renderer.")
    return try Engineer("Test it.")
  }
}
```

The plugin emits `AgentAction.make` and two `Engineer.call` nodes. Provide the seat resolver and model in the host. For an existing TypeScript agent action, you can also write `try Engineer.call({ prompt })`. The [History example](https://github.com/smithersai/vibelang-smithers/blob/main/examples/history.vibe) sequences five such calls. Its [integration test](https://github.com/smithersai/vibelang-smithers/blob/main/test/integration.test.mjs) supplies an offline model and checks replay.

When migrating from 0.0.x, replace the experimental builtins setting with the plugin selection. Replace standalone workflow calls with `.execute(payload)` and use the Smithers host layers. Historical journals belong to the old engine. Finish those runs with the original release before switching hosts.

## Source files

A plugin can extend a normal `.ts` source file. You can also use `.vibe` for a module whose authored syntax you want to distinguish. With NodeNext module resolution, import an authored `totals.vibe` as `./totals.vibe.js`. TypeScript resolves it during compilation, and the emitted JavaScript uses that same path. The compiler can emit declarations and source maps for the original file.

## Existing 0.0.x projects

The [maintenance branch](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x) preserves the 0.0.x compiler, editor integrations, runtime and tests. Keep the original lockfile and run those tests before moving a module. The examples here use the modular compiler from the [development checkout](https://github.com/smithersai/vibelang#quick-start). Installing Effect alone leaves the parser in TypeScript mode. For example, a diagnostic such as TS1434 on `schema Item` can mean the parser has no plugin for `schema`.

If you have access to a development plugin, check its own compatibility list and enable it in one project at a time. The following path works without private packages.

### Migrate one module at a time

List the modules that use 0.0.x syntax. From the legacy project, run the script in your development checkout:

```sh
node /path/to/vibelang/scripts/legacy-forms.mjs .
```

It reads `.vibe` and `.vibex` files and changes nothing. Each module follows the legacy modules it imports, so start at the top of the list:

```text
2 of 3 .vibe modules use 0.0.x syntax. Port them in this order.

src/store.vibe
  error            line 3
  service          line 5

src/profile.vibe  imports src/store.vibe
  A!E!R            line 4
  effect           line 4
  try              line 5, 6
```

`other` marks the first line TypeScript cannot parse in a module where the script recognizes no form. A module that is missing from the list can still depend on the names 0.0.x imported implicitly, such as `Option`. The modular compiler reports those as TS2304.

Keep legacy sources in their original build. Put the first port in a separate TypeScript project and expose only its compiled JavaScript and declarations to the old project. Importing a legacy source file directly brings it into the new compiler's program even if you exclude it from the initial file list.

| Legacy form | Public TypeScript or Effect 4 replacement | What to check |
| --- | --- | --- |
| `effect` | Return an `Effect.gen` computation. | Compare failures, cancellation and repeated execution. |
| `try` | Use `yield*` inside the generator. | A `try` that ran in a nested callback needs its own `Effect.gen`. |
| `catch` | Use `Effect.catch`, or `Effect.catchTag` for one error. | A plain legacy handler returned a value. Wrap that value in `Effect.succeed`. |
| `A!E!R` | Write `Effect.Effect<A, E, R>`. | An omitted slot meant `never`. |
| `error` | Extend `Data.TaggedError("Name")`. | Keep the tag equal to the original name. |
| `schema` | Use `Schema.Struct` for a record that needs a runtime codec. | Decode both valid and invalid input. A type annotation alone cannot validate data. |
| `schema error` | Extend `Schema.TaggedError`. | Encode and decode one instance. |
| `schema data` | Use `Schema.TaggedUnion`. | Decode every variant. |
| `schema database` | Write the tables in SQL and decode rows with a `Schema`. | Compare the row types each query returned. |
| `data` | Use a discriminated union with the original tags and payloads. | Compare the serialized values and any constructor helpers used by callers. |
| `brand` | Use `Brand.nominal`, or `Brand.make` for a checked value. | Test a value that the check rejects. |
| `service` | Use `Context.Service` and provide its implementation with a `Layer`. | Preserve service identity and check that missing requirements fail type checking. |
| `layer` | Use `Layer.effect` or `Layer.succeed`. | Check the order in which layers acquire resources. |
| `provide` | Use `Effect.provide`. | A later entry overrode an earlier one for the same service. |
| `match` | Switch on the discriminant and check exhaustiveness with `never`. | Cover each variant and preserve guard order. |
| `do` | Move the block into a function that returns its value. | Watch for `return`, `break` and `continue` that left the enclosing function or loop. |
| `\|>` | Nest the calls or use `pipe`. | Keep the evaluation order of the arguments. |
| `fork` | Use `Effect.forkChild`, `Effect.forkIn`, `Effect.forkScoped` or `Effect.forkDetach`. | Match the fiber's original owner. |
| `join` | Use `Fiber.join`. | Compare how failures reach the caller. |
| `for concurrent` | Use `Effect.forEach` with `{ concurrency, discard: true }`. | Omitting the limit meant `"unbounded"`. |
| `for try` | Use `Stream.runForEach`. | Use `Stream.runForEachWhile` where the loop had a `break`. |
| `defer` | Use `Effect.addFinalizer` inside `Effect.scoped`. | Finalizers run in reverse order. |
| `uninterruptible` | Use `Effect.uninterruptibleMask`, and its `restore` argument for a `restore` block. Use `Effect.interruptible` for an `interruptible` block. | Interrupt the program inside each region. |
| `api` | Use `HttpApi`, `HttpApiGroup` and `HttpApiEndpoint`. | Compare status codes and error bodies. |
| `task` | Use `Action.make` from `@smthrs/flow`. | Give external writes an idempotency key. |
| `workflow` | Use `Flow.make` from `@smthrs/flow`. | Finish running workflows on the 0.0.x release. Smithers cannot read their journals. |
| `foreign` | Call the host's FFI, such as `bun:ffi`, from a TypeScript module. | Check pointer lifetimes and buffer sizes. |
| `module` | Use named exports and imports in ordinary TypeScript files. | Check the exported names and when initialization runs. |

Create a sibling directory named `port` beside the legacy project. Inside `port`, save `{"type":"module","private":true}` as `package.json` and run `npm install --save-exact typescript@6.0.3 effect@4.1.1`. Use this `tsconfig.json`.

```json
{
  "compilerOptions": { "module": "NodeNext", "strict": true, "target": "ES2022" },
  "include": ["item.ts"]
}
```

Save the following module as `item.ts`. Its public boundary uses plain data and a Promise so callers do not need the same copy of Effect. The caller supplies a typed status. Decode the status too if it comes from an untyped source. If your API passes services or Effect values between projects, use one shared Effect installation.

```ts
import { Effect, Schema } from "effect"

const Item = Schema.Struct({ name: Schema.String })
type Status = { _tag: "Draft" } | { _tag: "Published" }

export function label(input: unknown, status: Status): Promise<string> {
  return Effect.runPromise(Effect.gen(function* () {
    const item = yield* Schema.decodeUnknownEffect(Item)(input)
    switch (status._tag) {
      case "Draft": return item.name + " (draft)"
      case "Published": return item.name
      default: throw new Error("Unexpected status", { cause: status satisfies never })
    }
  }))
}
```

In `port`, run `npx --no-install tsc --declaration --outDir dist`. This creates `dist/item.js` and `dist/item.d.ts`. If you also installed the modular compiler from the checkout, run `npx --no-install vibe --noEmit` with no plugins selected.

Save this consumer as `check.mjs` at the root of the legacy project and run `node check.mjs`. Use the same import in an ESM TypeScript caller to pick up the declaration file.

```js
import assert from "node:assert/strict"
import { label } from "../port/dist/item.js"

const item = { name: "Guide" }
assert.equal(await label(item, { _tag: "Draft" }), "Guide (draft)")
assert.equal(await label(item, { _tag: "Published" }), "Guide")
await assert.rejects(label({ name: 42 }, { _tag: "Draft" }), /Expected string/)
```

A passing run exits silently. Compare the results and failure behavior with the original tests before switching imports.

## Write a plugin for your own declarations

Start with [Project Vocabulary](https://github.com/smithersai/vibelang/blob/main/site/src/components/play/dialect.mjs) if you only substitute keywords. A declaration with its own shape needs a `transform` that finds the declaration, checks it and lowers it to TypeScript.

The following plugin adds `event Name { fields }`. It replaces the keyword with `class`, which has the same length, and lets TypeScript parse the result. Strings, comments and nested braces need no special handling, and every offset still matches the source. Save it as `events.mjs` beside `tsconfig.json`.

```js
// A line that starts with `event Name {`, `event {` or an unfinished `event Name`.
const header = /^([ \t]*(?:export[ \t]+)?)event(?=(?:[ \t]+[\w$]+)?[ \t]*(?:\{|\r?$))/gm

export default {
  name: "domain-events",
  forms: ["event"],
  keywords: { event: "Declares a domain event, such as `event OrderPlaced { id: string }`." },
  transform({ source, fileName, typescript: ts }) {
    const lines = new Map() // The offset of each keyword, and of the line it is on.
    const column = (offset) => offset - source.lastIndexOf("\n", offset - 1) - 1
    let text = source.replace(header, (_, before, line) => {
      lines.set(line + before.length, line)
      return before + "class"
    })
    const keyword = (node) => node.getChildren().find((child) => child.kind === ts.SyntaxKind.ClassKeyword).getStart()
    const parse = () => ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true).statements
      .filter((node) => ts.isClassDeclaration(node) && lines.has(keyword(node)))

    const edits = [], diagnostics = []
    let events = parse()
    for (let i = 0; i < events.length; i++) {
      const { name, members, end } = events[i], start = keyword(events[i])
      // A line in the body that is not indented further belongs to the code after an unfinished event.
      const next = members.find((member) => column(member.getStart()) <= column(events[i].getStart()))
      if (name?.text && !next && text[members.pos - 1] === "{" && members.end < end) {
        edits.push(
          { start, end: start + "event".length, text: "class" },
          { start: name.end, end: name.end, text: ` { readonly type = "${name.text}"; constructor(readonly data:` },
          { start: end, end, text: ") {} }" }
        )
        continue
      }
      // Lower an unfinished event to an empty class so the rest of the file still checks.
      const stop = next ? next.getStart() : end
      edits.push({ start, end: stop, text: name?.text ? `class ${name.text} {}\n` : "{}\n" })
      diagnostics.push(name?.text
        ? { start: name.getStart(), length: name.text.length, code: "EVENT_BODY", message: `Give ${name.text} a body: event ${name.text} { id: string }` }
        : { start, length: "event".length, code: "EVENT_NAME", message: "Name this event: event OrderPlaced { id: string }" })
      // Blank it, because an open brace hides the events below it, and parse again.
      text = text.slice(0, lines.get(start)) + " ".repeat(stop - lines.get(start)) + text.slice(stop)
      events = parse()
      i--
    }
    return { edits, diagnostics }
  }
}
```

Set `vibe.config.json` to `{"plugins":["./events.mjs"]}`. Save this as `src/orders.vibe` and run `npx --no-install vibe run src/orders.vibe`. It prints `OrderPlaced 42`.

```vibe
export event OrderPlaced { id: string; total: number }

const placed = new OrderPlaced({ id: "A-1", total: 42 })
console.log(placed.type, placed.data.total)
```

This grammar covers top-level events without type parameters or `extends`. Indent fields that are on their own lines, because the plugin uses the indentation to find the end of an unfinished event. TypeScript reports other shapes as syntax errors.

The fields and the name stay in place, so completion, hover, go-to-definition and rename work on them. Write each of the author's names into the output once: rename is unavailable for a name that your inserted text also uses as an identifier. The tag above is a string, so it does not count.

Report an unfinished declaration on the narrowest useful range, such as its name, and lower it to something TypeScript can check. Offsets count UTF-16 code units, so put an emoji before an error when you test its range. A string `code` appears at the start of the message, after the plugin's name.

The [plugin interface](https://github.com/smithersai/vibelang/blob/main/packages/compiler/core/index.d.mts) accepts text edits, diagnostics and optional Markdown for each keyword. It does not provide a declarative grammar or callbacks for completions, hover, rename or quick fixes.

A new keyword has no TypeScript symbol of its own, so describe it in `keywords`. If the words come from `options`, make `keywords` a function that receives them. The editor then completes the keyword where a declaration or expression can start, and shows the text when you hover it, if one of your edits replaces the source from that keyword or from modifiers before it, such as `export`. Use the text the author types as the key. `forms` names the syntax a plugin owns, so that two plugins cannot claim the same one, and those names do not appear in the editor.

The language server offers TypeScript's own quick fixes, such as adding a missing import, when it can make the same change in your source. It leaves out a fix that would change text a plugin wrote. Diagnostics from `transform` and `checkProject` have no quick fixes.

## Sharing configurations

Each project with its own TypeScript configuration opts in independently. To inherit a parent directory’s configuration, extend it explicitly. A project can compose local JSON files or JSON presets exported by installed packages. Paths inside a preset resolve from the preset itself. Shared ancestors load once. The compiler reads the listed presets from left to right, then the project's own plugins.

```json
{
  "extends": ["./config/team-language.json", "./config/verification.json"],
  "plugins": []
}
```

Use `{"package": "your-project-syntax", "options": {}}` in the plugin list to pass package-specific options. A duplicate plugin declaration or a configuration cycle produces an error.

## Project-wide checks

A plugin can export `checkProject` to check relationships between files before the host emits output. During compilation its `transform` receives `projectCheck: true`. The project hook receives the TypeScript program, the original source files and `stageInput(fileName)`. The latter returns exactly the text this plugin saw in its transform, together with `originalPosition` for mapping diagnostic offsets back to the authored file. This matters when an earlier plugin generated or rewrote part of the declaration.

Each project checks its own files. In the language server, the program also holds the source of referenced TypeScript projects, transformed by their own plugins. `sources` leaves those files out, and `sourcePath(fileName)` and `stageInput(fileName)` return `undefined` for them.

If a referenced project’s plugin throws while transforming a file, the editor uses the original text for that file. Once you repair the plugin’s input, editing the importer makes the editor retry the transform without a restart.

Set `disableSourceOfProjectReferenceRedirect` in the importing project to use built declarations and skip loading plugins from referenced projects.

## When a plugin fails

A project keeps its previous output when a plugin reports an error, throws or returns an invalid result, or when `page.vibe` and `page.vibe.ts` both exist. Watch mode rebuilds once you fix the source or the plugin. Set `VIBELANG_WATCH_TRACE=1` to print the stack trace of a plugin that throws in `vibe -b` or watch mode.
