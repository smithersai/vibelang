# `Experimental.McpClient`

- **Plugin:** `agent`
- **Feature:** `Experimental.McpClient`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-65

## Summary

**One sentence.** Model Context Protocol support builds directly on Effect's `McpClient` and `McpServer` (already in scope), with `Experimental.McpClient.toolkit` connecting a server in one call and returning an allowlisted `Toolkit` ready for models and agents.

**One paragraph.** `Experimental.McpClient` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. Effect ships both `McpClient` and `McpServer` in scope with no import. Connecting a raw `McpClient` requires assembling a name, version, protocol adapter, transport, and toolkit conversion; `Experimental.McpClient.toolkit` collapses that into one scoped call and enforces safety rules for third-party servers: a mandatory tool allowlist (`include`), a minimal child process environment, error redaction that hides raw server stderr/bodies, and durable step recording inside tasks. Serving tools requires no wrapper: Effect's `McpServer.toolkit(Experimental.Tools.readOnly)` registers any VibeLang toolkit directly.

```text
 MCP server (someone else's code)                       Vibe program
 ────────────────────────────────                       ────────────
 create_issue ┐                                          ┌─► LanguageModel.generateText({ prompt, toolkit: github })
 get_issue    ├─ stdio or HTTP ─► McpClient.toolkit ─────┤
 list_issues  ┘   include: [...]    github__create_issue └─► Experimental.Agent.run({ prompt, tools: github, output })
 delete_repo  ✕   not in `include`, never offered to the model
```

## Specification

```ts
export effect function issueTools(token: string) {
  const github = try Experimental.McpClient.toolkit("github", {
    command: ChildProcess.make("/opt/mcp/node_modules/.bin/mcp-server-github", [], { env: { GITHUB_PERSONAL_ACCESS_TOKEN: token } }),
    include: ["create_issue", "get_issue", "list_issues"]
  })
  return Object.keys(github.tools)
}
```

Serving a toolkit uses Effect's `McpServer` unchanged:

```ts
export const server = McpServer.layerStdio({
  name: "workspace",
  version: "1.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(Experimental.Tools.readOnly)
})
```

### Module

`Experimental.McpClient` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/McpClient`), extending Effect's `McpClient`. Effect's `McpClient` and `McpServer` remain untouched.

| Call | Meaning | Built on |
| --- | --- | --- |
| `Experimental.McpClient.toolkit(server, { command, include, timeout? })` | Spawn a stdio MCP server and return its allowlisted tools as a `Toolkit` with handlers (scoped: process terminates with the scope) | Effect's `McpClient.layerStdio` + `McpClient.toolkit`; safety rules from `McpFlows.connected` |
| `Experimental.McpClient.toolkit(server, { url, headers?, include, timeout? })` | Connect to a Streamable HTTP MCP server and return its allowlisted `Toolkit` | Effect's `McpClient.layerHttp` + `McpClient.toolkit` |
| `McpServer.toolkit(toolkit)`, `McpServer.layerStdio`, `McpServer.layerHttp` | Serve any `Toolkit` as an MCP server | Effect, unchanged |

### Rules

1. **Prefixed tool names.** Exported tools are named `<server>__<tool>` (matching Effect's `McpClient.toolkit` prefixing). Model tool identifiers allow 1 to 64 ASCII letters, digits, underscores, or hyphens, preventing slash-separated names like `mcp/<server>/<tool>`. Prefixing prevents cross-server collisions and keeps provenance clear in transcripts.
2. **`include` is required.** `include` is an explicit allowlist of tool names; unlisted tools are omitted from the returned `Toolkit`. Passing `include: "all"` is the explicit opt-out. A server upgrade that adds a destructive tool (such as `delete_repo`) will not silently expose it to models.
3. **Catalog is snapshotted at connect.** Tools are enumerated once on connect. Server-side catalog changes do not mutate an active connection, keeping recorded calls consistent.
4. **Minimal child environment.** Stdio servers receive only `PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `SHELL`, plus variables declared on `command`. Ambient provider API keys are never leaked. Connecting never installs packages or downloads binaries.
5. **Opaque server authority.** The [capabilities](../durable/capabilities.md) kernel checks spawning (`proc:spawn`) or HTTP access (`net:post`) when connecting, but cannot inspect what an external MCP server executes internally; projected MCP tools conservatively declare the widest capability authority.
6. **Server annotations are untrusted claims.** `readOnlyHint` and sibling annotations are not copied onto Effect `Tool` annotations unless the caller opts in via Effect's `trustAnnotations`, and they never grant permissions.
7. **Redacted transport errors.** Session failures carry structured error codes rather than raw child stderr or remote HTTP error bodies (which may echo secrets).
8. **`isError: true` is a tool result.** Tool-level error responses pass through to the model as ordinary results rather than failing the transport.
9. **No blind retry on lost replies.** After a transport drop, the client cannot know whether the remote tool executed. Inside a `task`, retries follow the task's declared retry rules ([`task` and `workflow` declarations](../durable/tasks-and-workflows.md)).
10. **Durable step recording.** Inside a `task`, each MCP tool call is recorded as a durable step.
11. **Protocol scope.** Inherits Effect's `McpClient` capabilities: supports tools, prompts, resources, and Agent Skills; does not implement interactive server-initiated requests, subscriptions, OAuth, or automatic client retries.

### Host requirements

- `command` (stdio transport) requires `ChildProcessSpawner` (Node, Bun, or a sandbox).
- `url` (Streamable HTTP transport) requires `HttpClient` and runs in any environment, including browsers and Cloudflare Workers.

## Comparison

Equivalent client setup in hand-written `@smthrs/mcp` TypeScript:

```ts
import * as McpFlows from "@smthrs/mcp/McpFlows"
import { Effect } from "effect"

export const tools = (token: string) =>
  Effect.scoped(Effect.gen(function*() {
    const source = yield* McpFlows.connected({
      server: "github",
      command: "/opt/mcp/node_modules/.bin/mcp-server-github",
      args: [],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: token },
      include: ["create_issue", "get_issue", "list_issues"]
    })
    const bindings = yield* source.bindings()
    return bindings.map((binding) => binding.descriptor.name)
  }))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.McpClient.toolkit` | 87 | 7 |
| Hand-written `@smthrs/mcp` | 140 | 15 |

Returning a standard Effect `Toolkit` lets the same connected MCP server plug directly into both `LanguageModel.generateText` and `Experimental.Agent.run`.

## Design principles

- **Zero compiler changes.** One helper function layered over Effect's native MCP client.
- **No duplicated protocol implementation.** Effect owns both client and server protocol codecs (`McpClient`, `McpServer`, `McpProtocol`).
- **Safe defaults for untrusted servers.** Mandatory allowlisting, environment scrubbing, and error redaction are built into the single entry point.

## Alternatives considered

- **Using raw `McpClient` directly everywhere.** Works, but forces every caller to repeat client boilerplate and risks forgetting allowlisting, environment scrubbing, or error redaction.
- **Porting a separate MCP client implementation.** Duplicates Effect's built-in client ([platform standard library](../effect/platform-stdlib.md)) while losing prompts, resources, and skills support.
- **An `import tools from "mcp:github"` syntax.** MCP tool catalogs are discovered dynamically at runtime and have no static module type.
- **Making MCP the sole tool interface.** Forces local tools across a process boundary and erases static TypeScript types; Effect `Tool` remains the primary interface, with MCP as one source.

## Open questions

1. **Pinned schemas for individual MCP tools.** Adding `Experimental.McpClient.tool(server, name, { input, output })` to type-pin a single dynamic MCP tool and validate it against the server catalog at connect time.
2. **External `.mcp.json` loaders.** Left out of the standard library because config file conventions vary by product and host.
3. **OAuth support.** Deferred upstream to Effect's `McpClient` rather than re-implemented locally.
4. **Upstream Effect stability.** `McpClient` is marked experimental in Effect; pinning one Effect version ([Effect version pinning](../effect/effect-version.md)) isolates API churn to planned upgrades.

## Related specifications

- [`Experimental.Tools`](std-tools.md): `Toolkit` shape and `Experimental.Tools.readOnly` served via `McpServer.toolkit`.
- [Capabilities](../durable/capabilities.md): `proc:spawn` and `net:post` checks when connecting.
- [`Experimental.Durable`](../durable/std-durable.md): recorded tool calls inside durable tasks.


## Carried over from VIP-65 (main, through 2026-12-08)

Status in VIP-65 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.McpClient`, 2026-11-30: `McpClient.toolkit` over stdio and Streamable HTTP, with `McpClient.select`, `McpClient.descriptorOf` and `McpClient.McpError`.
