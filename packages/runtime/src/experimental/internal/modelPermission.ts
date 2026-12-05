/**
 * The permission a model request needs (VIP-62 rule 12): `model:call`, with
 * the model's id as the resource, such as `model:call:claude-sonnet-5-5`.
 *
 * Each wrapper asks the permission kernel in the caller's fiber before the
 * provider is asked, so the caller's policy and ceiling apply and a refused
 * request is never sent. A refusal is an `AiError` whose reason is an
 * `AuthenticationError` of kind `InsufficientPermissions`: it is the
 * program's to see, and an ordered list of seats does not fall back past it.
 * With no policy and no ceiling installed, nothing is guarded.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as AiError from "effect/ai/AiError"
import type * as DecisionModel from "effect/ai/DecisionModel"
import type * as EmbeddingModel from "effect/ai/EmbeddingModel"
import type * as LanguageModel from "effect/ai/LanguageModel"
import * as Capability from "../Capability.js"
import { kernelRefusalKey } from "./kernelRefusal.js"

/** Asks for `model:call:<model>`; `method` names the call in the failure. */
export const ask = (model: string, method: string): Effect.Effect<void, AiError.AiError> =>
  Effect.mapError(Capability.check({ action: "model:call", resource: model }), (error) =>
    AiError.make({
      module: "Model",
      method,
      reason: new AiError.AuthenticationError({
        kind: "InsufficientPermissions",
        // The reason has no cause field: keep the refusal's tag where Test.record reads it.
        metadata: { [kernelRefusalKey]: error._tag },
        description: error._tag === "PermissionDenied"
          ? `Permission denied for model:call:${model}: ${error.reason}`
          : `Permission required for model:call:${model}; nobody granted it.`
      })
    }))

type Call = (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown, unknown>

const guarded = (model: string, method: string, call: unknown): Call => (...args) =>
  Effect.andThen(ask(model, method), Effect.suspend(() => (call as Call)(...args)))

/** `service` with every request it makes asking for `model:call:<model>` first. */
export const language = (model: string, service: LanguageModel.LanguageModel): LanguageModel.LanguageModel => ({
  ...service,
  generateText: guarded(model, "generateText", service.generateText),
  generateObject: guarded(model, "generateObject", service.generateObject),
  streamText: (options: unknown) =>
    Stream.unwrap(Effect.as(
      ask(model, "streamText"),
      (service.streamText as (options: unknown) => Stream.Stream<unknown, unknown, unknown>)(options)
    ))
} as unknown as LanguageModel.LanguageModel)

/** `service` with every embedding request asking for `model:call:<model>` first. */
export const embedding = (model: string, service: EmbeddingModel.EmbeddingModel): EmbeddingModel.EmbeddingModel => ({
  ...service,
  embed: guarded(model, "embed", service.embed),
  embedMany: guarded(model, "embedMany", service.embedMany)
} as unknown as EmbeddingModel.EmbeddingModel)

/** `service` with every decision asking for `model:call:<model>` first. */
export const decision = (model: string, service: DecisionModel.DecisionModel): DecisionModel.DecisionModel => ({
  ...service,
  decide: guarded(model, "decide", service.decide),
  decideSettled: guarded(model, "decideSettled", service.decideSettled)
} as unknown as DecisionModel.DecisionModel)
