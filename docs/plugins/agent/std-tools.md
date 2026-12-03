# `Experimental.Tools`

- **Plugin:** `agent`
- **Feature:** `Experimental.Tools`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-64

## Summary

**One sentence.** `Experimental.Tools` provides a standard library of ready-made tools — each both a directly callable Effect function and an Effect `Tool` for models — with bounded output, disclosed truncation, and declared capabilities.

**One paragraph.** `Experimental.Tools` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. Modeled on `@smthrs/std`, it exports common agent tools (file read/write/edit/patch/search, shell execution, HTTP requests, web fetch/search, and LSP queries) with schemas for inputs and outputs, declared capability metadata, and disclosed output bounds. A program can call `Experimental.Tools.read({ path })` directly, or pass `Experimental.Tools.filesystem` as an Effect `Toolkit` to `LanguageModel.generateText` or `Experimental.Agent.run`. Because every handler operates on Effect's injected `FileSystem`, `ChildProcessSpawner`, and `HttpClient` services, the same tools run seamlessly on local disk, inside a container sandbox, or on a remote host.

```text
                      ┌─ a program:  try Experimental.Tools.grep({ pattern: "TODO", root: "src" })
 Tools.grep ──────────┤
 input schema         └─ a model:    LanguageModel.generateText({ prompt, toolkit: Experimental.Tools.filesystem })
 output schema                       Experimental.Agent.run({ prompt, tools: Experimental.Tools.filesystem, output })
 capability: fs:read
 limit: a match cap, then `truncated: true`       runs on: FileSystem + Path from context (disk, container, remote)
```

## Specification

```ts
export effect function todos() {
  const hits = try Experimental.Tools.grep({ pattern: "TODO", root: "/workspace/src" })
  const first = try Experimental.Tools.read({ path: "/workspace/src/index.ts" })
  return { hits, content: first.content }
}
```

### Module

`Experimental.Tools` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Tools`). Effect's `Tool` and `Toolkit` keep their names: `Tool` constructs custom tools, while `Tools` provides the standard set.

| Toolkit | Tools | Service requirements | Capability | Underlying modules |
| --- | --- | --- | --- | --- |
| `Tools.filesystem` | `read`, `write`, `edit`, `applyPatch`, `ls`, `glob`, `grep` | `FileSystem`, `Path` | `fs:read`, `fs:write` | `Read`, `Write`, `Edit`, `ApplyPatch`, `Ls`, `Glob`, `Grep`, `Search` |
| `Tools.shell` | `bash`, `test` | `ChildProcessSpawner` | `proc:spawn` | `Bash`, `TestRun`, `TestRunner` |
| `Tools.http` | `fetch`, `post` | `HttpClient` | `net:get`, `net:post` | `Fetch`, `HttpPost` |
| `Tools.web` | `webfetch`, `websearch` | `HttpClient`, search provider | `net:get` | `WebFetch`, `WebSearch`, `ExaWebSearch` |
| `Tools.lsp` | Language-server queries | Language-server service | `fs:read` | `Lsp`, `LanguageServer` |
| `Tools.readOnly` | Every non-mutating tool above | Same as above | Read actions only | `Manifest.readOnly` |

Every tool is also callable directly as a function (`Tools.read(input)`, `Tools.grep(input)`, `Tools.bash(input)`, etc.). There is intentionally no `Tools.all`: any toolset granting shell execution must be selected explicitly by name.

### Rules

1. **One declaration, two uses.** Each entry is an Effect `Tool` paired with its handler; calling `Tools.read(input)` directly executes the exact same handler a model invokes.
2. **Ordinary outcomes are success values.** Non-zero exit codes, empty search results, and HTTP 500 responses return structured success data. `Tools.ToolError` is reserved for errors a model must treat as tool failures, carrying a closed `code` union and an optional `path`.
3. **Output limits are always disclosed.** Truncated outputs set `truncated` / `stdoutTruncated` or append a notice stating how much was shown versus the total.
4. **Streaming capture is bounded at read time.** A command emitting gigabytes of output only buffers up to the configured cap.
5. **Minimal child process environment.** Spawned commands inherit only `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `SHELL`, plus variables explicitly declared by the caller. Ambient credentials such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `GH_TOKEN` are withheld unless named.
6. **Declared capabilities.** Each tool declares its capability so [capabilities](../durable/capabilities.md) checks every invocation and static plans can list reachable authority. Because model-supplied arguments are dynamic, the kernel rechecks the resolved resource at call time.
7. **Standard Effect tool annotations.** `Tool.Readonly`, `Tool.Destructive`, and `Tool.Idempotent` are populated from each tool's capability metadata so MCP hosts exposing these toolkits see accurate annotations ([`Experimental.McpClient`](std-mcp.md)).
8. **Byte-preserving `read` and anchored `edit`.** `read` preserves trailing `\r` in CRLF files so returned snippets remain valid edit anchors. `edit` fails if its anchor no longer matches, preventing silent overwrites of concurrent edits.
9. **Pluggable search backend.** File search dispatches through one service interface with three implementations: ripgrep (`NativeSearch`), an in-process walk (`PortableSearch`), and a remote runner (`RemoteSearch`).
10. **`Tools.readOnly` is not a confinement boundary.** Merging `Tools.readOnly` with `Tools.shell` still grants arbitrary writes via the shell.
11. **Durable recording inside tasks.** Inside a `task`, tool invocations record as durable steps; outside a task, direct calls execute as ordinary live Effects.
12. **Custom tools use Effect's API.** `Tool.make`, `Toolkit.make`, and `Toolkit.merge` compose custom tools directly with `Experimental.Tools`.

### Implementation notes

- **Bidirectional adapter:** Provides adapters converting flow-based tool definitions into Effect `Tool`s and converting Effect `Tool`s into `FlowBinding.Binding` entries for [`Experimental.Agent`](std-agent.md)'s QuickJS cell loop.

### Host requirements

- `Tools.filesystem` and `Tools.shell` require a machine host (Node, Bun, or an [`Experimental.Sandbox`](std-sandbox.md) layer).
- `Tools.http` and `Tools.web` run anywhere `HttpClient` is available, including browsers and Cloudflare Workers. The root package imports no `node:*` modules.

## Comparison

Equivalent `todos` function in hand-written `@smthrs/std` TypeScript:

```ts
import { Grep, Read } from "@smthrs/std"
import { Effect } from "effect"

export const program = Effect.gen(function*() {
  const hits = yield* Grep.run({ pattern: "TODO", root: "/workspace/src" })
  const first = yield* Read.run({ path: "/workspace/src/index.ts" })
  return { hits, content: first.content }
})
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Tools` | 57 | 5 |
| Hand-written `@smthrs/std` | 83 | 8 |

Direct invocation length is similar, while model integration avoids registering flows against a separate host catalog: callers pass `Experimental.Tools.filesystem` directly to `LanguageModel` or `Agent.run`.

## Design principles

- **Zero compiler changes.** Plain functions and Effect `Toolkit` values.
- **One tool abstraction.** Uses Effect's `Tool` and `Toolkit` types rather than introducing a second tool interface.
- **Composable with sandboxes and policies.** Because tools depend only on Effect's platform service tags, [`Experimental.Sandbox`](std-sandbox.md) and [`Experimental.Capability`](../durable/capabilities.md) work transparently without modifying any tool.

## Alternatives considered

- **Keeping tools as `@smthrs/flow` declarations (`Read.run` / `Read.flow`).** Incompatible with Effect's `LanguageModel` `Toolkit` parameter and splits the ecosystem across two tool types.
- **Leaving tool authoring to each project.** Forces every agent to re-implement file truncation, CRLF handling, and safe environment filtering inconsistently.
- **Exporting product-specific tools (`Checkpoints`, `Container`, `Relocate`, `TreeFingerprint`, `Probe`, `Explore`, `UpdatePlan`).** Keeps repository/product workflows out of the general standard library.

## Open questions

1. **Deriving tools from functions (`Tool.from(fn)`).** Automatically deriving a `Tool`'s input/output Effect Schemas from an `effect function` signature via a language plugin (`checkFile` + `queryType`, similar to [durable values](../durable/durable-values.md)) as a future plugin extension.
2. **Alternative shell tool shapes.** Shipping OpenAI coding-CLI shaped tools (`ShellCommand`, `ApplyPatch`) alongside `Tools.shell` (`Bash`) as `Tools.codex`.
3. **Default web search provider.** Exposing the `WebSearch` service interface and an optional Exa layer (`ExaWebSearch`) without hardcoding a default vendor layer.

## Related specifications

- [Capabilities](../durable/capabilities.md): capability declarations checked on every tool invocation.
- [`Experimental.Durable`](../durable/std-durable.md): recorded tool steps inside tasks.
- [`Experimental.Agent`](std-agent.md): consuming `Toolkit`s in QuickJS cells.
- [`Experimental.McpClient`](std-mcp.md): serving `Experimental.Tools` over MCP via `McpServer.toolkit`.
- [`Experimental.Sandbox`](std-sandbox.md): running these tools unchanged inside containers or remote hosts.


## Carried over from VIP-64 (main, through 2026-12-08)

Status in VIP-64 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Tools`, 2026-11-30: the eighteen tools as functions and as the toolkits `filesystem`, `shell`, `http`, `web`, `lsp` and `readOnly`, the search, web-search and language-server services, and `Tools.merge`, which joins toolkits that have handlers and refuses a tool name none of them declared (rule 12). `websearch` and the `lsp` tools answer `unavailable` until the host installs a provider with `Tools.layerWebSearch` or `Tools.layerLanguageServer`; no provider is bundled.
