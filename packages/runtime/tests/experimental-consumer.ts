// Compile a consumer of the experimental exports (D313) against the emitted .d.ts files.
import "./trigger-consumer.js"
import type * as Digest from "effect/crypto/Digest"
import type * as SecureRandom from "effect/crypto/SecureRandom"
import * as EffectNodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as EffectFileSystem from "effect/FileSystem"
import type * as Layer from "effect/Layer"
import type * as PlatformError from "effect/PlatformError"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import type * as Scope from "effect/Scope"
import type * as EmbeddingModel from "effect/ai/EmbeddingModel"
import { Experimental } from "vibelang-runtime"
import { Agent, Crypto, FileSystem, McpClient, Memory, Tools } from "vibelang-runtime/experimental"
import * as CryptoModule from "vibelang-runtime/experimental/Crypto"
import * as FileSystemModule from "vibelang-runtime/experimental/FileSystem"
import { ExperimentalBrowserCrypto } from "vibelang-runtime/experimental/platform-browser"
import { ExperimentalBunCrypto, ExperimentalBunFileSystem, ExperimentalBunServices } from "vibelang-runtime/experimental/platform-bun"
import { ExperimentalNodeCrypto, ExperimentalNodeFileSystem, ExperimentalNodeServices } from "vibelang-runtime/experimental/platform-node"

// The aggregate, the subpaths and the prelude's namespace are one module each.
const sameFileSystem: typeof FileSystemModule = Experimental.FileSystem
const sameCrypto: typeof CryptoModule = Crypto
void [sameFileSystem, sameCrypto]

// The experimental FileSystem is a superset of Effect's.
const asEffectFileSystem = (fs: FileSystem.Service): EffectFileSystem.FileSystem => fs
const asEffectFile = (file: FileSystem.File): EffectFileSystem.File => file
// @ts-expect-error Effect's service lacks the experimental members.
const notExperimental = (fs: EffectFileSystem.FileSystem): FileSystem.Service => fs
void [asEffectFileSystem, asEffectFile, notExperimental]

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const info: EffectFileSystem.File.Info = yield* fs.lstat("link")
  yield* fs.access("tool", { executable: true })
  const file: FileSystem.File = yield* fs.open("file", { noFollow: true, nonBlocking: true })
  yield* file.chmod(0o600)
  const crypto = yield* Crypto.Crypto
  const mac: Uint8Array = yield* crypto.hmac("SHA-256", Redacted.make(new Uint8Array(32)), new Uint8Array())
  const signature: Uint8Array = yield* crypto.sign("Ed25519", Redacted.make(new Uint8Array()), mac)
  const valid: boolean = yield* crypto.verify("ECDSA-P256-SHA256", new Uint8Array(), signature, mac)
  return [info, valid] as const
})
const needs: Effect.Effect<readonly [EffectFileSystem.File.Info, boolean], PlatformError.PlatformError, FileSystem.FileSystem | Crypto.Crypto | Scope.Scope> = program
void needs
// @ts-expect-error A secret key must be Redacted.
Effect.flatMap(Crypto.Crypto.asEffect(), (crypto) => crypto.hmac("SHA-256", new Uint8Array(), new Uint8Array()))
// @ts-expect-error Only the two signature algorithms are accepted.
Effect.flatMap(Crypto.Crypto.asEffect(), (crypto) => crypto.sign("RSA", Redacted.make(new Uint8Array()), new Uint8Array()))

// Each platform layer provides the experimental service and Effect's; a
// platform's Crypto layer provides Effect's crypto services.
const layers: ReadonlyArray<Layer.Layer<FileSystem.FileSystem | EffectFileSystem.FileSystem>> = [
  ExperimentalNodeFileSystem.layer, ExperimentalBunFileSystem.layer, FileSystem.layerNoop({})
]
const cryptoLayers: ReadonlyArray<Layer.Layer<Crypto.Crypto | SecureRandom.SecureRandom | Digest.Digest>> = [
  ExperimentalNodeCrypto.layer, ExperimentalBunCrypto.layer, ExperimentalBrowserCrypto.layer
]
const testLayer: Layer.Layer<Crypto.Crypto> = Crypto.layerTest()

const bundles: ReadonlyArray<Layer.Layer<ExperimentalNodeServices.ExperimentalNodeServices | ExperimentalBunServices.ExperimentalBunServices>> = [ExperimentalNodeServices.layer, ExperimentalBunServices.layer]
const run: Effect.Effect<readonly [EffectFileSystem.File.Info, boolean], PlatformError.PlatformError> = Effect.scoped(Effect.provide(program, ExperimentalNodeServices.layer))
void [layers, cryptoLayers, testLayer, bundles, run]

// The experimental requirements have identities of their own: Effect's
// bundle provides Effect's FileSystem, which leaves them.
type Requirements<T> = T extends Effect.Effect<infer _A, infer _E, infer R> ? R : never
type Same<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false
const leftByEffect = Effect.provide(program, EffectNodeServices.layer)
const left: Same<Requirements<typeof leftByEffect>, FileSystem.FileSystem | Crypto.Crypto | Scope.Scope> = true
void left

// The agent modules compose with their requirements visible: a merged
// toolkit needs what its parts need, and a ranking that embeds needs a model.
const reviewerTools = Tools.merge(Tools.readOnly, Memory.tools("agent-reviewer"))
const mergedNeeds: Same<
  Requirements<typeof reviewerTools>,
  Requirements<typeof Tools.readOnly> | Memory.Memory
> = true
const reviewed = Agent.run({ prompt: "Review", tools: reviewerTools, output: Schema.Struct({ approved: Schema.Boolean }) })
const approved: Effect.Effect<boolean, unknown, unknown> = Effect.map(reviewed, (result) => result.output.approved)
type LayerNeeds<T> = T extends Layer.Layer<infer _A, infer _E, infer R> ? R : never
const keywordNeeds: Same<LayerNeeds<ReturnType<typeof Memory.sqlite<"fts">>>, never> = true
const semanticNeeds: Same<LayerNeeds<ReturnType<typeof Memory.sqlite<"semantic">>>, EmbeddingModel.EmbeddingModel> = true
const stores: ReadonlyArray<Layer.Layer<Memory.Memory, Memory.MemoryError>> = [
  Memory.sqlite({ filename: "memory.db" }),
  Memory.sqlite({ filename: "memory.db", recall: "fts" }),
  Memory.postgres({ url: "postgres://localhost/memory", recall: Memory.keyword })
]
// A ranking chosen at run time may be the semantic one, so the layer needs
// the model, and running it without one does not compile.
declare const chosen: "keyword" | "semantic"
const chosenSqlite = Memory.sqlite({ filename: "memory.db", recall: chosen })
const chosenPostgres = Memory.postgres({ url: "postgres://localhost/memory", recall: chosen })
const chosenSqliteNeeds: Same<LayerNeeds<typeof chosenSqlite>, EmbeddingModel.EmbeddingModel> = true
const chosenPostgresNeeds: Same<LayerNeeds<typeof chosenPostgres>, EmbeddingModel.EmbeddingModel> = true
const anyName: Same<LayerNeeds<ReturnType<typeof Memory.sqlite<Memory.RecallName>>>, EmbeddingModel.EmbeddingModel> = true
const ownRanking: Same<LayerNeeds<ReturnType<typeof Memory.sqlite<Memory.Recall>>>, never> = true
void [mergedNeeds, approved, keywordNeeds, semanticNeeds, stores, chosenSqliteNeeds, chosenPostgresNeeds, anyName, ownRanking]
const viaStandard = Agent.run({ prompt: "Review", tools: Tools.readOnly, output: Schema.Struct({ approved: Schema.Boolean }) })
const viaMemory = Agent.run({ prompt: "Review", tools: Memory.tools("agent-reviewer"), output: Schema.Struct({ approved: Schema.Boolean }) })
void [viaStandard, viaMemory]
// A handler answers a call with an Effect that gives the result stream. An
// object with real declarations and a handler that returns a scalar is not a
// toolkit, for an agent or for a merge.
declare const declared: Effect.Success<typeof Tools.readOnly>
const scalar = { tools: declared.tools, handle: () => 42 }
const handled: Agent.HandledToolkit = declared
// @ts-expect-error The handler returns a number, not an Effect of a result stream.
const notHandled: Agent.HandledToolkit = scalar
// @ts-expect-error The same object is refused as an agent's tools.
const scalarRun = Agent.run({ prompt: "Review", tools: scalar, output: Schema.String })
// @ts-expect-error And as a part of a merged toolkit.
const scalarMerge = Tools.merge(Tools.readOnly, scalar)
// @ts-expect-error An Effect that gives such an object is refused too.
const scalarEffect = Agent.run({ prompt: "Review", tools: Effect.succeed(scalar), output: Schema.String })
// A stream is not enough: its elements are the toolkit's results. A handler
// whose stream gives numbers is refused in the same three places.
const numbers = { tools: declared.tools, handle: () => Effect.succeed(Stream.make(42)) }
// @ts-expect-error The stream gives numbers, not tool results.
const notResults: Agent.HandledToolkit = numbers
// @ts-expect-error The same object is refused as an agent's tools.
const numbersRun = Agent.run({ prompt: "Review", tools: numbers, output: Schema.String })
// @ts-expect-error And as a part of a merged toolkit.
const numbersMerge = Tools.merge(Tools.readOnly, numbers)
// A custom Effect toolkit with its handlers is still one.
const double = Toolkit.make(Tool.make("double", { parameters: Schema.Struct({ n: Schema.Number }), success: Schema.Number }))
const customKit = Effect.provide(double, double.toLayer({ double: ({ n }) => Effect.succeed(n * 2) }))
const customRun = Agent.run({ prompt: "Review", tools: customKit, output: Schema.String })
const customMerge = Tools.merge(Tools.readOnly, customKit)
// A merged toolkit keeps its parts' tool names: a name none declared is not one of its calls.
const shoutOnly = Tools.merge(customKit)
const mergedCalls = Effect.flatMap(shoutOnly, (kit) => kit.handle("double", { n: 1 }))
// @ts-expect-error The merged toolkit declares `double`, not `duoble`.
const misspelled = Effect.flatMap(shoutOnly, (kit) => kit.handle("duoble", { n: 1 }))
void [mergedCalls, misspelled]
void [handled, notHandled, scalarRun, scalarMerge, scalarEffect, notResults, numbersRun, numbersMerge, customRun, customMerge]
// A handler's Effect and its result stream are fully provided: the agent and
// the merge run them with no services of the caller's. A toolkit whose
// handler still needs a service is refused, since nothing would supply it.
interface Vault {
  readonly open: string
}
declare const vault: Effect.Effect<Vault, never, Vault>
declare const withVault: <A, E>(effect: Effect.Effect<A, E, Vault>) => Effect.Effect<A, E>
declare const result: Tool.HandlerResult<Tool.Any>
const needy = { tools: declared.tools, handle: () => Effect.as(vault, Stream.make(result)) }
// @ts-expect-error The handler's Effect needs a service nobody provides.
const notProvided: Agent.HandledToolkit = needy
// @ts-expect-error The same object is refused as an agent's tools.
const needyRun = Agent.run({ prompt: "Review", tools: needy, output: Schema.String })
// @ts-expect-error And as a part of a merged toolkit.
const needyMerge = Tools.merge(Tools.readOnly, needy)
const needyStream = { tools: declared.tools, handle: () => Effect.succeed(Stream.fromEffect(Effect.as(vault, result))) }
// @ts-expect-error The result stream needs a service nobody provides.
const streamNotProvided: Agent.HandledToolkit = needyStream
// @ts-expect-error And as a part of a merged toolkit.
const needyStreamMerge = Tools.merge(Tools.readOnly, needyStream)
// With its service provided, the same handler is a toolkit.
const provided: Agent.HandledToolkit = {
  tools: declared.tools,
  handle: () => withVault(needy.handle())
}
void [notProvided, needyRun, needyMerge, streamNotProvided, needyStreamMerge, provided]
// The toolkits the runtime gives are provided ones: an MCP server's, and a
// merge that holds it, are an agent's tools as they are.
const mcpKit = McpClient.toolkit("docs", { url: "http://127.0.0.1:1/mcp", include: "all" })
const viaMcp = Agent.run({ prompt: "Review", tools: mcpKit, output: Schema.String })
const viaMcpMerge = Agent.run({ prompt: "Review", tools: Tools.merge(Tools.readOnly, mcpKit), output: Schema.String })
void [viaMcp, viaMcpMerge]
