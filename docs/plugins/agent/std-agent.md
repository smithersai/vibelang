# `Experimental.Agent`

- **Plugin:** `agent`
- **Feature:** `Experimental.Agent`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-63

## Summary

**One sentence.** `Experimental.Agent.run` drives a model in a QuickJS code-mode cell loop until it produces a schema-validated typed answer, and `Experimental.Agent.cli` drives external coding-agent CLIs (such as Claude Code, Codex, or OpenCode) over the Agent Client Protocol (ACP) as a single step.

**One paragraph.** `Experimental.Agent` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. VibeLang supports three ways to run an agent:
1. **Tool-call loop (Effect built-in):** `LanguageModel.generateText({ prompt, toolkit })` resolves standard provider tool calls.
2. **Code-mode cell loop (`Agent.run`):** On each turn the model emits a short JavaScript program ("cell") that executes in a QuickJS sandbox and reaches the host solely through the tools passed to it. Each tool call is recorded individually, so crash recovery repeats none that already finished.
3. **Coding-agent CLI (`Agent.cli`):** Runs an external CLI speaking ACP over stdio as one step. Its work is captured as its diff (`changed`), and its internal transcript is not replayable per tool call.

```text
 Experimental.Agent.run({ prompt, tools, output })

   model ──► cell (JavaScript) ──► QuickJS realm ──► tools.read(…)   each call: permission check, journal entry
     ▲                                  │            tools.bash(…)
     └──────── results, next turn ◄─────┘
                                        └─► done(answer) ──► decode with `output` ──► Result
```

## Specification

```ts
schema Review { approved: boolean; issues: readonly string[] }

export effect function review(diff: string) {
  const result = try Experimental.Agent.run({
    system: "You are a strict code reviewer.",
    prompt: `Review this diff:\n${diff}`,
    tools: Experimental.Tools.filesystem,
    output: Review
  })
  return result.output
}
```

```ts
export effect function fix(issue: string) {
  provide Experimental.Sandbox.container({ image: "node:22" }) {
    return try Experimental.Agent.cli("claude", { prompt: `Fix: ${issue}`, cwd: "/workspace" })
  }
}
```

### Module

`Experimental.Agent` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Agent`).

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Agent.run(options)` | Run the QuickJS cell loop to a typed answer; returns `{ output, turns, usage }` | `Agent.Agent`, `AgentAction`, `CellTurn`, `QuickJSSandbox` |
| `Agent.stream(options)` | Stream `{ text deltas, cells, calls, final answer }` as a `Stream` of agent events | `Agent.run`'s `Stream<AgentEvent>`, `EventSink` |
| `Agent.cli(profile, options)` | Drive a coding-agent CLI over ACP for one task; returns `{ summary, changed }` | `Acp.make` over `ChildProcessSpawner` |
| `Agent.layerCli(...)` | Provide CLI profile configuration layer for `Agent.cli` | Host CLI profile registry |
| `Agent.detect()` | Report installed coding-agent CLIs, versions, and sign-in status (read-only) | `harness-detect` |

Options for `Agent.run`:

| Option | Meaning | Default |
| --- | --- | --- |
| `prompt` | Task prompt | Required |
| `output` | Effect Schema used to decode the final answer | Required |
| `system` | System instructions | None |
| `tools` | Effect `Toolkit`: functions callable from a cell | None |
| `maxTurns` | Maximum turns/frames before failing | Engine `maxFrames` |
| `corrections` | Re-prompts allowed after an answer fails `output` schema validation | `1` |
| `limits` | Per cell: `64` calls, `30` seconds compute, `120` seconds per call. Per run: `128 MiB` memory | `Sandbox.defaultLimits` |
| `judge` | Number of completion claims verified by a `DecisionModel` | `0` |

### Rules

1. **Model via context.** `Agent.run` requires `LanguageModel` in context (`provide Experimental.Model.use(seat)` from [`Experimental.Model`](std-model.md)).
2. **Strict cell authority.** A QuickJS cell can invoke only the tools handed to it and nothing else — no filesystem, no network, no host globals. The QuickJS realm enforces the boundary at runtime; invoking an unprovided tool fails before reaching the host.
3. **Per-tool durable recording.** Inside a `task`, every tool call from a cell is its own durable step. A crash mid-cell re-runs the cell from the top: settled tool calls replay their recorded results, and execution resumes at the unsettled call. Because delivery is at-least-once, non-idempotent tools must carry an idempotency key.
4. **Always bounded.** Callers may raise cell/run limits, but no option disables bounds entirely.
5. **Schema-validated output.** An answer failing `output` validation consumes one `corrections` attempt and re-prompts with validation issues appended. Exhausting the budget fails with `Agent.AgentFailed`.
6. **Optional completion judge.** `judge` defaults to `0`. When positive, a `DecisionModel` in context verifies completion claims against run evidence. An unreachable judge fails the run and never auto-approves.
7. **Vendor-neutral `Agent.cli`.** `profile` selects a host-configured command speaking ACP over stdio. The CLI runs in whatever `ChildProcessSpawner` is in context, so wrapping with `provide Experimental.Sandbox.container(…)` confines it in a container. The ACP client offers the agent no host filesystem or terminal callbacks; the CLI uses its own tools inside that environment.
8. **Single-step CLI sessions.** `changed` lists files modified by the CLI. Its transcript is not journaled and its text output is untrusted. After a crash, the step resumes only where the CLI's protocol supports session resumption; otherwise it reports the session as lost and never fabricates per-tool replay.
9. **Read-only detection.** `Agent.detect()` grants no permissions and reads no secret tokens; it only reports installed CLIs, versions, and sign-in presence.

### Implementation notes

- **`Toolkit` <-> cell adapter:** Bridges Effect `Tool` definitions to cell-loop `FlowBinding.Binding` entries (shared with [`Experimental.Tools`](std-tools.md)).
- **`LanguageModel` adapter:** Adapts Effect's `LanguageModel.streamText` to the cell loop's `Model.stream` event stream.
- **Local ACP transport:** Drives `Acp.make` directly over a `ChildProcessSpawner` stdio transport rather than requiring a remote runner control plane.
- **Minimal runtime footprint:** Includes `Agent`, `AgentAction`, `Budget`, `QuotaPolicy`, and the QuickJS harness without pulling in external registry or session-product dependencies.

### Host requirements

| Call | Requirements |
| --- | --- |
| `Agent.run`, `Agent.stream` | `LanguageModel`; WebAssembly support for QuickJS (`QuickJSWorkerd.variant` on Cloudflare `workerd`) |
| `Agent.cli`, `Agent.detect` | `ChildProcessSpawner`, `FileSystem` (Node, Bun, or a sandbox; not a browser) |

## Comparison

Equivalent declaration in hand-written `@smthrs/agent` TypeScript:

```ts
import { AgentAction } from "@smthrs/agent"
import { Schema } from "effect"

export const Review = AgentAction.make("review/Diff", {
  payload: { diff: Schema.String },
  output: Schema.Struct({ approved: Schema.Boolean, issues: Schema.Array(Schema.String) }),
  seat: "anthropic:claude-sonnet-5-5",
  system: ["You are a strict code reviewer."],
  prompt: ({ diff }) => `Review this diff:\n${diff}`,
  corrections: 2
})
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Agent.run` | 75 | 11 |
| Hand-written `AgentAction.make` (declaration alone) | 114 | 11 |

`AgentAction.make` additionally requires composing eight runtime layers (`AgentAction.layerHost`, `SeatResolver.layer`, `Agent.layer`, `QuotaPolicy`, `Budget`, `Agent.layerDefaults`, `Evaluator`, etc.) to execute, whereas `Agent.run` requires only providing a `LanguageModel` layer (and optional `DecisionModel` if `judge > 0`).

## Design principles

- **Pure library pack.** Zero grammar changes; composes with Effect's `LanguageModel`, `Tool`, and `Toolkit`.
- **Both loops available.** Effect's native tool-call loop (`LanguageModel.generateText`) remains available alongside the sandboxed QuickJS cell loop (`Agent.run`).
- **Swappable agent backend.** The loop sits behind an Effect service interface so alternative agent executors can be substituted via layers.

## Alternatives considered

- **Only Effect's provider tool-call loop.** Retains simplicity, so VibeLang keeps it available via `LanguageModel.generateText`, while `Agent.run` adds sandboxed multi-call code-mode cells.
- **An `agent` declaration keyword.** An agent needs no compiler-derived schema beyond what `task` already provides; a durable agent step is a `task` calling `Agent.run`, and a detached sub-agent is `spawn W(input)`.
- **Exposing `AgentAction.make` as the primary surface.** Couples seat strings to declarations and requires heavy layer assembly.
- **Shipping a second crash-safe chain journal.** Maintaining two separate journal implementations makes replay unpredictable; `Agent.run` records onto the single durable engine journal.

## Open questions

1. **Cell language.** Cells currently execute JavaScript in QuickJS. Evaluating VibeLang cells (type-checked against the provided `Toolkit` before execution) is deferred until benchmarked with evals.
2. **Workflows as tools (sub-agents).** Exposing declared `workflow`s directly as tools inside a cell (matching `ChildFlows` / `EngineChildren` where a parent only sees children it started) as a follow-up over [`Experimental.Durable`](../durable/std-durable.md).
3. **Opening memory context.** Supporting a `memory: banks` option on `Agent.run` to shortlist and attach recalled facts from [`Experimental.Memory`](std-memory.md).

## Related specifications

- [`Experimental.Model`](std-model.md): `LanguageModel` and `DecisionModel` providers.
- [`Experimental.Tools`](std-tools.md): standard `Toolkit` sets passed to `Agent.run`.
- [`Experimental.Sandbox`](std-sandbox.md): process confinement for `Agent.cli`.
- [Capabilities](../durable/capabilities.md): permission checks before every tool call.
- [`Experimental.Durable`](../durable/std-durable.md): per-call durable recording inside tasks.


## Carried over from VIP-63 (main, through 2026-12-08)

Status in VIP-63 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Agent`, 2026-11-30: `Agent.run` and `Agent.stream` (the cell loop over Effect's `LanguageModel`, with `LanguageModel.streamText` behind `Agent.stream`), `Agent.cli` with `Agent.layerCli`, and `Agent.detect`. The loop takes Effect toolkits with handlers directly, so the port has no `FlowBinding` adapter. Inside a task `Agent.cli` records a finished session as one step and the session's id as soon as the CLI has made it; a session a crash cut short is loaded again through the CLI's `session/load` and asked to continue, and is reported as `session_lost` where the CLI cannot load it or answers that it no longer has it (JSON-RPC -32002 or -32601). Any other failure of the load is `cli_failed`, or `cli_unavailable` when the CLI does not answer within `startMs`, and is not the step's recorded outcome: a later run of the same task attempt loads the same session again (rule 8). A finished session replays from its record without the profile being configured.
