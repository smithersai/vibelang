# `Experimental.Model`

- **Plugin:** `agent`
- **Feature:** `Experimental.Model`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-62

## Summary

**One sentence.** A VibeLang program calls models through Effect's `LanguageModel` and `DecisionModel` services, which are already in scope, and `Experimental.Model` turns a seat string such as `"anthropic:claude-sonnet-5-5"` into the layer that serves them.

**One paragraph.** `Experimental.Model` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. Effect already provides the calling interfaces (`LanguageModel.generateText`, `generateObject`, `streamText`, `DecisionModel.decide`, `Decision`, `EmbeddingModel`, `Chat`, `Tool`, and `Toolkit`) as well as zero-dependency provider packages (`@effect/ai-anthropic`, `@effect/ai-openai`, `@effect/ai-openai-compat`). `Experimental.Model` bundles those Effect provider packages at the pinned Effect version ([Effect version pinning](../effect/effect-version.md)) and supplies the higher-level composition on top: seat strings, redacted `Config`-backed API keys that never enter source or journals, durable recording inside tasks, quota-aware parking, proxying for browsers, and Jev-backed decision models.

```text
 your code                         interface (Effect, in scope)            provider
 ─────────                         ────────────────────────────            ────────
 LanguageModel.generateObject ──►  LanguageModel  ◄── Model.use("anthropic:claude-sonnet-5-5") ──► @effect/ai-anthropic
 LanguageModel.streamText     ──►                 ◄── Model.use("openai:gpt-6.1-sol")          ──► @effect/ai-openai
                                                  ◄── Model.compatible({ baseUrl, model })     ──► @effect/ai-openai-compat
 DecisionModel.decide         ──►  DecisionModel  ◄── Model.decide()                           ──► Jev, via Evaluator
```

## Specification

```ts
schema Label { type: "bug" | "feature" | "question" | "chore" }

export effect function label(title: string) {
  const reply = try LanguageModel.generateObject({ prompt: `Label this issue: ${title}`, schema: Label })
  return reply.value
}

export effect function demo() {
  provide Experimental.Model.use("anthropic:claude-sonnet-5-5") {
    try Console.log(try label("Crash on start"))
  }
}
```

A decision model answers typed questions about one input in a single call:

```ts
schema Issue { title: string; body: string }

const Triage = Decision.make({
  input: Issue,
  decisions: {
    kind: Decision.classify({
      instructions: "What kind of issue is this?",
      criteria: { bug: "Something is broken", feature: "A request for new behavior", question: null }
    }),
    urgency: Decision.rate({ instructions: "How urgent is it?", criteria: ["low", "medium", "high"] })
  }
})

export effect function triage(issue: Issue) {
  provide Experimental.Model.decide() {
    return try DecisionModel.decide(Triage, { input: issue })
  }
}
```

### Module

`Experimental.Model` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Model`), named after `effect/ai`'s `Model`. Bare `Model` remains `EK1401` in VibeLang because Effect exports `Model` from two subpaths.

| Call | Provides | Built on |
| --- | --- | --- |
| `Model.use(seat)` | `LanguageModel` | Effect's `AnthropicLanguageModel.model`, `OpenAiLanguageModel.model`, and their `layerConfig` clients |
| `Model.use([seatA, seatB])` | `LanguageModel`, falling back in order | Ordered seat list (`agent/README.md`) |
| `Model.compatible({ id, baseUrl, model, apiKey?, protocol? })` | `LanguageModel` from any OpenAI-compatible server | `@effect/ai-openai-compat` |
| `Model.decide(seat?)` | `DecisionModel` (with no argument, Jev) | `Evaluator.layerVercelGateway`, `EvaluatorBackup.fromModel` |
| `Model.embed(seat)` | `EmbeddingModel` | Effect's `OpenAiEmbeddingModel.model` |
| `Model.proxy(options)` and `Model.proxied({ url })` | HTTP handler serving a model, and a `LanguageModel` client calling it | `ModelProxy.serve`, `ModelProxy.layerClient` |
| `Model.contextWindow(modelId)`, `Model.cost(usage, modelId)` | Catalog metadata and USD cost estimation | `ModelCatalog`, `Pricing` |

### Rules

1. **A seat is a string (`provider:modelId`).** It carries no API key and no endpoint URL, so it is safe in source code and static plans.
2. **Keys come from `Config`.** `Model.use("anthropic:…")` reads `ANTHROPIC_API_KEY` as a `Config.Redacted` value inside the layer. Vibe code has no ambient `process.env`, and keys never enter recorded request payloads.
3. **Unknown seats fail at layer construction** with `Model.ModelUnresolved`, rather than mid-run.
4. **`protocol` matters.** Responses and Chat Completions are distinct wire formats. `Model.compatible` defaults to `"chat"` because Ollama, Cerebras, Gemini's compatibility endpoint, and most self-hosted servers implement Chat Completions. "OpenAI-compatible" denotes a wire family and does not guarantee every option is supported by every server.
5. **Structured output uses Effect's `generateObject`.** Providers supporting JSON Schema receive it, and results are still decoded locally against the Effect Schema. Validation mismatches fail with `AiError`.
6. **Durable recording inside tasks.** Inside a `task`, every model call is recorded as a step. Resumed runs read the recorded answer and usage. A crash before recording completes may invoke the provider again (at-least-once delivery; a partial streamed prefix is not a committed record).
7. **Run-local memoization only.** Model answers are memoized for their own run and are never promoted to cross-run shared caches.
8. **No multiplicative retries.** Provider clients retry transient transport faults within a bound, but inside a `task` that declares a `retryPolicy`, the client's inner retry is disabled so only one layer retries a failure.
9. **Quotas park durable runs.** A provider refusal carrying a reset timestamp parks the durable run until that instant instead of failing it (`QuotaPolicy`).
10. **Decisions are evidence, not permission.** An unreachable decision model fails rather than answering yes. Falling back to a language model is opt-in, and the record notes which model answered.
11. **Browsers hold no keys.** Browser code provides `Model.proxied({ url })`, backed by a server mounting `Model.proxy`.
12. **Capability enforcement.** Under [capabilities](../durable/capabilities.md), model requests require the `model:call` permission.

### Replay in the runtime

A model call, stream, or decision executed inside a durable `task` receives its own journal entry keyed by:
- the task's replay identity and retry attempt,
- the request digest, and
- the occurrence index within any enclosing named race.

Equal prompts in separate races or task retry attempts can therefore produce distinct answers, while crash recovery replays each call's own recorded answer.

### Implementation notes

- **Provider bundling:** `vibelang-runtime` bundles `@effect/ai-anthropic`, `@effect/ai-openai`, and `@effect/ai-openai-compat` at the pinned Effect version ([Effect version pinning](../effect/effect-version.md)), mapping provider names to Effect packages in one lookup table. Effect's provider packages perform the HTTP wire calls; higher-level seat fallback, quotas, and recording layer above them.
- **Service-level recording:** Recording wraps Effect's `LanguageModel` service tag so every provider (bundled, compatible, or custom) records identically.
- **`DecisionModel` adapter:** Adapts the evaluator protocol (JSON state + map of typed questions -> typed answer map) via `DecisionModel.make({ decide })`.

### Host requirements

Requires `HttpClient` only. Runs on Node, Bun, Cloudflare Workers, and browsers.

## Comparison

Equivalent `label` implementation in hand-written `@smthrs/model` TypeScript:

```ts
import { Model, ModelEvent, ModelRequest, RequestExecutor, Route } from "@smthrs/model"
import { Effect, Layer, Redacted, Result, Schema, Stream } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

const Label = Schema.Struct({ type: Schema.Literals(["bug", "feature", "question", "chore"]) })

export const label = (title: string) =>
  Effect.gen(function*() {
    const model = yield* Model.Model
    const events = yield* Stream.runCollect(model.stream(ModelRequest.ModelRequest.make({
      modelId: "claude-sonnet-5-5",
      system: [],
      messages: [ModelRequest.Message.user(`Label this issue as JSON {"type": "bug" | "feature" | "question" | "chore"}: ${title}`)],
      tools: [],
      params: ModelRequest.GenerationParams.make({ maxTokens: 256 })
    })))
    const { message } = ModelEvent.settledMessage(events)
    const text = message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("")
    return yield* Schema.decodeEffect(Schema.fromJsonString(Label))(text)
  })

export const layer = (apiKey: string) =>
  Route.layer(Result.getOrThrow(Route.anthropic({ apiKey: Redacted.make(apiKey) }))).pipe(
    Layer.provide(RequestExecutor.layer),
    Layer.provide(FetchHttpClient.layer)
  )
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Label issue: `Experimental.Model` | 101 | 12 |
| Label issue: direct `@effect/ai-anthropic` import | 152 | 19 |
| Label issue: hand-written `@smthrs/model` | 317 | 26 |
| Classify and rate with Jev: `Experimental.Model` | 136 | 18 |
| Classify and rate with Jev: hand-written `@smthrs/model` (`Classifier.*`) | 199 | 19 |

## Design principles

- **Zero compiler changes.** Plain functions, Effect layers, and string seats.
- **Effect-first provider stack.** Uses Effect's `LanguageModel`, `DecisionModel`, `EmbeddingModel`, and official `@effect/ai-*` packages rather than duplicating provider clients ([platform standard library](../effect/platform-stdlib.md)).
- **Extensible provider table.** Adding a provider is a single table entry; `Model.compatible` handles OpenAI-compatible servers out of the box.

## Alternatives considered

- **Re-implementing provider HTTP routes directly.** Duplicates Effect's maintained provider packages.
- **Exposing a low-level event stream (`Model.stream`) as the primary API.** Forces callers to re-implement structured output decoding and tool resolution that Effect's `LanguageModel` already provides.
- **Dedicated `model` syntax or prompt literals.** Unnecessary; standard functions and `provide` blocks suffice.
- **Typed provider constructors (`Model.anthropic("claude-sonnet-5-5")`).** Prevents reading seats cleanly from configuration files or metadata headers.

## Open questions

1. **Default Jev gateway configuration.** `Model.decide()` with no arguments targets Jev via Vercel AI Gateway (`AI_GATEWAY_API_KEY`), with `Model.decide(seat)` as the explicit override.
2. **Subscription-backed seats.** Reading logins from third-party CLI subscriptions (e.g., `OpenAIChatGPT`) stays outside the standard library; external hosts can provide custom `LanguageModel` layers.
3. **`Prompt` scope ambiguity.** Effect exports `Prompt` from both `effect/ai` and `effect/cli`, so multi-message prompts currently require an explicit import. Resolving precedence in favor of `effect/ai` belongs in [Effect modules in scope](../effect/effect-modules-in-scope.md).

## Related specifications

- [`Experimental.Durable`](../durable/std-durable.md): durable recording of model calls inside tasks.
- [Capabilities](../durable/capabilities.md): `model:call` permission enforcement.
- [`Experimental.Agent`](std-agent.md): agent loops built over `LanguageModel` and `DecisionModel`.
- [`Experimental.Memory`](std-memory.md): semantic recall using `Model.embed` / `EmbeddingModel`.


## Carried over from VIP-62 (main, through 2026-12-08)

Status in VIP-62 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Model`, 2026-11-30. Rule 8 is as written: the model client retries a transport fault at most twice, and not at all inside a task that declares a `retryPolicy`.
