# Vibe alpha: Vibe your own language on TypeScript

Today we're re-releasing the Vibe alpha with the message it was built for: **Vibe lets you vibe your own language on TypeScript, so domain code reads like a spec, runs on Effect, and keeps the TypeScript ecosystem.**

When we cut the first alpha, our docs framed Vibe as a single Effect syntax. That's only the base layer. People who work together invent shared vocabulary, and every serious codebase already has a domain language hiding inside markdown guidelines and review conventions. Coding agents flip the economics in both directions: maintaining a language tailored to your domain is now cheap, and every fresh agent session gets immediate compile-time feedback instead of hunting prose rules.

## The stack: TypeScript -> Effect -> Vibe -> Your Lang

Vibe (published on npm as `vibelang`) is a fork of the TypeScript 7 compiler that checks `.vibe` and `.ts` files in one program and emits JavaScript with TypeScript declarations. Your `.ts` files, npm packages, editor, formatter, and bundler keep working.

- **TypeScript** supplies the host ecosystem.
- **[Effect](https://effect.website)** supplies the reliability runtime underneath.
- **Vibe (`.vibe`)** is the built-in base DSL, solving universal invariants once: typed errors, services, `brand` types, structured concurrency, schemas, exhaustive `match`, and experimental durable workflows.
- **Your Lang** sits on top — as a line-for-line front end lowering to `.vibe` (like `onto` for `.onto` domain ontologies and `fucorytweetlang` for `.tweet` workflows, with native registration proposed in VIP-84) or by extending the Apache-2.0 compiler — so your dialect spends its syntax purely on your domain.

## Why a base language on TypeScript

TypeScript doesn't infer the exceptions a function throws into its type, a `Promise` has no owner to cancel it, and a crash loses everything in memory. Teams fill those gaps with conventions, and a coding agent can't check a convention. Vibe puts those invariants in the base language, where the compiler checks them for `.vibe` and every domain language lowered to it.

Here is one piece of `.vibe`: a durable `workflow` over a journaled `task` that waits up to six hours for approval and deploys only if approved:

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

On the SQLite-backed engine (`Experimental.Durable.layerSql` over a SQLite file), a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. A step that stopped before its result was recorded runs again, so a real deploy sends an idempotency key.

## Built into the base layer

- **Domain types and errors.** `brand` declares nominal, refined, and global types (`brand Positive = number where (n) => n > 0`) with `is` narrowing. `error` declares a failure and `throw` raises it; the compiler infers the expected failures a function can raise and puts them in its type. An exception thrown inside imported TypeScript is not one until you wrap the call.
- **Structured concurrency.** `try.all`, `try.race`, `fork` and `for concurrent` run work in parallel, and a forked child is interrupted when its parent ends.
- **Capabilities, secrets, and evals.** Tasks declare `tier` and `capabilities`, `Experimental.Secrets` keeps values out of step code, and `vibe eval` gates `*.eval.vibe` suites against a baseline.
- **Agent skill.** The `vibelang` package ships every form, rule, and idiom in 5,187 tokens (`npx vibelang agents init`).

## Alpha status and evidence

Vibe is v0, early alpha, and not ready for production. The core language is supported; durable workflows, capabilities, secrets, and evals are experimental behind `"vibe": { "experimental": ["builtins"] }`.

The repository holds 4,253 acceptance cases, 1,768 of them negative, and 954 fuzz targets. [Why we trust Vibe works](https://vibelang.sh/trust) lists what each one proves.

```sh
npm create vibelang@latest my-app
cd my-app
npm run start
```

- [Vibe a Lang](https://vibelang.sh/vibelang-features/vibe-a-lang) · [Get started](https://vibelang.sh/013-getting-started) · [Playground](https://vibelang.sh/play) · [GitHub](https://github.com/smithersai/vibelang)
