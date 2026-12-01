// vibelang-lang-code/effect: lowering as an Effect over an injected Loaders service, the way eth-lang's
// `lower(): Lowered!LowerError!Compiler` takes its Compiler (design 5.6). The only module that imports effect.
import { Context, Data, Effect, Layer } from "effect"
import { lowerAsync } from "./loaders.mjs"

/** The injected service of effectful lowering: loader implementations by name. */
export const Loaders = Context.Service("vibelang-lang-code/Loaders")

/** Raised when lowering reports any error diagnostic. */
export class LowerFailed extends Data.TaggedError("LowerFailed") {}

/** `Lowered!LowerFailed!Loaders`. */
export const lowerEffect = (language, source, options = {}) => Effect.flatMap(Effect.service(Loaders), (loaders) =>
  Effect.flatMap(Effect.promise(() => lowerAsync(language, source, { ...options, services: { loaders } })), (lowered) =>
    lowered.diagnostics.some((d) => d.category === "error") ? Effect.fail(new LowerFailed({ diagnostics: lowered.diagnostics })) : Effect.succeed(lowered)))

/** A Loaders layer from plain functions; tests pass scripted ones. */
export const loadersLayer = (loaders) => Layer.succeed(Loaders, loaders)
