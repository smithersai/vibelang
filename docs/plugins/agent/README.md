# `agent` plugin pack

The `agent` plugin pack provides VibeLang's agentic standard-library modules as pure TypeScript / Effect library packs requiring **zero surface syntax and zero compiler changes**.

## Architecture and lowering

| Layer | Mechanism | Scope |
| --- | --- | --- |
| Standard-library pack | Pure TypeScript / Effect modules in scope via [platform standard library](../effect/platform-stdlib.md) (no compiler or `tsgo` plugin hooks required) | `Experimental.Model`, `Experimental.Agent`, `Experimental.Tools`, `Experimental.McpClient`, `Experimental.Memory`, `Experimental.Sandbox`, and `Experimental.Secrets` |
| Composition with Effect & `durable` | Operates on Effect's built-in `LanguageModel`, `DecisionModel`, `EmbeddingModel`, `Tool`, `Toolkit`, `McpClient`, `McpServer`, `FileSystem`, `HttpClient`, and `ChildProcessSpawner` service tags | Automatically records steps inside [`task` and `workflow`](../durable/tasks-and-workflows.md) runs and enforces [capability policies](../durable/capabilities.md) via `provide` layers |

## Specifications

| Document | Module | Lowered via | Summary |
| --- | --- | --- | --- |
| [std-model.md](std-model.md) | `Experimental.Model` | Standard library pack | Seat-string provider layers (`@effect/ai-*`), ordered fallbacks, OpenAI-compatible servers, Jev `DecisionModel`, embeddings, browser proxies, quotas, and durable recording |
| [std-agent.md](std-agent.md) | `Experimental.Agent` | Standard library pack | QuickJS code-mode cell loop (`Agent.run` / `Agent.stream`) with schema-validated output and per-tool recording, plus ACP coding-agent CLI runner (`Agent.cli` / `Agent.detect`) |
| [std-tools.md](std-tools.md) | `Experimental.Tools` | Standard library pack | Standard dual-use Effect `Tool`/`Toolkit` sets (`filesystem`, `shell`, `http`, `web`, `lsp`, `readOnly`) with bounded output, disclosed truncation, and declared capabilities |
| [std-mcp.md](std-mcp.md) | `Experimental.McpClient` | Standard library pack | Scoped stdio/HTTP MCP server wrapper over Effect's `McpClient` with mandatory `include` allowlists, scrubbed environments, error redaction, and `McpServer.toolkit` hosting |
| [std-memory.md](std-memory.md) | `Experimental.Memory` | Standard library pack | Cross-run facts, immutable notes, and idempotent threads over SQLite/PostgreSQL with namespace scoping, keyword/FTS/semantic recall, byte budgets, and `Memory.tools` |
| [std-sandbox.md](std-sandbox.md) | `Experimental.Sandbox` | Standard library pack | Scoped execution layers (`directory`, `command`, `container`, `kubernetes`, `interpreter`) providing `ChildProcessSpawner`, `FileSystem`, and `Path`, plus `Sandbox.run`, supervision, jobs, and conformance checks |
| [std-secrets.md](std-secrets.md) | `Experimental.Secrets` | Standard library pack | Scope-derived HMAC placeholders and `HttpClient` egress layer that injects secrets only for exact HTTPS audiences, audits pre-flight, disables redirects, and scrubs echoed values |
