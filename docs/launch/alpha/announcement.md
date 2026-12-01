# Vibe alpha: TypeScript for agents

Today we're releasing the alpha of Vibe, a language for TypeScript developers who build agents, and for the coding agents that write the code.

Vibe is TypeScript with a few more declarations. It compiles to JavaScript with TypeScript declarations, so your `.ts` files, npm packages, types and editor keep working. You can add one `.vibe` file to an existing project and import it from TypeScript.

## Why a language

An agent's program is not a request handler. It calls a model, waits for a tool, waits for a person, and does things that can't be undone. The calls fail. The process restarts while a run is six hours into a wait.

TypeScript's compiler checks few of those facts. It doesn't infer the exceptions a function throws into the function's type. A `Promise` has no owner to cancel it. A crash loses everything in memory. Each team rebuilds the missing parts from libraries and conventions, and a coding agent can't see a convention.

Vibe puts the facts in the language, where the compiler checks them.

## Durable workflows

A `task` is one journaled step. A `workflow` is a deterministic plan over tasks. This workflow asks a person, waits up to six hours for approval and deploys only if approved:

```vibe
// experimental: builtins
task Deploy {
  static readonly tier = "irreversible"
  effect call(build: string): string!never {
    return `${build}: deployed`
  }
}

export workflow Release {
  effect call(build: string) {
    const approved = try Experimental.Human.confirm("ship", `Ship ${build}?`, { timeout: "6 hours" })
    if (!approved) return `${build}: held`
    return try Deploy(build)
  }
}
```

On the SQLite-backed engine (`Experimental.Durable.layerSql` over a SQLite file), a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. A step that stopped before its result was recorded runs again, so a real deploy sends an idempotency key. A run parks on a timer, a typed signal or a person's answer, and wakes when it arrives.

The compiler holds a workflow to its rules. A workflow that reads the clock, loops, or runs anything but a step or a durable wait does not compile, because none of those replay the same way twice. That work belongs in a task.

## What else the compiler and runtime check

- **Typed errors.** `error` declares a failure and `throw` raises it. The compiler infers the expected failures a function can raise and puts them in the function's type. An exception thrown inside imported TypeScript is not one until you wrap the call.
- **Structured concurrency.** `try.all`, `try.race`, `fork` and `for concurrent` run work in parallel. A forked child is interrupted when its parent ends.
- **Capabilities.** A task declares its `tier` and `capabilities`, and the runtime enforces them as a ceiling.
- **Secrets.** A step holds a placeholder. The value enters only an HTTPS request to the host the secret is bound to.
- **Evals.** `vibe eval` finds `*.eval.vibe` files, scores them against a committed baseline and exits with status 1 when a gate fails.

## Written for coding agents too

The `vibelang` package ships an agent skill: every form, rule and idiom in 4,713 tokens. `npx vibelang agents init` installs it. Every Vibe diagnostic has a code, so an agent that reads `EK5505` knows the workflow read a clock.

## What runs underneath

Vibe runs on [Effect](https://effect.website). Every Vibe form is exact sugar for the Effect TypeScript it replaces, and the compiler is a fork of the TypeScript 7 compiler. You don't need to know Effect to start. If you already write Effect, the [cheat sheet](https://vibelang.sh/vibelang-features/115-cheat-sheet) puts each form beside the code it replaces.

## What the alpha is

The alpha is not ready for production. The language will change in breaking ways. The core language is supported. Durable workflows, capabilities, secrets and evals are experimental and need an opt-in in `tsconfig.json`: `"vibe": { "experimental": ["builtins"] }`.

The repository holds 4,033 acceptance cases, 1,631 of which check that the compiler rejects a program, and 905 fuzz targets. [Why we trust VibeLang works](https://vibelang.sh/trust) lists what each one proves.

## Try it

```sh
npm create vibelang@latest my-app
cd my-app
npm run start
```

- [Get started](https://vibelang.sh/013-getting-started)
- [Durable tasks and workflows](https://vibelang.sh/vibelang-features/119-tasks-and-workflows)
- [Playground](https://vibelang.sh/play)
- [GitHub](https://github.com/smithersai/vibelang)
