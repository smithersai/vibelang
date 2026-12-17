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

The development compiler uses upstream TypeScript 6.0.3. An application migrating from the older native compiler should first check its ordinary TypeScript files, then enable each plugin it needs and run its tests. The plugin repositories document which 0.0.x forms they support. The [maintenance branch](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x) preserves the previous compiler, editor integrations, runtime and test corpus.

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
