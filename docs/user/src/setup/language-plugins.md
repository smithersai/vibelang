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

The compiler applies them in list order, respecting any `before` and `after` constraints the enabled plugins declare. A cycle produces a configuration error. A plugin sees the source produced by earlier plugins. If two plugins register the same form, compilation stops with a diagnostic naming both packages. Package installation alone does not enable syntax.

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
