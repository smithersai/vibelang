# Hacker News

> Draft. Title and first comment. Rewrite before posting.

## Title

Show HN: Vibe, TypeScript for agents (durable workflows, typed errors)

## URL

https://github.com/smithersai/vibelang

## First comment

Hi HN. Vibe is a language that compiles to JavaScript with TypeScript declarations. It is TypeScript syntax plus a few declarations for the things an agent's program does all day: fail, run in parallel, wait for hours, and take steps that can't be undone.

The part I'd look at first is durable workflows. A `task` is one journaled step and a `workflow` is a plan over tasks:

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

On a database-backed engine, a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. Steps are at-least-once: one that stopped before its result was recorded runs again, so a real deploy sends an idempotency key. Because the workflow is a declaration and not a library call, the compiler can hold it to the replay rules: reading the clock in a workflow is `EK5505`, a loop is `EK5506`. That work goes in a task.

How it works: the compiler is a fork of the TypeScript 7 compiler, and it checks `.vibe` and `.ts` files in one program. The runtime is Effect. Every Vibe form is exact sugar for the Effect TypeScript it replaces, and the docs show the two side by side. You don't need to know Effect to use Vibe, and if you'd rather write Effect directly, that is a fine choice: Effect's own docs argue against a language, and we quote that argument at https://vibelang.sh/getting-started/002-why-effect.

Why a language anyway: typed errors and durable steps are facts a compiler can check only if it can see them, and a coding agent can read a compile error but not a convention nobody wrote down. The package ships a skill for coding agents that fits every form and rule in 4,713 tokens.

What it is not: production-ready. This is an alpha and the language will change in breaking ways. Durable workflows, capabilities, secrets and evals are experimental and behind an opt-in. The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

What's in the repository: 4,220 acceptance cases (1,716 of them check that the compiler rejects a program), 921 fuzz targets, and a specification. https://vibelang.sh/trust lists what is checked and where the evidence is.

Try it: `npm create vibelang@latest my-app`, or the playground at https://vibelang.sh/play.

I'd like to hear where the workflow rules are too strict, and what you'd need before trusting a durable run with a real deploy.
