# Language plugins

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

Each repository documents its supported syntax, runtime or tool requirements, and migration limits. During development, install the packages from local tarballs built with `npm pack` in those repositories.

For example, this project enables two independent features:

```json
{
  "plugins": ["vibelang-effect", "vibelang-proofs"]
}
```

The same project can use TypeScript for the rest of its code. Removing a plugin from the list makes its syntax unavailable on the next build.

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
