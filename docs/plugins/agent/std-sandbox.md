# `Experimental.Sandbox`

- **Plugin:** `agent`
- **Feature:** `Experimental.Sandbox`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-67

## Summary

**One sentence.** A sandbox is an Effect layer: `provide Experimental.Sandbox.container({ image }) { … }` binds `ChildProcessSpawner`, `FileSystem`, and `Path` inside the block to an isolated machine while leaving the body code unchanged.

**One paragraph.** `Experimental.Sandbox` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. Modeled on `@smthrs/sandbox`, it adapts execution providers (from a local scratch directory to containers, Kubernetes Pods, or an in-process shell interpreter) to one contract and derives Effect's standard platform service tags from it. Because VibeLang code reaches the host through injected services ([platform standard library](../effect/platform-stdlib.md)), callers need no sandbox-specific API: `ChildProcessSpawner`, `Experimental.Tools.bash`, and `Experimental.Agent.cli` run inside the sandbox automatically. The module implements no OS isolation of its own; actual confinement guarantees come from the chosen provider.

```text
 provide Experimental.Sandbox.container({ image: "node:22" }) {     this machine          the container
   const spawner = try ChildProcessSpawner.ChildProcessSpawner       ───────────         ─────────────
   try spawner.string(ChildProcess.make("node", ["--version"]))       docker exec  ──►   node --version
   try Experimental.Tools.read({ path: "/workspace/package.json" })   file transfer ──►  /workspace/package.json
 }                                                                  scope closes ──►     container removed
```

## Specification

```ts
export effect function nodeVersion() {
  provide Experimental.Sandbox.container({ image: "node:22" }) {
    const spawner = try ChildProcessSpawner.ChildProcessSpawner
    return try spawner.string(ChildProcess.make("node", ["--version"]))
  }
}
```

### Module

`Experimental.Sandbox` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Sandbox`).

Each provider returns a layer supplying `ChildProcessSpawner`, `FileSystem`, and `Path` backed by that machine:

| Layer | Target machine | Isolation guarantee | Underlying model |
| --- | --- | --- | --- |
| `Sandbox.directory(root)` | Scratch directory on the current machine | None — workspace separation within the host's security domain | `DirectorySandbox` |
| `Sandbox.command(prefix)` | Whatever the prefix reaches (`ssh host`, `docker exec id`, etc.) | Determined by the target | `CommandSandbox` |
| `Sandbox.container({ image, network? })` | Container created and destroyed for the scope | Container engine isolation as configured; network disabled unless `network` is set | `ContainerSandbox` |
| `Sandbox.kubernetes({ image, namespace? })` | Dedicated Pod per session | Cluster isolation | `KubernetesSandbox` |
| `Sandbox.interpreter()` | In-process shell interpreter for hosts that cannot spawn OS processes | No real OS processes exist | `JustBashSandbox` |

Helper functions:

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Sandbox.run(provider, effect)` | Hold one machine for a unit of work; returns the Effect result plus workspace changes as a git diff | `Sandbox.run` |
| `Sandbox.supervised(provider, { interval, tolerance })` | Periodically probe the session and retire dead machines so hung commands fail and retries land on fresh machines | `SandboxSupervision.layer` |
| `Sandbox.job(command, { key })` | Run a command as durable work: start once by key, probe, collect, or cancel | `SandboxCommand` |
| `Sandbox.check(provider)` | Execute the provider conformance test suite | `SandboxConformance.check`, `ProviderConformance.check` |

### Rules

1. **Scoped lifecycle.** The sandbox lives for the duration of the `provide` scope. Interruption closes the scope and invokes provider cleanup. Cleanup failures are reported rather than silently treated as complete.
2. **Closed network by default.** `Sandbox.container` passes `--network none` unless `network` explicitly selects a mode.
3. **Minimal environment replacement.** Child processes do not inherit the host environment; they receive only `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `SHELL`, plus variables declared by the caller.
4. **Unsupported process features fail loudly.** Extra file descriptors, `stdin: "inherit"`, detached processes, and custom shells fail with a `BadArgument` `PlatformError`. Standard input is delivered whole or rejected before spawning — never silently dropped.
5. **Explicit isolation claims.** "Sandbox" covers three distinct concepts: workspace separation (`directory`), OS process/container/VM confinement (`container`, `kubernetes`), and JavaScript-only confinement (QuickJS in [`Experimental.Agent`](std-agent.md)). Each provider documents which guarantee it provides.
6. **Orthogonal stacking with capabilities.** `provide Experimental.Sandbox.container(…) { provide Experimental.Capability.guard(policy) { … } }` checks every operation against the capability policy while confining spawned processes in a container; neither replaces the other.
7. **Process handles are not durable.** Commands that must outlive the launching host use `Sandbox.job`. If a provider cannot determine whether a command ran after a crash, it reports the job as lost rather than rerunning under a new key.
8. **Conformance-verified custom providers.** Third-party providers adapt their SDK to either the command-runner seam or the full machine-lifecycle seam and validate against `Sandbox.check`.
9. **Structured failures.** Command/file operations fail with `PlatformError`; machine/session failures use `Sandbox.SandboxError`.
10. **No `jj` dependency.** Provisioning sandboxes and collecting git diffs via `Sandbox.run` require no `jj` installation (only durable fork and compensable task snapshots require `jj`).

### Host requirements

| Provider | Host requirements |
| --- | --- |
| `directory`, `command`, `container`, `kubernetes` | `ChildProcessSpawner`, plus `sh`, `docker`, or `kubectl` on `PATH` |
| `interpreter` | None — runs in browsers and Cloudflare Workers |

The core module is browser-bundleable: it adapts caller-supplied providers and performs no direct host I/O on its own.

## Comparison

Equivalent `nodeVersion` function in hand-written `@smthrs/sandbox` TypeScript:

```ts
import { ContainerSandbox, Sandbox } from "@smthrs/sandbox"
import { Effect } from "effect"
import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"

export const nodeVersion = Effect.gen(function*() {
  const spawner = yield* ChildProcessSpawner
  const provider = ContainerSandbox.make({ spawner, image: "node:22" })
  const inside = Effect.gen(function*() {
    const sandboxed = yield* ChildProcessSpawner
    return yield* sandboxed.string(ChildProcess.make("node", ["--version"]))
  })
  return yield* inside.pipe(Effect.provide(Sandbox.layerHost(provider, { session: "run:demo" })))
})
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Sandbox.container` | 56 | 6 |
| Hand-written `@smthrs/sandbox` | 160 | 14 |

`Sandbox.container` reads the outer `ChildProcessSpawner` from context and names the session automatically instead of threading both manually.

## Design principles

- **Zero compiler changes.** Uses standard Effect layers and `provide` blocks.
- **No sandbox-specific call-site API.** Provides Effect's standard `ChildProcessSpawner`, `FileSystem`, and `Path` service tags directly.
- **Extensible via conformance suite.** Two clean provider seams plus `Sandbox.check` allow cloud and microVM providers to ship as external packages without modifying callers.

## Alternatives considered

- **A `sandbox { … }` block keyword.** Duplicates `provide Experimental.Sandbox.container(…) { … }` and cannot parameterize the provider cleanly.
- **Bundling all cloud vendor providers in the stdlib.** Microsandbox, Vercel, Daytona, AWS, and Cloudflare providers ship better as separate packages validated by `Sandbox.check` rather than coupling the core runtime to vendor SDKs.
- **Bundling `Sandbox.apply` (`SandboxMerge.Apply`).** `Sandbox.run` already returns the diff; applying it to a host repository is a repository workflow and would introduce an unnecessary `jj` dependency.
- **Compiler-enforced isolation.** Static analysis cannot confine an arbitrary spawned child process such as `npm install`.
- **A `static readonly sandbox` member on `task`.** Execution placement belongs on `static readonly placement` ([`task` and `workflow` declarations](../durable/tasks-and-workflows.md)), keeping concrete machine provisioning in host layers.

## Open questions

1. **Warning on unsandboxed `Agent.cli`.** Whether to emit an advisory lint warning when [`Experimental.Agent.cli`](std-agent.md) is called without an enclosing `Sandbox` layer in a `provide` block (without hard-refusing execution).
2. **Built-in microVM provider.** Whether to include a microVM provider in the default bundle beyond `--network none` containers for untrusted model-written shell commands.
3. **Egress routing conformance.** Recording whether a sandbox provider supports routing guest HTTP traffic exclusively through [`Experimental.Secrets.forward`](std-secrets.md) in the `Sandbox.check` conformance report.

## Related specifications

- [Platform standard library](../effect/platform-stdlib.md): injected `ChildProcessSpawner`, `FileSystem`, and `Path` services.
- [Capabilities](../durable/capabilities.md): permission guard stacking orthogonally with sandboxes.
- [`Experimental.Agent`](std-agent.md): confining `Agent.cli` sessions inside containers.
- [`Experimental.Tools`](std-tools.md): running filesystem and shell toolkits transparently inside sandboxes.
- [`Experimental.Secrets`](std-secrets.md): routing sandboxed guest egress through `Secrets.forward`.


## Carried over from VIP-67 (main, through 2026-12-08)

Status in VIP-67 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Sandbox` (2026-11-30): the five providers, `run`, `supervised`, `job` and `check`, each with behavior tests. `container` and `kubernetes` are tested against scripted `docker` and `kubectl`, not a live engine or cluster. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
