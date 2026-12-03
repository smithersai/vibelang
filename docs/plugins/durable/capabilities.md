# Capabilities permission kernel and task plan metadata

- **Plugin:** `durable`
- **Feature:** Capabilities permission kernel and task plan metadata
- **Lowered via:** standard library + plan metadata
- **Status:** Active
- **Origin:** migrated from VIP-58

## Summary

**One sentence.** Permissions are enforced by a standard-library module, `Experimental.Capability`, that places a policy check in front of every platform service a program can reach, paired with task and workflow plan metadata and zero new grammar.

**One paragraph.** `Experimental.Capability` is a pure TypeScript / Effect library pack implementing the capability vocabulary, policy evaluator, grant stores, and platform service guards (modeled on `@smthrs/capability` and `@smthrs/kernel`). A capability names one operation, such as `fs:write` on `/workspace/out.txt`. A policy is an ordered list of patterns that allow or deny. `Experimental.Capability.guard(policy)` returns a layer that decorates `FileSystem`, `HttpClient`, and `ChildProcessSpawner` in place so even code that never mentions permissions is checked. A grant decides whether an operation may proceed. A ceiling, set with `attenuate` or a task/workflow `capabilities` member, bounds what any grant can reach and only narrows monotonically across layers.

```text
 your code            Experimental.Capability.guard(policy)     the host
 ─────────            ─────────────────────────────────────     ────────
 fs.readFileString ─► fs:read  /workspace/README.md  allow ─►  NodeServices.layer
 fs.writeFileString ► fs:write /workspace/out.txt    ask   ─✕   fails: PermissionRequired
 http.post         ─► net:post https://api.x.dev/…   deny  ─✕   fails: PermissionDenied
```

## Specification

```ts
export effect function copyReadme() {
  provide Experimental.Capability.guard({ allow: ["fs:read:/workspace/**"] }) {
    const fs = try FileSystem.FileSystem
    const readme = try fs.readFileString("/workspace/README.md")
    try fs.writeFileString("/workspace/out.txt", readme)
  }
}
```

The read succeeds. The write fails because no rule allows `fs:write`.

### Why a library plus plan metadata

1. **Injected services are the door.** Vibe code reaches the platform through `FileSystem`, `HttpClient`, and `ChildProcessSpawner` ([platform standard library](../effect/platform-stdlib.md)). A layer decorating those service tags in place guards every caller, including libraries unaware of the kernel. Separate protected tags would guard only callers that opted in.
2. **Decisions require runtime facts.** The kernel authorizes a path after resolving symlinks, executes operations through a pinned directory descriptor, and rechecks every HTTP redirect hop (`flows/kernel/README.md`). Static types cannot observe symlinks or runtime redirects.
3. **Static declarations belong on durable steps.** What a durable step may touch is declared via `static readonly tier`, `capabilities`, and `effects` on `task` and `workflow` ([`task` and `workflow` declarations](tasks-and-workflows.md)). Those are ordinary static members, not new grammar.

Without adding syntax, the `durable` plugin surfaces each reached task's declared `tier` and `capabilities` in `W.plan` / `Experimental.Durable.plan`, enforces task and workflow `capabilities` ceilings monotonically across layers, and emits `EK5801` when a task omits `tier` despite requiring network or process services. Reviewers can inspect what a workflow may touch before running it. The plan does not infer authority from requirement types: `FileSystem` in `R` indicates that a step can ask, not that it is permitted.

### Module

`Experimental.Capability` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Capability`).

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Capability.guard({ allow, deny?, workspace?, attended? })` | Layer decorating platform services in place | `HostServices.layer` over `GrantStore.layer({ attended, rules })` and `Workspace.layer(root)` |
| `Capability.attenuate(patterns)(effect)` | Narrow what an Effect may ask for; never widens | `CapabilitySet.attenuate` |
| `Capability.evaluate(policy, capability)` | Pure evaluation returning `"allow"`, `"deny"`, or `"ask"` | `Permission.evaluate` |
| `Capability.tierOf(capability, { workspace })` | Classify as `"sealed"`, `"compensable"`, or `"irreversible"` | `Capability.tierOf` |
| `Capability.required(error)` | Extract a `PermissionRequired` from a `PlatformError` | `Permission.fromPlatformError` |
| `Capability.journaled` | Grant store that persists remembered answers to the run's journal before taking effect | `JournalGrantStore.layer` |

### Rules

1. **Text form.** A capability is `action:resource`, such as `net:get:https://api.github.com/repos/**`.
2. **Globs.** `*` matches any sequence of characters, `/` included; `?` matches any single character. There is no escape syntax, so resources containing `*` or `?` cannot be granted verbatim. Never construct patterns from untrusted or model-generated text.
3. **Closed action list.** From `flows/capability/src/Action.ts`: `fs:read`, `fs:write`, `net:get`, `net:post`, `net:private`, `model:call`, `memory:read`, `memory:write`, `proc:spawn`, and nine `jj:*` actions.
4. **Evaluation order.** The last matching rule wins, except that a configured `deny` acts as a veto. A request matching no rule evaluates to `"ask"`, never `"allow"`.
5. **`ask` handling.** With `attended: false`, `"ask"` fails with `PermissionRequired`. With `attended: true`, the operation parks on a request for a person to answer. `Capability.guard` defaults to `attended: false` so unattended programs fail loudly instead of hanging (whereas the reference engine's `GrantStore` defaults to `true`).
6. **Monotonic ceilings.** `attenuate` intersects the active ceiling with one more pattern group. A fiber that has never passed through `attenuate` has no ceiling. A grant cannot exceed a ceiling, and a ceiling grants nothing by itself. A task's or workflow's `capabilities` member acts as a monotonic ceiling across layers: omitted, it inherits the caller's ceiling; `[]` denies every guarded operation.
7. **Failure representation.** Because Effect fixes the error channel of platform operations (such as `fs.writeFileString`) to `PlatformError`, the kernel fails with a `PlatformError` whose cause wraps the structured `PermissionRequired` or `PermissionDenied` error.
8. **Tiers (`Capability.tierOf`).** Tiers govern retry safety, caching, and rollback; they do not grant or deny access:

| Tier | Operations |
| --- | --- |
| `sealed` | `fs:read`, `net:get`, `model:call`, `memory:read` |
| `compensable` | `fs:write` inside the workspace |
| `irreversible` | `net:post`, `proc:spawn`, `memory:write`, `fs:write` outside the workspace |

Only an `irreversible` step requires an `idempotencyKey` to retry safely. Because containment checks are lexical, the kernel resolves the real filesystem path before classifying a write.

9. **Decorated services.** `FileSystem`, `ChildProcessSpawner`, and `HttpClient` are guarded. `Path` passes through unchanged. The reference engine additionally guards its `Jj` service.

### Diagnostics

Checked by the `durable` plugin during `checkFile`:

| Code | Severity | When |
| --- | --- | --- |
| `EK5801` | Warning | A `task` whose body requires `HttpClient` or `ChildProcessSpawner` omits `static readonly tier` (defaulting to `"sealed"`, which claims reproducibility) |

### What it does not guard

- **Raw `.ts` files or [`module` declarations](../syntax/module-declarations.md).** Direct platform access bypasses Effect's injected services and is invisible to the kernel. Prohibiting ambient platform globals in `.vibe` code ([platform standard library](../effect/platform-stdlib.md); see also [consistent platform code](../tooling/consistent-platform-code.md)) enforces discipline rather than cryptographic isolation. Untrusted code requires a separate process or isolated realm with a fixed service table.
- **Spawned child processes.** Once launched, a process can do whatever the OS permits. Granting `proc:spawn` for `npm *` allows arbitrary npm subcommands and flags. Process confinement is the responsibility of [`Experimental.Sandbox`](../agent/std-sandbox.md).
- **Secret values.** Capabilities govern where requests may go, not secret custody; [`Experimental.Secrets`](../agent/std-secrets.md) keeps secret values out of steps.
- **Workflow human approvals.** Answering a `Human.*` prompt approves only the workflow question, never a kernel permission grant ([durable waits](durable-waits.md)).

### Host requirements

Pure policy evaluation runs in every environment. Runtime enforcement requires the platform services it decorates (`FileSystem`, `HttpClient`, `ChildProcessSpawner`). The guard checks resolved file paths and HTTP redirect targets through those services:

- Confinement against concurrent filesystem races (TOCTOU) requires host-pinned directory descriptors (supported on Node and Bun). A host that cannot confine a path refuses the operation rather than falling back to a lexical check.
- Private-network (`net:private`) enforcement requires host-side IP/address verification because the guard inspects request URLs prior to DNS resolution.

## Comparison

Equivalent policy setup in hand-written `@smthrs/kernel` TypeScript:

```ts
import { Capability, GrantStore, HostServices, Permission, Workspace } from "@smthrs/kernel"
import { Effect, FileSystem, Layer } from "effect"

const allow = (action: Capability.PatternAction, resource: string) =>
  new Permission.Rule({ effect: "allow", pattern: new Capability.CapabilityPattern({ action, resource }) })

export const guarded = HostServices.layer.pipe(
  Layer.provide(Layer.orDie(GrantStore.layer({ attended: false, rules: [allow("fs:read", "/workspace/**")] }))),
  Layer.provide(Workspace.layer("/workspace"))
)

export const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const readme = yield* fs.readFileString("/workspace/README.md")
  yield* fs.writeFileString("/workspace/out.txt", readme)
})
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Capability.guard` | 70 | 7 |
| Hand-written `@smthrs/kernel` | 178 | 16 |

## Design principles

- **Library-first, zero syntax.** Policies are plain arrays of strings; enforcement uses standard `provide` blocks.
- **In-place Effect service decoration.** Decorating Effect's built-in service tags guarantees coverage without requiring custom APIs in downstream code.
- **Built for agentic workloads.** Agents invoke tools authored dynamically; policies constrain tool authority and `attenuate` narrows sub-agents further.
- **Pluggable.** Custom action lists or grant stores can be substituted in library code with zero compiler changes.

## Alternatives considered

- **Effect tiers in the type system (`string!E!R!Tier`).** Adds a fourth channel to every Effect signature even though tiers depend on runtime paths and resources.
- **A `grant` block keyword (`grant "fs:read:/workspace/**" { … }`).** Equivalent to `provide Experimental.Capability.guard(…) { … }` at the cost of new syntax.
- **Pure object-capability arguments.** VibeLang already passes coarse service authority via Effect's `R` channel; the kernel refines it per resource.
- **Defaulting unmatched requests to `"deny"`.** Callers can add a catch-all deny rule when desired; keeping `"ask"` preserves interactive attended workflows.
- **Relying solely on OS sandboxes.** Sandboxes confine whole processes; capability policies bound individual steps and can prompt humans.

## Open questions

1. **Sealed project mode.** Whether a `vibe.config.json` setting should restrict `.ts` and `module` files from accessing platform APIs outside an allowlist (coordinated with [consistent platform code](../tooling/consistent-platform-code.md)).
2. **Exact matchers.** Adding an exact-match syntax alongside globs so resources containing literal `*` or `?` can be matched safely before agents synthesize grants.
3. **`Jj` service exposure.** Whether `Experimental.Capability` exposes a guarded `Jj` service depends on whether [`Experimental.Durable`](std-durable.md) exposes workspace snapshots directly.

## Related specifications

- [Platform standard library](../effect/platform-stdlib.md): injected platform services (`FileSystem`, `HttpClient`, `ChildProcessSpawner`).
- [`task` and `workflow` declarations](tasks-and-workflows.md): `static readonly tier`, `capabilities`, and `effects` members and plan inspection.
- [`Experimental.Durable`](std-durable.md): journal store powering `Capability.journaled`.
- [`Experimental.Sandbox`](../agent/std-sandbox.md) and [`Experimental.Secrets`](../agent/std-secrets.md): complementary process confinement and secret egress layers.


## Carried over from VIP-58 (main, through 2026-12-08)

Status in VIP-58 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 (standard library + task plan metadata; no grammar changes) and implemented. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". The runtime exports `Experimental.Capability` (policy evaluator, grant stores, and platform service guards), `W.plan` / `Experimental.Durable.plan` exposes each reached task's declared `tier` and `capabilities`, task/workflow `capabilities` ceilings are enforced monotonically across layers, and `EK5801` warns when a task requiring `HttpClient` or `ChildProcessSpawner` omits `tier`. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30. `Capability.journaled(options)` takes its policy, and no durable engine provides `GrantJournal` yet, so a host provides it.
