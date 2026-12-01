# GitHub release body

> Draft. Replace `VERSION` with the tagged release, and fill the "Changed since" section from the [release notes](../../user/src/setup/release-notes.md) for that version. Rewrite before publishing.

## Vibe VERSION: TypeScript for agents

Vibe is TypeScript for agents, with durable workflows, typed errors the compiler checks and structured concurrency. It compiles to JavaScript with TypeScript declarations, so your `.ts` files, npm packages and editor keep working.

> [!WARNING]
> This is an alpha. The language will change in breaking ways, and it is not suitable for production use.

### Install

```sh
npm create vibelang@latest my-app
```

To add Vibe to an existing project, see [Installation](https://vibelang.sh/getting-started/004-installation). Update `vibelang`, `vibelang-runtime` and `vibelang-vite` together.

### What is in the alpha

**Supported: the core language.**

- `effect` functions, `try`, and typed errors with `error`, `throw` and `catch`
- `service` and `provide` for dependencies
- `try.all`, `try.race`, `fork` and `for concurrent` for structured concurrency
- `schema`, `data` and exhaustive `match`
- One compiler for `.vibe` and `.ts` files, a language server, a formatter and a Vite plugin

**Experimental: needs `"vibe": { "experimental": ["builtins"] }` in `tsconfig.json`.** Any release may change or remove these.

- **Durable workflows.** `task` and `workflow` declarations, with durable timers, typed signals and human answers ([guide](https://vibelang.sh/vibelang-features/119-tasks-and-workflows))
- **Capabilities.** A task declares its `tier` and `capabilities`, and the runtime enforces them as a ceiling
- **Secrets.** `Experimental.Secrets` gives a step a placeholder and puts the value only in an HTTPS request to the secret's bound host
- **Evals.** `vibe eval` runs `*.eval.vibe` files against a committed baseline ([guide](https://vibelang.sh/vibelang-features/118-experimental-platform-apis#evals-and-scorers))
- **Agent standard library.** `Experimental.Model`, `Agent`, `Tools`, `McpClient`, `Memory` and `Sandbox`

[What is in the alpha](https://vibelang.sh/setup/alpha) lists the status of every proposal.

### A durable workflow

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

The package ships an agent skill of 4,722 tokens. Run `npx vibelang agents init` to install it with language-server hooks.

### Changed since PREVIOUS_VERSION

Replace this section with the breaking changes first, then the additions and fixes, from the release notes.

### Requirements

- Node 22.22.3 (22.x), or Node 24.11.1 or later. Bun is optional, at 1.4.2 or later.
- `effect@^4.1.0`, tested on `effect@4.1.6`.
- The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

### Evidence

[Why we trust Vibe works](https://vibelang.sh/trust) · [Specification](https://vibelang.sh/spec) · [Release notes](https://vibelang.sh/setup/release-notes)
