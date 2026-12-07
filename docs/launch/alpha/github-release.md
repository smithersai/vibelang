# GitHub release body

## Vibe alpha: Vibe your own language on TypeScript

Vibe lets you vibe your own language on TypeScript, so domain code reads like a spec, runs on Effect, and keeps the TypeScript ecosystem. Its built-in `.vibe` language is the base Effect DSL (typed errors, services, `brand` types, structured concurrency, and experimental durable workflows), compiled to JavaScript with TypeScript declarations so your `.ts` files, npm packages, and editor keep working.

> [!WARNING]
> This is an alpha. The language will change in breaking ways, and it is not suitable for production use.

### Install

```sh
npm create vibelang@latest my-app
```

Read [Vibe a Lang](https://vibelang.sh/vibelang-features/vibe-a-lang) to build your own domain language on Vibe, or see [Installation](https://vibelang.sh/getting-started/004-installation) to add Vibe to an existing project. Update `vibelang`, `vibelang-runtime` and `vibelang-vite` together.

### What is in the alpha

**Supported: the base `.vibe` language and compiler.**

- `effect` functions, `try`, and typed errors with `error`, `throw` and `catch` (including tagged `catch`, VIP-75)
- `brand` declarations (VIP-83): nominal, refined (`where`), composed (`A & B`), and `global brand` types with `is` narrowing
- `service` and `provide` for dependencies
- `try.all`, `try.race`, `fork` and `for concurrent` for structured concurrency
- `schema`, `schema data` (VIP-74), `data`, and exhaustive `match`
- Typed JSX / TSRX (VIP-76), `schema` brands/refinements (VIP-77), `api` declarations (VIP-78), `defer` (VIP-79), typed `sql` (VIP-80), native FFI (VIP-81), and lossless human/machine syntax mode (`vibe convert`, VIP-82)
- `vibelang-runtime/total` total helpers and `check`
- One forked TypeScript 7 compiler for `.vibe` and `.ts` files, a language server, a formatter, and a Vite plugin

**Proposed for domain languages:**

- **Project file types (VIP-84, open proposal):** register custom domain extensions (such as `.onto` or `.tweet`) and a line-for-line lowering module directly in `tsconfig.json`.

**Experimental: needs `"vibe": { "experimental": ["builtins"] }` in `tsconfig.json`.** Any release may change or remove these.

- **Durable workflows.** `task` and `workflow` declarations, with durable timers, typed signals and human answers. Runs execute on Vibe's journaled engine, `Experimental.Durable` ([guide](https://vibelang.sh/vibelang-features/119-tasks-and-workflows))
- **Capabilities.** A task declares its `tier` and `capabilities`, and the runtime enforces them as a ceiling
- **Secrets.** `Experimental.Secrets` gives a step a placeholder and puts the value only in an HTTPS request to the secret's bound host
- **Evals.** `vibe eval` runs `*.eval.vibe` files against a committed baseline ([guide](https://vibelang.sh/vibelang-features/118-experimental-platform-apis#evals-and-scorers))
- **Agent standard library.** `Experimental.Model`, `Agent`, `Tools`, `McpClient`, `Memory` and `Sandbox`

[What is in the alpha](https://vibelang.sh/setup/alpha) lists the status of every proposal.

### A durable workflow in `.vibe`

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

### For coding agents

The package ships an agent skill of 5,148 tokens. Run `npx vibelang agents init` to install it with language-server hooks.

### Changes

The [release notes](https://vibelang.sh/setup/release-notes) list each version's breaking changes, additions and fixes.

### Requirements

- Node 22.22.3 (22.x), or Node 24.11.1 or later. Bun is optional, at 1.4 or later; running sources with Bun needs 1.4.2 or later.
- `effect@^4.1.0`, tested on `effect@4.1.6`.
- The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

### Evidence

[Why we trust Vibe works](https://vibelang.sh/trust) · [Vibe a Lang](https://vibelang.sh/vibelang-features/vibe-a-lang) · [Specification](https://vibelang.sh/spec) · [Release notes](https://vibelang.sh/setup/release-notes)
