// vibelang-lang-code/effect (design 10.3). The only module of the package that imports effect.
import type { Diagnostic, Language, Lowered, LowerOptions } from "vibelang-lang"
import type { LowerServices } from "../index.d.mts"
import type { Context, Effect, Layer } from "effect"
/** The injected service of effectful lowering: eth-lang's `Compiler`, made generic. */
export declare const Loaders: Context.Service<Loaders, LowerServices["loaders"]>
export interface Loaders { readonly _: unique symbol }
/** Tagged error: `_tag: "LowerFailed"`, raised when any error diagnostic exists. */
export declare class LowerFailed { constructor(args: { readonly diagnostics: readonly Diagnostic[] }); readonly _tag: "LowerFailed"; readonly diagnostics: readonly Diagnostic[] }
/** `Lowered!LowerFailed!Loaders`, as eth-lang's `lower(): Lowered!LowerError!Compiler`. */
export function lowerEffect(language: Language, source: string, options?: Omit<LowerOptions, "plugins" | "loaded">): Effect.Effect<Lowered, LowerFailed, Loaders>
/** A Loaders layer from plain functions; tests pass scripted ones. */
export function loadersLayer(loaders: LowerServices["loaders"]): Layer.Layer<Loaders>
