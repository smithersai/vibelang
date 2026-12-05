# Hacker News

## Title

Show HN: Vibe — Vibe your own language on TypeScript

## URL

https://github.com/smithersai/vibelang

## First comment

Hi HN. Vibe is a compiler and language stack for building domain-specific languages on TypeScript without giving up TypeScript's editors, linters, formatters, bundlers, or npm packages.

When we released our first alpha, our docs framed Vibe mainly as an Effect syntax. That's really just the first built-in DSL. The goal of Vibe is to let you vibe your own language so domain code reads like a concise spec, compiles down to Effect JavaScript, and interoperates cleanly with `.ts`.

Every team invents shared domain vocabulary, and coding agents flip the economics of custom languages in both directions: maintaining a small domain language is now cheap, and a fresh agent gets immediate compile-time feedback at the point of use instead of hunting rules buried in prose docs.

The stack is four layers: TypeScript (host ecosystem) -> Effect (reliability runtime) -> Vibe (`.vibe`, the base language solving typed errors, services, `brand` types, structured concurrency, and experimental durable workflows once) -> Your Lang (a line-for-line front end lowering to `.vibe`, or a thin fork of the Apache-2.0 TypeScript 7 Go compiler).

Real dialects already built this way include `onto` (`.onto` domain ontologies in `smithersai/t3code`) and `fucorytweetlang` (`.tweet` editorial specs in `roninjin10/fucorytweetlang`), plus composable Ethereum language layers built on VIP-83 `brand` declarations. VIP-84 proposes registering project file types (`"vibe": { "fileTypes": { ".onto": { "lower": ... } } }`) directly in `tsconfig.json` so custom extensions get native diagnostics and editor support with zero checked-in generated files.

Inside the built-in `.vibe` base language, durable workflows look like this:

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

On the SQLite-backed engine (`Experimental.Durable.layerSql` over a SQLite file), a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. Steps are at-least-once: one that stopped before its result was recorded runs again, so a real deploy sends an idempotency key. Because the workflow is a declaration and not a library call, the compiler holds it to replay rules (`EK5505` for reading the clock, `EK5506` for loops).

How it works: the compiler forks the TypeScript 7 Go compiler, checks `.vibe` and `.ts` files in one program, and emits ordinary Effect JavaScript plus `.d.vibe.ts` declarations. You don't need to know Effect to start, and if you prefer writing Effect TypeScript directly, we quote Effect's own argument against a language at https://vibelang.sh/getting-started/002-why-effect. The `vibelang` package ships a coding-agent skill covering every form and rule in 5,187 tokens.

What it is not: production-ready. This is an alpha and the language will change in breaking ways. Durable workflows, capabilities, secrets and evals are experimental and behind an opt-in. The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

What's in the repository: 4,253 acceptance cases (1,768 of them negative), 954 fuzz targets, and a specification. https://vibelang.sh/trust lists what is checked and where the evidence is.

Try it: `npm create vibelang@latest my-app`, read the domain-language guide at https://vibelang.sh/vibelang-features/vibe-a-lang, or open the playground at https://vibelang.sh/play.

I'd love feedback on the `TypeScript -> Effect -> Vibe -> Your Lang` layering, on VIP-84's project file type hook contract, and on what invariants you'd want checked in a domain language of your own.
