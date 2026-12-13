/**
 * Test doubles for agentic programs (VIP-71).
 *
 * A unit test cannot hold a model still: the same prompt costs money, needs a
 * key and a network, and answers differently each time. This module adds
 * doubles, each an Effect layer a test provides, for what Effect has no
 * double of. Effect's own `TestClock` and `TestConsole` stay as they are, and
 * the runner stays `@effect/vitest`.
 *
 * {@link replay} stands in for Effect's `LanguageModel`. It answers each
 * request from a {@link Fixture}, a recording of what a provider once
 * answered, and never calls a provider:
 *
 * - A recorded call is claimed once. Two equal requests need two recordings.
 * - A request no unclaimed recording matches is a defect,
 *   {@link UnrecordedCall}: the fixture does not describe this run, which is
 *   a broken test, not a provider failure the program should handle.
 * - Matching reads the request a provider receives (the prompt, the tools,
 *   the response format and the tool choice), never a model id, so a
 *   recording made with one model replays under another.
 *
 * {@link record} makes recordings. It replays a file and sends a request the
 * file is missing to a live model the test names, then appends the answer.
 * Recording and replaying are two calls, so a deleted fixture never turns a
 * free test run into a paid one.
 *
 * @experimental
 * @since 0.0.13
 */
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import { AiError, Decision, DecisionModel, LanguageModel, Prompt, Response, Tool, Toolkit } from "effect/ai"
import type { HttpServer, HttpServerRequest } from "effect/http"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { WorkflowEngine } from "effect/workflow"
import type { Workflow } from "effect/workflow"
import * as Durable from "./Durable.js"
import * as canonical from "./internal/canonical.js"
import * as decisionUnanswered from "./internal/decisionUnanswered.js"
import * as engineConformance from "./internal/engineConformance.js"
import * as fixtureLock from "./internal/fixtureLock.js"
import * as hostConformance from "./internal/hostConformance.js"
import { refusedByKernel } from "./internal/kernelRefusal.js"
import * as recording from "./internal/recording.js"
import * as testHost from "./internal/testHost.js"

/**
 * @category type ids
 * @since 0.0.13
 */
export type TypeId = "~vibelang/experimental/Test"

/**
 * @category type ids
 * @since 0.0.13
 */
export const TypeId: TypeId = "~vibelang/experimental/Test"

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const Json = Schema.Json

const RecordedTool = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  parameters: Schema.optional(Json)
})

const RecordedResponseFormat = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text") }),
  Schema.Struct({ type: Schema.Literal("json"), objectName: Schema.String, schema: Schema.optional(Json) })
])

const RecordedRequest = Schema.Struct({
  prompt: Json,
  tools: Schema.optional(Schema.Array(RecordedTool)),
  responseFormat: Schema.optional(RecordedResponseFormat),
  toolChoice: Schema.optional(Json)
})

const RecordedPart = Schema.Record(Schema.String, Json)

const RecordedCallSchema = Schema.Struct({
  request: RecordedRequest,
  response: Schema.optional(Schema.Array(RecordedPart)),
  stream: Schema.optional(Schema.Array(RecordedPart)),
  failure: Schema.optional(Json)
})

const FixtureSchema = Schema.Struct({ calls: Schema.Array(RecordedCallSchema) })

/**
 * One recorded model call: the request a provider received and what it
 * answered.
 *
 * - `request.prompt` is a prompt as `Prompt.make` accepts it: a string, or
 *   messages in their encoded form.
 * - `request.tools`, `request.responseFormat` and `request.toolChoice` are
 *   compared only when present. A recording that {@link record} writes has
 *   them all; a hand-written one may name the prompt alone.
 * - `response` holds the encoded response parts `generateText` and
 *   `generateObject` decode; `stream` holds the encoded stream parts
 *   `streamText` decodes. `failure` is an encoded `AiError` the call fails
 *   with instead.
 *
 * @category models
 * @since 0.0.13
 */
export interface RecordedCall {
  readonly request: {
    readonly prompt: unknown
    readonly tools?: ReadonlyArray<{ readonly name: string; readonly description?: string; readonly parameters?: unknown }>
    readonly responseFormat?: { readonly type: string; readonly objectName?: string; readonly schema?: unknown }
    readonly toolChoice?: unknown
  }
  readonly response?: ReadonlyArray<{ readonly type: string; readonly [key: string]: unknown }>
  readonly stream?: ReadonlyArray<{ readonly type: string; readonly [key: string]: unknown }>
  readonly failure?: unknown
}

/**
 * A recording of model calls: a JSON value, usually a file imported beside
 * the test with `with { type: "json" }`.
 *
 * @category models
 * @since 0.0.13
 */
export interface Fixture {
  readonly calls: ReadonlyArray<RecordedCall>
}

/**
 * A fixture that is not a recording. The layer that reads it dies with this
 * defect, because a test with a broken fixture cannot run.
 *
 * @category errors
 * @since 0.0.13
 */
export class InvalidFixture extends Data.TaggedError("InvalidFixture")<{
  readonly message: string
}> {}

/**
 * A model request that no unclaimed recording describes. It is a defect,
 * never a typed error: the test's fixture is out of date, and replay never
 * falls back to a provider. The message names the request's size, its tools
 * and the end of its last message, not the whole transcript.
 *
 * @category errors
 * @since 0.0.13
 */
export class UnrecordedCall extends Data.TaggedError("UnrecordedCall")<{
  readonly method: "generateText" | "streamText"
  readonly messages: number
  readonly tools: ReadonlyArray<string>
  readonly responseFormat: string
  readonly lastMessage: string
  readonly message: string
}> {}

// -----------------------------------------------------------------------------
// Request canonicalization
// -----------------------------------------------------------------------------

interface CanonicalRequest {
  readonly prompt: string
  readonly tools: string
  readonly responseFormat: string
  readonly toolChoice: string
}

const encodePrompt = Schema.encodeSync(Prompt.Prompt)

const promptJson = (prompt: Prompt.Prompt): string => canonical.canonicalJson(plain(encodePrompt(prompt).content))

// JSON has no `undefined`; a recording read back from a file has none either.
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null))

const toolJson = (tools: ReadonlyArray<Tool.Any>): string =>
  canonical.canonicalJson(plain(tools.map((tool) => ({
    name: tool.name,
    description: Tool.getDescription(tool),
    parameters: Tool.getJsonSchema(tool)
  }))))

const formatJson = (format: LanguageModel.ProviderOptions["responseFormat"]): string =>
  canonical.canonicalJson(plain(
    format.type === "text"
      ? { type: "text" }
      : { type: "json", objectName: format.objectName, schema: Tool.getJsonSchemaFromSchema(format.schema) }
  ))

const canonicalRequest = (options: LanguageModel.ProviderOptions): CanonicalRequest => ({
  prompt: promptJson(options.prompt),
  tools: toolJson(options.tools),
  responseFormat: formatJson(options.responseFormat),
  toolChoice: canonical.canonicalJson(plain(options.toolChoice))
})

// A recorded request keeps only the fields it names; an absent field matches
// any request.
interface RecordedKey {
  readonly prompt: string
  readonly tools: string | undefined
  readonly responseFormat: string | undefined
  readonly toolChoice: string | undefined
}

const recordedKey = (call: RecordedCall, index: number): RecordedKey => {
  let prompt: string
  try {
    prompt = promptJson(Prompt.make(call.request.prompt as Prompt.RawInput))
  } catch (error) {
    throw new InvalidFixture({ message: `calls[${index}].request.prompt is not a prompt: ${String(error)}` })
  }
  const { responseFormat, toolChoice, tools } = call.request
  return {
    prompt,
    tools: tools === undefined ? undefined : canonical.canonicalJson(plain(tools)),
    responseFormat: responseFormat === undefined ? undefined : canonical.canonicalJson(plain(responseFormat)),
    toolChoice: toolChoice === undefined ? undefined : canonical.canonicalJson(plain(toolChoice))
  }
}

const matches = (key: RecordedKey, request: CanonicalRequest): boolean =>
  key.prompt === request.prompt &&
  (key.tools === undefined || key.tools === request.tools) &&
  (key.responseFormat === undefined || key.responseFormat === request.responseFormat) &&
  (key.toolChoice === undefined || key.toolChoice === request.toolChoice)

const decodeFixture = (fixture: unknown): Fixture => {
  const decoded = Schema.decodeUnknownExit(FixtureSchema)(fixture)
  if (decoded._tag === "Failure") {
    throw new InvalidFixture({ message: `not a model recording: ${String(decoded.cause)}` })
  }
  return decoded.value as Fixture
}

const decodeAiError = Schema.decodeUnknownSync(AiError.AiError)

const recordedFailure = (call: RecordedCall, index: number): AiError.AiError => {
  try {
    return decodeAiError(call.failure)
  } catch (error) {
    throw new InvalidFixture({ message: `calls[${index}].failure is not an encoded AiError: ${String(error)}` })
  }
}

const lastText = (prompt: Prompt.Prompt): string => {
  const last = prompt.content[prompt.content.length - 1]
  if (last === undefined) return ""
  const text = typeof last.content === "string"
    ? last.content
    : last.content.map((part) => ("text" in part && typeof part.text === "string" ? part.text : `[${part.type}]`)).join(" ")
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

const unrecorded = (method: UnrecordedCall["method"], options: LanguageModel.ProviderOptions): UnrecordedCall => {
  const tools = options.tools.map((tool) => tool.name)
  const responseFormat = options.responseFormat.type === "text" ? "text" : `json ${options.responseFormat.objectName}`
  const lastMessage = lastText(options.prompt)
  return new UnrecordedCall({
    method,
    messages: options.prompt.content.length,
    tools,
    responseFormat,
    lastMessage,
    message: `no unclaimed recording matches this ${method} request (${options.prompt.content.length} messages, ` +
      `tools [${tools.join(", ")}], response ${responseFormat}); its last message is ${JSON.stringify(lastMessage)}`
  })
}

// -----------------------------------------------------------------------------
// Replay
// -----------------------------------------------------------------------------

/**
 * What a replay has left: the recorded calls no request has claimed. A test
 * that must use its whole recording asserts this is empty.
 *
 * @category services
 * @since 0.0.13
 */
export class Recording extends /* @__PURE__ */ Context.Service<Recording, {
  readonly unconsumed: Effect.Effect<ReadonlyArray<RecordedCall>>
}>()("vibelang/experimental/Test/Recording") {}

/**
 * The recorded calls the current replay has not served.
 *
 * @category accessors
 * @since 0.0.13
 */
export const unconsumed: Effect.Effect<ReadonlyArray<RecordedCall>, never, Recording> = Effect.gen(function*() {
  const recording = yield* Recording
  return yield* recording.unconsumed
})

interface State {
  readonly calls: ReadonlyArray<RecordedCall>
  readonly keys: ReadonlyArray<RecordedKey>
  readonly used: ReadonlyArray<boolean>
}

type Claim =
  | { readonly _tag: "Call"; readonly index: number; readonly call: RecordedCall }
  | { readonly _tag: "None" }

// What a model does with a request no unclaimed recording matches.
interface Miss {
  readonly generateText: (
    options: LanguageModel.ProviderOptions
  ) => Effect.Effect<Array<Response.PartEncoded>, AiError.AiError>
  readonly streamText: (
    options: LanguageModel.ProviderOptions
  ) => Stream.Stream<Response.StreamPartEncoded, AiError.AiError>
}

const initialState = (fixture: Fixture): State => ({
  calls: fixture.calls,
  keys: fixture.calls.map(recordedKey),
  used: fixture.calls.map(() => false)
})

const makeModel = (state: Ref.Ref<State>, miss: Miss) =>
  Effect.gen(function*() {
    // The first unclaimed recording that matches, claimed in the same step
    // that finds it, so concurrent requests never share one.
    const claim = (options: LanguageModel.ProviderOptions) => {
      const request = canonicalRequest(options)
      return Ref.modify(state, (current): readonly [Claim, State] => {
        const index = current.keys.findIndex((key, i) => !current.used[i] && matches(key, request))
        if (index < 0) return [{ _tag: "None" }, current]
        return [
          { _tag: "Call", index, call: current.calls[index]! },
          { ...current, used: current.used.map((value, i) => value || i === index) }
        ]
      })
    }
    const model = yield* LanguageModel.make({
      generateText: (options) =>
        Effect.flatMap(claim(options), (claimed) => {
          if (claimed._tag === "None") return miss.generateText(options)
          const { call, index } = claimed
          if (call.failure !== undefined) return Effect.fail(recordedFailure(call, index))
          if (call.response === undefined) {
            return Effect.die(new InvalidFixture({ message: `calls[${index}] has no response for generateText` }))
          }
          return Effect.succeed([...call.response] as unknown as Array<Response.PartEncoded>)
        }),
      streamText: (options) =>
        Stream.unwrap(Effect.map(claim(options), (claimed) => {
          if (claimed._tag === "None") return miss.streamText(options)
          const { call, index } = claimed
          const parts = call.stream === undefined
            ? Stream.die(new InvalidFixture({ message: `calls[${index}] has no stream for streamText` }))
            : Stream.fromIterable(call.stream as unknown as Array<Response.StreamPartEncoded>)
          return call.failure === undefined ? parts : parts.pipe(Stream.concat(Stream.fail(recordedFailure(call, index))))
        }))
    })
    const recording = Recording.of({
      unconsumed: Effect.map(Ref.get(state), (current) => current.calls.filter((_, i) => !current.used[i]))
    })
    return Context.make(LanguageModel.LanguageModel, model).pipe(Context.add(Recording, recording))
  })

const strict: Miss = {
  generateText: (options) => Effect.die(unrecorded("generateText", options)),
  streamText: (options) => Stream.die(unrecorded("streamText", options))
}

/**
 * A `LanguageModel` that answers from a recording and never calls a
 * provider. It also provides {@link Recording}.
 *
 * A malformed fixture dies with {@link InvalidFixture} when the layer is
 * built; a request no unclaimed recording matches dies with
 * {@link UnrecordedCall}.
 *
 * @category layers
 * @since 0.0.13
 */
export const replay = (fixture: Fixture): Layer.Layer<LanguageModel.LanguageModel | Recording> =>
  Layer.effectContext(Effect.suspend(() => Effect.flatMap(Ref.make(initialState(decodeFixture(fixture))), (state) => makeModel(state, strict))))

// -----------------------------------------------------------------------------
// Record
// -----------------------------------------------------------------------------

/**
 * A model call {@link record} would not write, because the call holds a
 * credential: a recording is meant to be committed. The defect names the rule
 * that matched, never the text. Nothing is written for the call.
 *
 * @category errors
 * @since 0.0.13
 */
export class CredentialInRecording extends Data.TaggedError("CredentialInRecording")<{
  readonly rule: string
  readonly message: string
}> {}

// A provider streams a few characters per delta, so a credential the model
// emitted is split across parts. Each streamed text is joined in order and
// scanned beside the serialized call.
const streamedTexts = (parts: ReadonlyArray<{ readonly type: string; readonly [key: string]: unknown }>) => {
  const joined = new Map<string, string>()
  for (const part of parts) {
    if (typeof part.delta === "string") {
      const key = `${part.type}\u0000${String(part.id)}`
      joined.set(key, (joined.get(key) ?? "") + part.delta)
    }
  }
  return [...joined.values()]
}

// The rules are internal/recording.ts's, shared with the service recordings.
const credentialInText = recording.credentialIn

const credentialIn = (call: RecordedCall): string | undefined =>
  credentialInText([JSON.stringify(call), ...streamedTexts(call.stream ?? [])])

// The request as a provider received it, in the form a recording stores.
const recordedRequest = (options: LanguageModel.ProviderOptions): RecordedCall["request"] =>
  plain({
    prompt: encodePrompt(options.prompt).content,
    tools: options.tools.map((tool) => ({
      name: tool.name,
      description: Tool.getDescription(tool),
      parameters: Tool.getJsonSchema(tool)
    })),
    responseFormat: options.responseFormat.type === "text"
      ? { type: "text" }
      : {
        type: "json",
        objectName: options.responseFormat.objectName,
        schema: Tool.getJsonSchemaFromSchema(options.responseFormat.schema)
      },
    toolChoice: options.toolChoice
  }) as RecordedCall["request"]

const encodeFailure = (error: AiError.AiError): unknown => plain(Schema.encodeSync(AiError.AiError)(error))

/**
 * Options for {@link record}.
 *
 * @category models
 * @since 0.0.13
 */
export interface RecordOptions<E, R> {
  /** The model a miss calls, such as a provider's layer. It is built at the first miss. */
  readonly live: Layer.Layer<LanguageModel.LanguageModel, E, R>
}

/**
 * A `LanguageModel` that replays the recording at `path` and records what it
 * is missing. A request an unclaimed recording matches is answered from it,
 * as {@link replay} answers; a request none matches goes to the `live`
 * model, and its answer is appended to the file before the caller sees it.
 * A file that does not exist is an empty recording.
 *
 * What it writes:
 *
 * - A finished call: its request as the provider received it and its
 *   encoded response parts or stream parts. A typed `AiError` the provider
 *   answered with is written as `failure`.
 * - Never an interrupted call or a defect: a truncated stream would replay
 *   as an aborted turn.
 * - Never a call the permission kernel refused: the provider never saw it.
 * - Never a call that holds a credential: the call dies with
 *   {@link CredentialInRecording} and nothing is written.
 *
 * Each append rereads the file and rewrites it through a temporary file of
 * its own and a rename, under a lock every recorder in the process shares for
 * that path: a crash leaves the old recording or the new one, and two
 * recorders on one file keep both their calls. A call whose write failed is
 * never written later. The lock is a file beside the fixture
 * (`<path>.lock`), made with a hard link, so the file system must support
 * `link` and `realPath`. A recorder waiting for it can be interrupted, and
 * fails after 30 seconds under one unchanged holder, naming the lock and the
 * holder's process ID. The live layer is built at
 * the first miss, so a complete recording runs without a key; a live layer
 * that fails to build is a defect. The path is resolved once, when the
 * layer is built, from the working directory of that moment: the recorder
 * reads and writes that file from then on, wherever the working directory
 * goes.
 *
 * @category layers
 * @since 0.0.13
 */
export const record = <E, R>(
  path: string,
  options: RecordOptions<E, R>
): Layer.Layer<LanguageModel.LanguageModel | Recording, PlatformError, FileSystem.FileSystem | Exclude<R, Scope.Scope>> =>
  Layer.effectContext(Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    // The fixture is the file `path` names now, wherever the working directory goes later.
    const fixture = yield* fixtureLock.absolutePath(fs, path)
    const read = (file: string) =>
      Effect.gen(function*() {
        const existing = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined
        return existing === undefined ? { calls: [] } : yield* Effect.try({
          try: () => decodeFixture(JSON.parse(existing)),
          catch: (error) => error
        }).pipe(Effect.orDie)
      })
    const state = yield* Ref.make(initialState(yield* read(fixture)))
    const scope = yield* Effect.scope
    const services = yield* Effect.context<Exclude<R, Scope.Scope>>()
    const live = yield* Effect.cached(
      Layer.buildWithScope(options.live, scope).pipe(
        Effect.map((context) => Context.get(context, LanguageModel.LanguageModel)),
        Effect.provideContext(services as Context.Context<R>),
        Effect.orDie
      )
    )
    const save = (call: RecordedCall) => {
      const rule = credentialIn(call)
      if (rule !== undefined) {
        return Effect.die(
          new CredentialInRecording({ rule, message: `the model call holds a credential (${rule}); it was not recorded` })
        )
      }
      return appendCall(fs, fixture, read, call, Ref.update(state, (current) => ({
          calls: [...current.calls, call],
          keys: [...current.keys, recordedKey(call, current.calls.length)],
          used: [...current.used, true]
        })))
    }
    const miss: Miss = {
      generateText: (request) =>
        Effect.gen(function*() {
          const model = yield* live
          const toolkit = Toolkit.make(...request.tools)
          const generate = {
            prompt: request.prompt,
            toolkit,
            toolChoice: request.toolChoice,
            disableToolCallResolution: true
          } as const
          const response = request.responseFormat.type === "json"
            ? model.generateObject({
              ...generate,
              objectName: request.responseFormat.objectName,
              schema: request.responseFormat.schema as Schema.Codec<Record<string, unknown>, Record<string, unknown>>
            } as never)
            : model.generateText(generate as never)
          const answered = yield* (response as Effect.Effect<LanguageModel.GenerateTextResponse<Record<string, Tool.Any>>, AiError.AiError>).pipe(
            Effect.tapError((error) =>
              refusedByKernel(error) ? Effect.void : save({ request: recordedRequest(request), failure: encodeFailure(error) })
            )
          )
          const encode = Schema.encodeSync(Response.Part(toolkit) as unknown as Schema.Codec<unknown, Response.PartEncoded>)
          const parts = answered.content.map((part) => plain(encode(part)) as Response.PartEncoded)
          yield* save({ request: recordedRequest(request), response: parts as unknown as RecordedCall["response"] })
          return parts
        }),
      streamText: (request) =>
        Stream.unwrap(Effect.map(live, (model) => {
          const toolkit = Toolkit.make(...request.tools)
          const encode = Schema.encodeSync(
            Response.StreamPart(toolkit) as unknown as Schema.Codec<unknown, Response.StreamPartEncoded>
          )
          const parts: Array<Response.StreamPartEncoded> = []
          const stream = model.streamText({
            prompt: request.prompt,
            toolkit,
            toolChoice: request.toolChoice,
            disableToolCallResolution: true
          } as never) as Stream.Stream<Response.AnyPart, AiError.AiError>
          return stream.pipe(
            Stream.map((part) => plain(encode(part)) as Response.StreamPartEncoded),
            Stream.tap((part) => Effect.sync(() => void parts.push(part))),
            Stream.onExit((exit) => {
              const stored = { request: recordedRequest(request), stream: parts as unknown as RecordedCall["stream"] }
              if (Exit.isSuccess(exit)) return save(stored)
              if (Cause.hasInterrupts(exit.cause) || Cause.hasDies(exit.cause)) return Effect.void
              const error = Cause.findErrorOption(exit.cause)
              return error._tag === "Some" && !refusedByKernel(error.value)
                ? save({ ...stored, failure: encodeFailure(error.value) })
                : Effect.void
            })
          )
        }))
    }
    return yield* makeModel(state, miss)
  }))

// -----------------------------------------------------------------------------
// Durable engines
// -----------------------------------------------------------------------------

/**
 * A durable engine for tests: `Experimental.Durable.memory`, a journaled
 * engine over a fresh in-memory store. Under `@effect/vitest`'s `it.effect`
 * its clock is Effect's `TestClock`.
 *
 * It proves a plan and a journal, never recovery: a memory engine that is not
 * restarted never replays. Use {@link restartable} for a crash test.
 *
 * @category layers
 * @since 0.0.13
 */
export const durable: Layer.Layer<WorkflowEngine.WorkflowEngine | Durable.Durable> = Durable.memory

/**
 * The controls of a {@link restartable} engine.
 *
 * @category services
 * @since 0.0.13
 */
export class Restartable extends /* @__PURE__ */ Context.Service<Restartable, {
  readonly crash: Effect.Effect<void>
}>()("vibelang/experimental/Test/Restartable") {}

/**
 * Kills the {@link restartable} engine as a process death and starts a fresh
 * engine over the same store. Every run the old engine was driving stops at
 * once, with no orderly suspension; the next execution of a stopped run
 * resumes it, finished steps return their recorded results and an
 * unfinished step runs again.
 *
 * @category accessors
 * @since 0.0.13
 */
export const crash: Effect.Effect<void, never, Restartable> = Effect.gen(function*() {
  const restartable = yield* Restartable
  yield* restartable.crash
})

interface EngineInstance {
  readonly scope: Scope.Closeable
  readonly engine: WorkflowEngine.WorkflowEngine["Service"]
  readonly durable: Durable.Durable
}

interface Registration {
  readonly workflow: Workflow.Any
  readonly execute: (payload: never, executionId: string) => Effect.Effect<unknown, unknown, unknown>
  readonly context: Context.Context<never>
}

/**
 * A journaled engine over one in-memory store that a test can crash with
 * {@link crash}. Provide it where a program provides its engine:
 * `W.toLayer(body).pipe(Layer.provide(tasks), Layer.provideMerge(Experimental.Test.restartable))`.
 *
 * The engine a program sees is a stable front for the current instance. A
 * crash closes the current instance's scope, which stops its run fibers the
 * way a killed process stops, then builds a fresh instance over the same
 * store and registers on it every workflow the program registered. Only this
 * engine, or a real store closed and reopened, proves recovery.
 *
 * @category layers
 * @since 0.0.13
 */
export const restartable: Layer.Layer<WorkflowEngine.WorkflowEngine | Durable.Durable | Restartable> = Layer
  .effectContext(Effect.gen(function*() {
    const store = Durable.makeMemoryStore()
    const build = Effect.gen(function*() {
      const scope = yield* Scope.make()
      const context = yield* Layer.buildWithScope(Durable.layerStore(store), scope)
      return {
        scope,
        engine: Context.get(context, WorkflowEngine.WorkflowEngine),
        durable: Context.get(context, Durable.Durable)
      } satisfies EngineInstance
    })
    let current: EngineInstance = yield* build
    yield* Effect.addFinalizer((exit) => Scope.close(current.scope, exit))
    const registrations: Array<Registration> = []
    const register = (workflow: Workflow.Any, execute: Registration["execute"]) =>
      Effect.gen(function*() {
        const context = yield* Effect.context<never>()
        registrations.push({ workflow, execute, context })
        yield* (current.engine.register as unknown as (w: Workflow.Any, ex: Registration["execute"]) => Effect.Effect<void>)(workflow, execute)
      })
    // Each member is read from the current instance when it is used, so an
    // engine captured before a crash talks to the instance after it.
    const engine = new Proxy(current.engine, {
      get: (_, key) => (key === "register" ? register : Reflect.get(current.engine, key))
    }) as WorkflowEngine.WorkflowEngine["Service"]
    const durableFront = new Proxy(current.durable, {
      get: (_, key) => Reflect.get(current.durable, key)
    })
    const crashNow: Effect.Effect<void> = Effect.gen(function*() {
      yield* Scope.close(current.scope, Exit.void)
      current = yield* build
      for (const registration of registrations) {
        yield* (current.engine.register as unknown as (w: Workflow.Any, ex: Registration["execute"]) => Effect.Effect<void, never, unknown>)(registration.workflow, registration.execute).pipe(
          Effect.provideContext(
            registration.context.pipe(
              Context.add(WorkflowEngine.WorkflowEngine, engine),
              Context.add(Scope.Scope, current.scope)
            )
          )
        ) as Effect.Effect<void>
      }
    })
    return Context.make(WorkflowEngine.WorkflowEngine, engine).pipe(
      Context.add(Durable.Durable, durableFront),
      Context.add(Restartable, Restartable.of({ crash: crashNow }))
    )
  }))

// -----------------------------------------------------------------------------
// Host
// -----------------------------------------------------------------------------

/**
 * The machine {@link host} provides.
 *
 * - `files`: the files that exist, by path, with their text. Their parent
 *   directories exist too.
 * - `commands`: what each command prints and the code it exits with, keyed
 *   by its command line, the command and its arguments joined by spaces,
 *   such as `"git status --short"`.
 *
 * @category models
 * @since 0.0.13
 */
export interface HostOptions {
  readonly files?: Readonly<Record<string, string>> | undefined
  readonly commands?: Readonly<Record<string, testHost.ScriptedCommand>> | undefined
}

/**
 * A deterministic machine: Effect's `FileSystem` over the files in
 * `options`, held in memory, Effect's POSIX `Path`, and a
 * `ChildProcessSpawner` that answers from a table of commands. Nothing
 * reaches the operating system, so the test runs the same on any machine and
 * in a browser.
 *
 * - Paths are POSIX; a relative path starts at `/`. Reading, writing,
 *   appending, directories, `stat`, `remove`, `rename` and `copyFile` work;
 *   other members fail with `NotFound`, as Effect's `FileSystem.makeNoop`
 *   does. File times are fixed.
 * - A command the table does not list fails to spawn with a `NotFound`
 *   `PlatformError`, as a missing binary does. A piped command fails with
 *   `BadArgument`.
 * - Each build of the layer starts from `options` again.
 *
 * @category layers
 * @since 0.0.13
 */
export const host = (
  options: HostOptions = {}
): Layer.Layer<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Layer.mergeAll(
    Layer.effect(FileSystem.FileSystem, Effect.sync(() => testHost.makeMemoryFileSystem(options.files ?? {}))),
    Path.layer,
    Layer.effect(
      ChildProcessSpawner.ChildProcessSpawner,
      Effect.sync(() => testHost.makeScriptedSpawner(options.commands ?? {}))
    )
  )

// -----------------------------------------------------------------------------
// Journal assertions
// -----------------------------------------------------------------------------

/**
 * A journal assertion that does not hold. `expected` and `actual` are the
 * values compared.
 *
 * @category errors
 * @since 0.0.13
 */
export class JournalMismatch extends Data.TaggedError("JournalMismatch")<{
  readonly message: string
  readonly expected: unknown
  readonly actual: unknown
}> {}

/**
 * A run's status as its journal records it: `"running"` until the run
 * completes or suspends.
 *
 * @category models
 * @since 0.0.13
 */
export type JournalStatus = "running" | "suspended" | "succeeded" | "failed" | "interrupted"

/**
 * One step of a run, as its journal records it.
 *
 * - `step` is the step's journal name, a task key and its occurrence in the
 *   run, such as `"shop#Charge/1"`; `task` is the key alone.
 * - `attempts` counts the retry attempts the step was started with.
 * - `starts` counts every `StepStarted` entry, so a step that ran again
 *   after a crash starts more often than it has attempts.
 * - `outcome` is the last recorded result, or `undefined` when the step
 *   never finished.
 *
 * @category models
 * @since 0.0.13
 */
export interface JournalStep {
  readonly step: string
  readonly task: string
  readonly attempts: number
  readonly starts: number
  readonly outcome: "success" | "failure" | undefined
}

/**
 * A run's journal and assertions over it. Each assertion is an Effect that
 * fails with {@link JournalMismatch}.
 *
 * A step name matches a {@link JournalStep} by its `step`, such as
 * `"shop#Charge/2"`, or by its `task`, such as `"shop#Charge"`, which
 * matches every occurrence.
 *
 * @category models
 * @since 0.0.13
 */
export interface Journal {
  readonly run: string
  readonly entries: ReadonlyArray<Durable.JournalEntry>
  /** The steps in the order they first started. */
  readonly steps: ReadonlyArray<JournalStep>
  /** The run's last recorded status; `"running"` until it completes or suspends. */
  readonly status: JournalStatus
  /** Some step named `step` finished successfully. */
  readonly executed: (step: string) => Effect.Effect<void, JournalMismatch>
  /** Steps named `steps` started in this relative order; other steps may come between. */
  readonly executedInOrder: (steps: ReadonlyArray<string>) => Effect.Effect<void, JournalMismatch>
  /** The steps named `step` were started with `count` attempts in total. */
  readonly attempts: (step: string, count: number) => Effect.Effect<void, JournalMismatch>
  /** The run's status is `status`. */
  readonly terminal: (status: JournalStatus) => Effect.Effect<void, JournalMismatch>
}

const named = (name: string) => (step: JournalStep) => step.step === name || step.task === name

const payloadOf = (entry: Durable.JournalEntry): Record<string, unknown> =>
  typeof entry.payload === "object" && entry.payload !== null ? entry.payload as Record<string, unknown> : {}

const readJournal = (run: string, entries: ReadonlyArray<Durable.JournalEntry>): Journal => {
  const ordered = [...entries].sort((a, b) => a.seq - b.seq)
  const steps = new Map<string, { attempts: Set<number>; starts: number; outcome: JournalStep["outcome"] }>()
  let status: JournalStatus = "running"
  for (const entry of ordered) {
    const payload = payloadOf(entry)
    const step = typeof payload.step === "string" ? payload.step : undefined
    if (entry.eventType === "StepStarted" && step !== undefined) {
      const record = steps.get(step) ?? { attempts: new Set<number>(), starts: 0, outcome: undefined }
      record.attempts.add(typeof payload.attempt === "number" ? payload.attempt : 1)
      record.starts += 1
      steps.set(step, record)
    } else if (entry.eventType === "StepCompleted" && step !== undefined) {
      const record = steps.get(step) ?? { attempts: new Set<number>(), starts: 0, outcome: undefined }
      const exit = payload.exit as { readonly _tag?: unknown } | undefined
      record.outcome = exit?._tag === "Success" ? "success" : "failure"
      steps.set(step, record)
    } else if (entry.eventType === "RunCompleted") {
      status = (payload.status as JournalStatus | undefined) ?? "succeeded"
    } else if (entry.eventType === "RunSuspended") {
      status = "suspended"
    } else if (entry.eventType === "RunStarted" || entry.eventType === "RunRewound") {
      status = "running"
    }
  }
  const list: ReadonlyArray<JournalStep> = [...steps].map(([step, record]) => ({
    step,
    task: step.replace(/\/\d+$/, ""),
    attempts: record.attempts.size,
    starts: record.starts,
    outcome: record.outcome
  }))
  const mismatch = (message: string, expected: unknown, actual: unknown) =>
    Effect.fail(new JournalMismatch({ message, expected, actual }))
  return {
    run,
    entries: ordered,
    steps: list,
    status,
    executed: (step) =>
      list.some((record) => named(step)(record) && record.outcome === "success")
        ? Effect.void
        : mismatch(`expected step ${JSON.stringify(step)} to finish successfully in run ${run}`, step, list),
    executedInOrder: (wanted) => {
      let from = 0
      for (const step of wanted) {
        const index = list.findIndex((record, i) => i >= from && named(step)(record))
        if (index < 0) {
          return mismatch(
            `expected steps ${JSON.stringify(wanted)} to start in this order in run ${run}; ${JSON.stringify(step)} did not follow`,
            wanted,
            list.map((record) => record.step)
          )
        }
        from = index + 1
      }
      return Effect.void
    },
    attempts: (step, count) => {
      const total = list.filter(named(step)).reduce((sum, record) => sum + record.attempts, 0)
      return total === count
        ? Effect.void
        : mismatch(`expected step ${JSON.stringify(step)} to have ${count} attempts in run ${run}; it has ${total}`, count, total)
    },
    terminal: (expected) =>
      status === expected
        ? Effect.void
        : mismatch(`expected run ${run} to be ${expected}; it is ${status}`, expected, status)
  }
}

/**
 * The journal of `run`, read through the engine's `Durable` service, with
 * assertions over which steps ran, in what order and with how many attempts.
 *
 * @category assertions
 * @since 0.0.13
 */
export const journal = (run: string): Effect.Effect<Journal, never, Durable.Durable> =>
  Effect.map(Stream.runCollect(Durable.history(run)), (entries) => readJournal(run, Array.from(entries)))

/**
 * The first difference between two runs' journals: the position, counted
 * from 1, and the field that differs (`"entry"` when one journal is
 * shorter, `"eventType"`, or `"payload"`). Entry times and run ids are not
 * compared, and payloads are compared as canonical JSON.
 *
 * @category models
 * @since 0.0.13
 */
export interface Divergence {
  readonly seq: number
  readonly field: "entry" | "eventType" | "payload"
  readonly expected: unknown
  readonly actual: unknown
}

/**
 * The first attributable difference between the journals of `expected` and
 * `actual`, or `Option.none()` when they record the same events with the
 * same payloads.
 *
 * @category assertions
 * @since 0.0.13
 */
export const divergence = (
  expected: string,
  actual: string
): Effect.Effect<Option.Option<Divergence>, never, Durable.Durable> =>
  Effect.gen(function*() {
    const left = (yield* journal(expected)).entries
    const right = (yield* journal(actual)).entries
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      const a = left[index]
      const b = right[index]
      if (a === undefined || b === undefined) {
        return Option.some({ seq: index + 1, field: "entry" as const, expected: a, actual: b })
      }
      if (a.eventType !== b.eventType) {
        return Option.some({ seq: index + 1, field: "eventType" as const, expected: a.eventType, actual: b.eventType })
      }
      if (canonical.canonicalJson(plain(a.payload)) !== canonical.canonicalJson(plain(b.payload))) {
        return Option.some({ seq: index + 1, field: "payload" as const, expected: a.payload, actual: b.payload })
      }
    }
    return Option.none()
  })

// -----------------------------------------------------------------------------
// Decision models
// -----------------------------------------------------------------------------

/**
 * One recorded decision call: the request a `DecisionModel` provider
 * received and its answer.
 *
 * - `request.state` is the encoded input, as the provider received it.
 *   `request.decisions` and `request.images` are compared only when present.
 * - `response` is the provider's answer: `answers` by decision name, such as
 *   `{ "kind": { "_tag": "Classify", "label": "bug" } }`, and optionally
 *   `usage`, `id`, `modelId` and `metadata`. `failure` is an encoded
 *   `AiError` the call fails with instead.
 *
 * @category models
 * @since 0.0.13
 */
export interface RecordedDecision {
  readonly request: {
    readonly state: unknown
    readonly decisions?: unknown
    readonly images?: unknown
  }
  readonly response?: {
    readonly answers: { readonly [name: string]: unknown }
    readonly usage?: { readonly inputTokens?: number | undefined; readonly outputTokens?: number | undefined }
    readonly id?: string
    readonly modelId?: string
    readonly metadata?: { readonly [key: string]: unknown }
    /** Decisions the live model left unanswered for a reason other than a refusal, by name. */
    readonly unanswered?: { readonly [name: string]: decisionUnanswered.Stored }
  }
  readonly failure?: unknown
}

/**
 * A recording of decision calls.
 *
 * @category models
 * @since 0.0.13
 */
export interface DecisionFixture {
  readonly calls: ReadonlyArray<RecordedDecision>
}

/**
 * A decision request that no unclaimed recording describes: a defect, as
 * {@link UnrecordedCall} is for a language model.
 *
 * @category errors
 * @since 0.0.13
 */
export class UnrecordedDecision extends Data.TaggedError("UnrecordedDecision")<{
  readonly decisions: ReadonlyArray<string>
  readonly message: string
}> {}

const DecisionFixtureSchema = Schema.Struct({
  calls: Schema.Array(Schema.Struct({
    request: Schema.Struct({ state: Json, decisions: Schema.optional(Json), images: Schema.optional(Json) }),
    response: Schema.optional(Schema.Struct({
      answers: Schema.Record(Schema.String, Json),
      usage: Schema.optional(Schema.Struct({
        inputTokens: Schema.optional(Schema.Number),
        outputTokens: Schema.optional(Schema.Number)
      })),
      id: Schema.optional(Schema.String),
      modelId: Schema.optional(Schema.String),
      metadata: Schema.optional(Schema.Record(Schema.String, Json)),
      unanswered: Schema.optional(Schema.Record(
        Schema.String,
        Schema.Struct({ reason: Schema.Literals(["Missing", "NoDistribution", "Invalid"]), description: Schema.String })
      ))
    })),
    failure: Schema.optional(Json)
  }))
})

const decodeDecisionFixture = (fixture: unknown): DecisionFixture => {
  const decoded = Schema.decodeUnknownExit(DecisionFixtureSchema)(fixture)
  if (decoded._tag === "Failure") {
    throw new InvalidFixture({ message: `not a decision recording: ${String(decoded.cause)}` })
  }
  return decoded.value as DecisionFixture
}

const canonicalOrUndefined = (value: unknown) => (value === undefined ? undefined : canonical.canonicalJson(plain(value)))

/**
 * A `DecisionModel` that answers from a recording and never calls a
 * provider. It is built with Effect's `DecisionModel.make`, so each recorded
 * answer is validated against the program's decision definition as a
 * provider's would be: a recorded label the definition does not have is
 * `Invalid`, and a `Refusal` answer is refused. A decision a recording
 * lists under `response.unanswered` is unanswered for the reason stored there.
 *
 * Each recorded call is claimed once; a request no unclaimed recording
 * matches dies with {@link UnrecordedDecision}. A malformed fixture dies with
 * {@link InvalidFixture}.
 *
 * @category layers
 * @since 0.0.13
 */
export const decisions = (fixture: DecisionFixture): Layer.Layer<DecisionModel.DecisionModel> =>
  Layer.effect(
    DecisionModel.DecisionModel,
    Effect.suspend(() =>
      DecisionModel.make({
        supportsImages: true,
        decide: replayDecide(decisionTape(decodeDecisionFixture(fixture)), (options) => {
          const names = Object.keys(options.decisions)
          return Effect.die(new UnrecordedDecision({
            decisions: names,
            message: `no unclaimed recording matches this decision request for [${names.join(", ")}]`
          }))
        })
      })
    ).pipe(Effect.map(decisionUnanswered.restoring))
  )

interface DecisionKey {
  readonly state: string
  readonly decisions: string | undefined
  readonly images: string | undefined
}

// The recorded calls, their keys and which are claimed; a recorder appends.
interface DecisionTape {
  readonly calls: Array<RecordedDecision>
  readonly keys: Array<DecisionKey>
  readonly used: Array<boolean>
}

// A request's key. `DecisionModel` replaces each image in the state with a
// reference it draws at random, so the key numbers the references in the
// order the images came instead: the same images in the same places match.
const requestKey = (state: unknown, decisions: unknown, images: unknown): DecisionKey => {
  const listed: ReadonlyArray<{ readonly reference?: unknown; readonly path?: unknown; readonly image?: unknown }> =
    Array.isArray(images) ? images : []
  const references = new Map(listed.map(({ reference }, index) => [reference, `~image/${index}`]))
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return references.get(value) ?? value
    if (Array.isArray(value)) return value.map(walk)
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]))
    }
    return value
  }
  return {
    state: canonical.canonicalJson(plain(walk(plain(state)))),
    decisions: canonicalOrUndefined(decisions),
    images: canonicalOrUndefined(Array.isArray(images) ? listed.map(({ path, image }) => ({ path, image })) : images)
  }
}

const decisionKey = (call: RecordedDecision): DecisionKey =>
  requestKey(call.request.state, call.request.decisions, call.request.images)

const decisionTape = (fixture: DecisionFixture): DecisionTape => ({
  calls: [...fixture.calls],
  keys: fixture.calls.map(decisionKey),
  used: fixture.calls.map(() => false)
})

type DecisionMiss = (options: DecisionModel.ProviderOptions) => Effect.Effect<DecisionModel.ProviderResponse, AiError.AiError>

// The provider half of a decision double: answers from the tape, or asks `miss`.
const replayDecide = (tape: DecisionTape, miss: DecisionMiss) => (options: DecisionModel.ProviderOptions) =>
  Effect.suspend(() => {
    const { state, decisions: asked, images } = requestKey(options.state, options.decisions, options.images)
    // Claimed in the same synchronous step that finds it.
    const index = tape.keys.findIndex((key, i) =>
      !tape.used[i] && key.state === state &&
      (key.decisions === undefined || key.decisions === asked) &&
      (key.images === undefined || key.images === images)
    )
    if (index < 0) return miss(options)
    tape.used[index] = true
    return recordedDecision(tape.calls[index]!, index)
  })

const recordedDecision = (call: RecordedDecision, index: number): Effect.Effect<DecisionModel.ProviderResponse, AiError.AiError> => {
  if (call.failure !== undefined) {
    return Effect.fail(recordedFailure(call as unknown as RecordedCall, index))
  }
  if (call.response === undefined) {
    return Effect.die(new InvalidFixture({ message: `calls[${index}] has no response` }))
  }
  const response = call.response
  return Effect.succeed(decisionUnanswered.attach({
    answers: response.answers as DecisionModel.ProviderResponse["answers"],
    usage: { inputTokens: response.usage?.inputTokens, outputTokens: response.usage?.outputTokens },
    ...(response.id === undefined ? {} : { id: response.id }),
    ...(response.modelId === undefined ? {} : { modelId: response.modelId }),
    ...(response.metadata === undefined ? {} : { metadata: response.metadata as DecisionModel.DecideResponseMetadata })
  }, response.unanswered))
}

/**
 * Options for {@link recordDecisions}.
 *
 * @category models
 * @since 0.0.15
 */
export interface RecordDecisionsOptions<E, R> {
  /** The decision model a miss calls. It is built at the first miss. */
  readonly live: Layer.Layer<DecisionModel.DecisionModel, E, R>
}

// A live model's settled outcome, as the provider answer that replays as it.
// An answer the live model's validation rejected for another reason than a
// refusal is stored apart, as its reason (`decisionUnanswered`).
const providerAnswers = (
  decisions: DecisionModel.ProviderOptions["decisions"],
  outcomes: { readonly [name: string]: Result.Result<unknown, Decision.Unanswered> }
): DecisionModel.ProviderResponse["answers"] => {
  // Null-prototype, so a decision named `__proto__` or `constructor` is an ordinary key.
  const answers: Record<string, DecisionModel.ProviderAnswer> = Object.create(null)
  for (const [name, decision] of Object.entries(decisions)) {
    if (!Object.hasOwn(outcomes, name)) continue
    const outcome = outcomes[name]!
    if (Result.isSuccess(outcome)) {
      const { label: _, ...rest } = outcome.success as { readonly label?: string }
      const answer = decision._tag === "Rate" ? rest : (outcome.success as object)
      answers[name] = { _tag: decision._tag, ...answer } as DecisionModel.ProviderAnswer
    } else if (outcome.failure.reason === "Refused") {
      answers[name] = { _tag: "Refusal" }
    }
  }
  return answers
}

const decisionRequest = (options: DecisionModel.ProviderOptions): RecordedDecision["request"] =>
  plain({
    state: options.state,
    decisions: options.decisions,
    ...(options.images === undefined ? {} : { images: options.images })
  }) as RecordedDecision["request"]

/**
 * A `DecisionModel` that replays the recording at `path` and records what it
 * is missing: {@link record}'s pair for decision models. A request an
 * unclaimed recording matches is answered from it, as {@link decisions}
 * answers; a request none matches goes to the `live` model, and its settled
 * answers are appended to the file before the caller sees them, then
 * validated against the caller's definition as a replay would be.
 *
 * It writes a finished call and a typed `AiError` the provider answered
 * with, never an interrupted call, a defect, a call the permission kernel
 * refused, or a call that holds a credential ({@link CredentialInRecording}). The live layer is built at the
 * first miss, so a complete recording runs without a key.
 *
 * @category layers
 * @since 0.0.15
 */
export const recordDecisions = <E, R>(
  path: string,
  options: RecordDecisionsOptions<E, R>
): Layer.Layer<DecisionModel.DecisionModel, PlatformError, FileSystem.FileSystem | Exclude<R, Scope.Scope>> =>
  Layer.effect(
    DecisionModel.DecisionModel,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      // The fixture is the file `path` names now, wherever the working directory goes later.
      const fixture = yield* fixtureLock.absolutePath(fs, path)
      const read = (file: string) =>
        Effect.gen(function*() {
          const existing = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined
          return existing === undefined ? { calls: [] } : yield* Effect.try({
            try: () => decodeDecisionFixture(JSON.parse(existing)),
            catch: (error) => error
          }).pipe(Effect.orDie)
        })
      const tape = decisionTape(yield* read(fixture))
      const scope = yield* Effect.scope
      const services = yield* Effect.context<Exclude<R, Scope.Scope>>()
      const live = yield* Effect.cached(
        Layer.buildWithScope(options.live, scope).pipe(
          Effect.map((context) => Context.get(context, DecisionModel.DecisionModel)),
          Effect.provideContext(services as Context.Context<R>),
          Effect.orDie
        )
      )
      const save = appender(fs, fixture, tape, read)
      const miss: DecisionMiss = (request) =>
        Effect.gen(function*() {
          const model = yield* live
          const definition = Decision.make({ input: Schema.Json, decisions: request.decisions as never })
          const input = withImages(request.state, request.images)
          const settled = yield* model.decideSettled(definition, { input }).pipe(
            Effect.tapError((error) =>
              refusedByKernel(error) ? Effect.void : save({ request: decisionRequest(request), failure: encodeFailure(error) })
            )
          )
          const response: DecisionModel.ProviderResponse = {
            answers: providerAnswers(request.decisions, settled.outcomes as never),
            usage: { inputTokens: settled.usage.inputTokens, outputTokens: settled.usage.outputTokens },
            ...(settled.id === undefined ? {} : { id: settled.id }),
            ...(settled.modelId === undefined ? {} : { modelId: settled.modelId }),
            ...(Object.keys(settled.metadata).length === 0 ? {} : { metadata: settled.metadata })
          }
          const unanswered = decisionUnanswered.ofOutcomes(settled.outcomes as never)
          const recorded = { ...plain(response) as object, ...(unanswered === undefined ? {} : { unanswered }) }
          yield* save({ request: decisionRequest(request), response: recorded as RecordedDecision["response"] })
          return decisionUnanswered.attach(response, unanswered)
        })
      return decisionUnanswered.restoring(yield* DecisionModel.make({ supportsImages: true, decide: replayDecide(tape, miss) }))
    })
  )

// The miss's input: the provider state with each image reference put back
// as the encoded `Decision.Image` it stood for, so the live model is shown
// the images the recording keys the call by.
const withImages = (state: Schema.Json, images: DecisionModel.ProviderOptions["images"]): Schema.Json => {
  if (images === undefined || images.length === 0) return state
  const byReference = new Map<string, Schema.Json>(images.map(({ reference, image }) => {
    const encoded: Schema.Json = typeof image.data === "string"
      ? { mediaType: image.mediaType, base64: image.data }
      : { mediaType: image.mediaType, url: image.data.href }
    return [reference, { [Decision.ImageKey]: encoded }]
  }))
  const walk = (value: Schema.Json): Schema.Json => {
    if (typeof value === "string") return byReference.get(value) ?? value
    if (Array.isArray(value)) return value.map(walk)
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]))
    }
    return value
  }
  return walk(state)
}

// Appends a call to the recording at `path`, holding the file's lock across
// processes and path spellings: it rereads the file, writes the calls it
// holds and this one to a temporary file of its own, and renames that over
// the file, so a crash leaves the old recording or the new one. Only then
// does `commit` add the call to the caller's tape, so a call whose write
// failed is never written by a later one.
const appendCall = <Call>(
  fs: FileSystem.FileSystem,
  path: string,
  read: (file: string) => Effect.Effect<{ readonly calls: ReadonlyArray<Call> }, PlatformError>,
  call: Call,
  commit: Effect.Effect<void>
): Effect.Effect<void> =>
  fixtureLock.withFixtureLock(fs, path, (file) =>
    Effect.gen(function*() {
      // The file the lock is on: reread, extended and replaced under one name.
      const current = yield* read(file)
      const temporary = `${file}.${globalThis.crypto.randomUUID()}.tmp`
      const contents = `${JSON.stringify({ calls: [...current.calls, call] }, null, 2)}\n`
      yield* fs.writeFileString(temporary, contents).pipe(
        Effect.andThen(fs.rename(temporary, file)),
        Effect.onError(() => Effect.ignore(fs.remove(temporary, { force: true })))
      )
      yield* commit
    })).pipe(Effect.orDie)

// A decision call's append: a call holding a credential dies unwritten.
const appender = (
  fs: FileSystem.FileSystem,
  path: string,
  tape: DecisionTape,
  read: (file: string) => Effect.Effect<DecisionFixture, PlatformError>
) =>
(call: RecordedDecision): Effect.Effect<void> => {
  const rule = credentialInText([JSON.stringify(call)])
  if (rule !== undefined) {
    return Effect.die(
      new CredentialInRecording({ rule, message: `the decision call holds a credential (${rule}); it was not recorded` })
    )
  }
  return appendCall(fs, path, read, call, Effect.sync(() => {
    tape.calls.push(call)
    tape.keys.push(decisionKey(call))
    tape.used.push(true)
  }))
}

// -----------------------------------------------------------------------------
// Plans and purity
// -----------------------------------------------------------------------------

/**
 * A plan assertion that does not hold.
 *
 * @category errors
 * @since 0.0.15
 */
export class PlanMismatch extends Data.TaggedError("PlanMismatch")<{
  readonly message: string
  readonly expected: unknown
  readonly actual: unknown
}> {}

/**
 * A plan edge: `[from, to]`, where `to` lists `from` in its `after`.
 *
 * @category models
 * @since 0.0.15
 */
export type PlanEdge = readonly [from: string, to: string]

/**
 * A workflow's plan for one payload, read before anything runs, with its
 * assertions. Nodes are the plan's `nodes`, each with a `key`; an edge is a
 * key a node lists in its `after`.
 *
 * @category models
 * @since 0.0.15
 */
export interface PlanAssertions {
  readonly plan: unknown
  readonly digest: string | null
  readonly nodes: ReadonlyArray<{ readonly key: string; readonly [field: string]: unknown }>
  readonly keys: ReadonlyArray<string>
  readonly edges: ReadonlyArray<PlanEdge>
  /** The node keys are exactly `keys`, in this order. */
  readonly hasKeys: (keys: ReadonlyArray<string>) => Effect.Effect<void, PlanMismatch>
  /** A node has `key`, and each of `fields` equals the node's field of that name. */
  readonly hasNode: (key: string, fields?: { readonly [field: string]: unknown }) => Effect.Effect<void, PlanMismatch>
  /** `to` runs after `from`. */
  readonly hasEdge: (from: string, to: string) => Effect.Effect<void, PlanMismatch>
  /** The edges are exactly `edges`, in any order. */
  readonly hasEdges: (edges: ReadonlyArray<PlanEdge>) => Effect.Effect<void, PlanMismatch>
}

type PlanNode = PlanAssertions["nodes"][number]

const planNodes = (plan: unknown): ReadonlyArray<PlanNode> | undefined => {
  if (typeof plan !== "object" || plan === null) return undefined
  const nodes = (plan as { readonly nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return undefined
  return nodes.every((node) => typeof node === "object" && node !== null && typeof node.key === "string")
    ? nodes as ReadonlyArray<PlanNode>
    : undefined
}

const planEdges = (nodes: ReadonlyArray<PlanNode>): ReadonlyArray<PlanEdge> =>
  nodes.flatMap((node) => {
    const after = node["after"]
    return Array.isArray(after) ? after.filter((from) => typeof from === "string").map((from): PlanEdge => [from, node.key]) : []
  })

// Each edge as the JSON of its pair, so no key's text can make two edges equal.
const edgeText = (edges: ReadonlyArray<PlanEdge>) => edges.map(([from, to]) => JSON.stringify([from, to])).sort()

const readPlan = (plan: unknown, digest: string | null, nodes: ReadonlyArray<PlanNode>): PlanAssertions => {
  const keys = nodes.map((node) => node.key)
  const edges = planEdges(nodes)
  const mismatch = (message: string, expected: unknown, actual: unknown) =>
    Effect.fail(new PlanMismatch({ message, expected, actual }))
  const same = (a: unknown, b: unknown) => canonical.canonicalJson(plain(a)) === canonical.canonicalJson(plain(b))
  return {
    plan,
    digest,
    nodes,
    keys,
    edges,
    hasKeys: (wanted) =>
      same(wanted, keys) ? Effect.void : mismatch(`expected plan keys ${JSON.stringify(wanted)}, got ${JSON.stringify(keys)}`, wanted, keys),
    hasNode: (key, fields = {}) => {
      const node = nodes.find((candidate) => candidate.key === key)
      if (node === undefined) return mismatch(`expected a plan node ${JSON.stringify(key)}; the plan has ${JSON.stringify(keys)}`, key, keys)
      const differs = Object.keys(fields).filter((field) => !same(fields[field], node[field]))
      return differs.length === 0
        ? Effect.void
        : mismatch(`plan node ${JSON.stringify(key)} differs in ${differs.join(", ")}`, fields, node)
    },
    hasEdge: (from, to) =>
      edges.some(([a, b]) => a === from && b === to)
        ? Effect.void
        : mismatch(`expected plan node ${JSON.stringify(to)} to run after ${JSON.stringify(from)}`, [from, to], edges),
    hasEdges: (wanted) =>
      same(edgeText(wanted), edgeText(edges))
        ? Effect.void
        : mismatch(`expected plan edges ${JSON.stringify(edgeText(wanted))}, got ${JSON.stringify(edgeText(edges))}`, wanted, edges)
  }
}

const durablePlan = Durable.plan as (
  W: unknown,
  ...args: ReadonlyArray<unknown>
) => Effect.Effect<{ readonly plan: unknown; readonly digest: string | null }>

/**
 * The plan `W` builds for its arguments, with assertions over its nodes,
 * edges and keys, read before anything runs: no engine, no handler and no
 * step is needed. A workflow whose plan lists no `nodes` fails with
 * {@link PlanMismatch}.
 *
 * @category assertions
 * @since 0.0.15
 */
export function plan<W extends Workflow.Any>(
  W: W,
  payload: Schema.Struct.Type<W["payloadSchema"]["fields"]>
): Effect.Effect<PlanAssertions, PlanMismatch>
export function plan(W: Durable.WorkflowTarget, ...args: ReadonlyArray<unknown>): Effect.Effect<PlanAssertions, PlanMismatch>
export function plan(W: Durable.WorkflowTarget, ...args: ReadonlyArray<unknown>): Effect.Effect<PlanAssertions, PlanMismatch> {
  return Effect.flatMap(durablePlan(W, ...args), ({ plan, digest }) => {
    const nodes = planNodes(plan)
    return nodes === undefined
      ? Effect.fail(new PlanMismatch({ message: "the workflow's plan lists no nodes", expected: "nodes", actual: plan }))
      : Effect.succeed(readPlan(plan, digest, nodes))
  })
}

/**
 * A service read under {@link poisoned}: a defect naming the service.
 *
 * @category errors
 * @since 0.0.15
 */
export class ServiceRead extends Data.TaggedError("ServiceRead")<{
  readonly message: string
}> {}

/**
 * Runs `effect` with every service hidden: a required service read
 * (`yield* MyService`, `Effect.service`), even of one provided around it,
 * dies with {@link ServiceRead}. An optional read (`Effect.serviceOption`)
 * does not die: it finds no service, as if none were provided, because
 * Effect's `Context` cannot tell an optional service from a reference with
 * a default. References with a default value, such as the log level, keep
 * their defaults.
 *
 * So a workflow body or a plan that passes under it needs no service, and
 * its result cannot depend on the services its caller provides. It does not
 * prove the body never asks for one optionally.
 *
 * Effect's layers can only add services, never hide one, so the reference
 * engine's poisoned layer is this wrapper.
 *
 * @category layers
 * @since 0.0.15
 */
export const poisoned = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E> =>
  (Effect.updateContext(effect, () => Context.empty() as Context.Context<R>) as Effect.Effect<A, E>).pipe(
    Effect.catchDefect((defect) =>
      defect instanceof Error && defect.message.startsWith("Service not found")
        ? Effect.die(new ServiceRead({ message: `${defect.message}: a poisoned effect read a service` }))
        : Effect.die(defect)
    )
  )

// -----------------------------------------------------------------------------
// Conformance
// -----------------------------------------------------------------------------

/**
 * A conformance case that does not hold: the case's name, what it requires,
 * and the values it compared.
 *
 * @category errors
 * @since 0.0.13
 */
export const ConformanceViolation = engineConformance.ConformanceViolation

/**
 * @category errors
 * @since 0.0.13
 */
export type ConformanceViolation = engineConformance.ConformanceViolation

/**
 * An engine a conformance suite certifies. Running it allocates fresh
 * storage and returns the engine's `WorkflowEngine` layer over that storage.
 * Each build of the layer is one engine process: a case stops a process by
 * closing its scope and starts another over the same storage.
 *
 * @category models
 * @since 0.0.13
 */
export type EngineSubject = engineConformance.EngineSubject

/**
 * A black-box conformance case: a name and an Effect that runs it against a
 * subject, failing with {@link ConformanceViolation}. Cases are values, so
 * they run under any runner.
 *
 * @category models
 * @since 0.0.13
 */
export type ConformanceCase = engineConformance.ConformanceCase

/**
 * Conformance suites a fork runs to show its engine or host behaves like the
 * standard one.
 *
 * `conformance.engine()` is nine cases, observed only through Effect's
 * `WorkflowEngine` API, each activity's invocation count and each run's
 * result: `identity/distinct`, `identity/idempotent`,
 * `identity/activity-name`, `interrupt/in-flight`,
 * `replay/completed-prefix`, `replay/suspended-frontier`,
 * `race/loser-interrupted`, `race/recorded-winner` and
 * `race/recorded-loser`. The replay and race cases restart the engine over
 * its storage, so only a durable engine passes them. A promise these cases
 * do not test needs its own case before a fork may claim it.
 *
 * @category conformance
 * @since 0.0.13
 */
export const conformance: {
  readonly engine: () => ReadonlyArray<ConformanceCase>
  readonly host: () => ReadonlyArray<HostCase>
} = {
  engine: () => engineConformance.engineCases,
  host: () => hostConformance.hostCases
}

/**
 * A host bundle a conformance suite certifies: a layer providing
 * `FileSystem`, `Path` and `ChildProcessSpawner`, and an absolute directory
 * the cases may create and write under.
 *
 * @category models
 * @since 0.0.15
 */
export type HostSubject = hostConformance.HostSubject

/**
 * A black-box host case: a name and an Effect that runs it against a host,
 * failing with {@link ConformanceViolation}.
 *
 * `conformance.host()` is ten cases: `filesystem/round-trip`,
 * `filesystem/directories`, `filesystem/stat`, `filesystem/rename`,
 * `filesystem/remove`, `filesystem/not-found`, `path/posix`,
 * `process/stdout` (`echo hello`), `process/exit-code` (`false`) and
 * `process/missing-binary`. {@link host} passes them with those two
 * commands scripted.
 *
 * @category models
 * @since 0.0.15
 */
export type HostCase = hostConformance.HostCase

// -----------------------------------------------------------------------------
// Model server
// -----------------------------------------------------------------------------

/**
 * What {@link modelServer} serves.
 *
 * @category models
 * @since 0.0.13
 */
export interface ModelServerOptions {
  readonly fixture: Fixture
}

interface ChatMessage {
  readonly role?: unknown
  readonly content?: unknown
  readonly tool_calls?: ReadonlyArray<{ readonly id?: unknown; readonly function?: { readonly name?: unknown; readonly arguments?: unknown } }>
  readonly tool_call_id?: unknown
}

interface ChatBody {
  readonly model?: unknown
  readonly messages?: ReadonlyArray<ChatMessage>
  readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: unknown; readonly description?: unknown; readonly parameters?: unknown } }>
  readonly tool_choice?: unknown
  readonly response_format?: { readonly type?: unknown; readonly json_schema?: { readonly name?: unknown; readonly schema?: unknown } }
  readonly stream?: unknown
}

const parseArguments = (text: unknown): unknown => {
  if (typeof text !== "string") return text ?? {}
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
    ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
    : ""

// A Chat Completions body as the provider request a LanguageModel call makes:
// messages as an Effect prompt, tools by name, description and parameters,
// the response format and the tool choice.
const chatRequest = (body: ChatBody): CanonicalRequest => {
  const names = new Map<string, string>()
  const messages = (body.messages ?? []).map((message): unknown => {
    switch (message.role) {
      case "system":
      case "developer":
        return { role: "system", content: textOf(message.content) }
      case "assistant": {
        const parts: Array<unknown> = []
        const text = textOf(message.content)
        if (text !== "") parts.push({ type: "text", text })
        for (const call of message.tool_calls ?? []) {
          const id = String(call.id ?? "")
          const name = String(call.function?.name ?? "")
          names.set(id, name)
          parts.push({ type: "tool-call", id, name, params: parseArguments(call.function?.arguments), providerExecuted: false })
        }
        return { role: "assistant", content: parts }
      }
      case "tool": {
        const id = String(message.tool_call_id ?? "")
        return {
          role: "tool",
          content: [{ type: "tool-result", id, name: names.get(id) ?? "", isFailure: false, result: parseArguments(textOf(message.content)) }]
        }
      }
      default:
        return { role: "user", content: [{ type: "text", text: textOf(message.content) }] }
    }
  })
  const format = body.response_format
  const choice = body.tool_choice as { readonly function?: { readonly name?: unknown } } | string | undefined
  return {
    prompt: promptJson(Prompt.make(messages as Prompt.RawInput)),
    tools: canonical.canonicalJson(plain((body.tools ?? []).map((tool) => ({
      name: tool.function?.name,
      description: tool.function?.description,
      parameters: tool.function?.parameters
    })))),
    responseFormat: canonical.canonicalJson(plain(
      format?.type === "json_schema"
        ? { type: "json", objectName: format.json_schema?.name, schema: format.json_schema?.schema }
        : { type: "text" }
    )),
    toolChoice: canonical.canonicalJson(plain(
      choice === undefined ? (body.tools?.length ? "auto" : "none") : typeof choice === "string" ? choice : { tool: choice.function?.name }
    ))
  }
}

type AnyPart = { readonly type: string; readonly [key: string]: unknown }

const finishReason = (parts: ReadonlyArray<AnyPart>, hasToolCalls: boolean): string => {
  const finish = parts.find((part) => part.type === "finish")
  switch (finish?.reason) {
    case "length":
      return "length"
    case "content-filter":
      return "content_filter"
    case "tool-calls":
      return "tool_calls"
    case "stop":
      return "stop"
    default:
      return hasToolCalls ? "tool_calls" : "stop"
  }
}

const usageOf = (parts: ReadonlyArray<AnyPart>) => {
  const usage = parts.find((part) => part.type === "finish")?.usage as
    | { readonly inputTokens?: { readonly total?: number }; readonly outputTokens?: { readonly total?: number } }
    | undefined
  if (usage === undefined) return undefined
  const prompt = usage.inputTokens?.total ?? 0
  const completion = usage.outputTokens?.total ?? 0
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
}

// A recorded answer's text, tool calls and finish, from response parts or,
// for a recording made with streamText, from stream parts.
const answerOf = (call: RecordedCall) => {
  const parts: ReadonlyArray<AnyPart> = (call.response ?? call.stream ?? []) as ReadonlyArray<AnyPart>
  const text = parts
    .map((part) => (part.type === "text" ? String(part.text ?? "") : part.type === "text-delta" ? String(part.delta ?? "") : ""))
    .join("")
  const toolCalls = parts.filter((part) => part.type === "tool-call").map((part) => ({
    id: String(part.id),
    type: "function" as const,
    function: { name: String(part.name), arguments: JSON.stringify(part.params ?? {}) }
  }))
  const id = parts.find((part) => part.type === "response-metadata")?.id
  return {
    id: typeof id === "string" ? id : undefined,
    text,
    toolCalls,
    finish: finishReason(parts, toolCalls.length > 0),
    usage: usageOf(parts)
  }
}

const failureStatus = (error: AiError.AiError): number => {
  switch (error.reason._tag) {
    case "RateLimitError":
    case "QuotaExhaustedError":
      return 429
    case "AuthenticationError":
      return 401
    case "InvalidRequestError":
    case "ContentPolicyError":
      return 400
    default:
      return 500
  }
}

const sse = (chunks: ReadonlyArray<unknown>) =>
  Stream.fromIterable([...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"]).pipe(
    Stream.map((line) => new TextEncoder().encode(line))
  )

/**
 * A model in another process: an HTTP server that answers Chat Completions
 * requests (`POST /v1/chat/completions`) from a recording, for a program
 * under test that reaches its model over HTTP, such as a coding agent run as
 * a child process. Point its OpenAI-compatible base URL at the server.
 *
 * A request is matched as {@link replay} matches a `LanguageModel` request:
 * its messages as a prompt, its tools, response format and tool choice,
 * never its model. Each recording is claimed once. The answer is a
 * `chat.completion`, or `chat.completion.chunk` server-sent events when the
 * request asks to stream. A request the recording does not hold is answered
 * `501` with an error of type `unrecorded`; a recorded `AiError` is answered
 * with its status, such as `429` for a rate limit.
 *
 * The layer needs an `HttpServer`, such as Node's
 * `NodeHttpServer.layer(createServer, { port: 0 })`.
 *
 * @category layers
 * @since 0.0.13
 */
export const modelServer = (options: ModelServerOptions): Layer.Layer<never, never, HttpServer.HttpServer> =>
  Layer.unwrap(Effect.sync(() => {
    const recorded = decodeFixture(options.fixture)
    const keys = recorded.calls.map(recordedKey)
    const used = recorded.calls.map(() => false)
    let served = 0
    const handler = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const body = (yield* Effect.orElseSucceed(request.json, () => ({}))) as ChatBody
        const wanted = chatRequest(body)
        const index = keys.findIndex((key, i) => !used[i] && matches(key, wanted))
        if (index < 0) {
          return yield* HttpServerResponse.json({
            error: {
              type: "unrecorded",
              message: `no unclaimed recording matches this request (${body.messages?.length ?? 0} messages)`
            }
          }, { status: 501 })
        }
        used[index] = true
        const call = recorded.calls[index]!
        if (call.failure !== undefined) {
          const error = recordedFailure(call, index)
          return yield* HttpServerResponse.json(
            { error: { type: error.reason._tag, message: error.message } },
            { status: failureStatus(error) }
          )
        }
        const answer = answerOf(call)
        const id = answer.id ?? `chatcmpl-test-${++served}`
        const model = typeof body.model === "string" ? body.model : "recorded"
        if (body.stream === true) {
          const delta = (value: Record<string, unknown>, finish: string | null) => ({
            id,
            object: "chat.completion.chunk",
            created: 0,
            model,
            choices: [{ index: 0, delta: value, finish_reason: finish }]
          })
          const chunks = [
            delta({ role: "assistant", content: answer.text }, null),
            ...answer.toolCalls.map((toolCall, i) => delta({ tool_calls: [{ index: i, ...toolCall }] }, null)),
            delta({}, answer.finish),
            ...(answer.usage === undefined ? [] : [{ id, object: "chat.completion.chunk", created: 0, model, choices: [], usage: answer.usage }])
          ]
          return HttpServerResponse.stream(sse(chunks), { contentType: "text/event-stream" })
        }
        return yield* HttpServerResponse.json({
          id,
          object: "chat.completion",
          created: 0,
          model,
          choices: [{
            index: 0,
            message: {
              role: "assistant",
              content: answer.toolCalls.length > 0 && answer.text === "" ? null : answer.text,
              ...(answer.toolCalls.length > 0 ? { tool_calls: answer.toolCalls } : {})
            },
            finish_reason: answer.finish
          }],
          ...(answer.usage === undefined ? {} : { usage: answer.usage })
        })
      }).pipe(Effect.orDie)
    return HttpRouter.serve(HttpRouter.add("POST", "/v1/chat/completions", handler), {
      disableLogger: true,
      disableListenLog: true
    })
  }))

// -----------------------------------------------------------------------------
// Typed services
// -----------------------------------------------------------------------------

/**
 * One recorded call of a typed service method, as a service recording
 * stores it.
 *
 * - `step` is `${service}.${method}@${digest}/${occurrence}`: the digest is
 *   the first 16 hex characters of the SHA-256 of the request's canonical
 *   JSON, and the occurrence counts calls with the same request from 1.
 * - `service` is the service's key; `method` the method's name.
 * - `request` is the encoded argument tuple.
 * - `exit` is the encoded success value or typed failure. A defect or an
 *   interruption is never recorded.
 *
 * @category models
 * @since 0.0.16
 */
export interface ServiceStep {
  readonly step: string
  readonly service: string
  readonly method: string
  readonly request: ReadonlyArray<unknown>
  readonly exit: { readonly _tag: "Success"; readonly value: unknown } | { readonly _tag: "Failure"; readonly error: unknown }
}

/**
 * A recording of typed service calls: a JSON value, usually a file imported
 * with `with { type: "json" }`. One file may hold the steps of several
 * services, in recording order.
 *
 * @category models
 * @since 0.0.16
 */
export interface ServiceFixture {
  readonly format: "service/1"
  readonly steps: ReadonlyArray<ServiceStep>
}

/**
 * Codecs per method: the argument tuple, the success value and the typed
 * failure, each encoded with its Schema's JSON codec. A method without a
 * codec is stored as JSON with tagged BigInt, and its typed failure as its
 * own enumerable fields plus `_tag`, which replays as a plain object that
 * `Effect.catchTag` still matches.
 *
 * @category models
 * @since 0.0.16
 */
export type ServiceSchema<S> = {
  readonly [K in keyof S]?: { readonly args?: Schema.Top; readonly success?: Schema.Top; readonly failure?: Schema.Top }
}

/**
 * A service call no unclaimed step records. It is a defect: replay never
 * reaches the real service. `nearest` is the recorded step of the same
 * service and method whose request differs at the fewest JSON paths.
 *
 * @category errors
 * @since 0.0.16
 */
export class UnrecordedServiceCall extends Data.TaggedError("UnrecordedServiceCall")<{
  readonly step: string
  readonly request: ReadonlyArray<unknown>
  readonly nearest?: { readonly step: string; readonly differs: ReadonlyArray<string> }
  readonly message: string
}> {}

/**
 * A value a service recording cannot encode: an argument, a result or a
 * typed failure with no JSON form and no codec that gives it one. A recorded
 * or replayed call dies with it and nothing is written;
 * {@link encodeServiceCall} fails with it.
 *
 * @category errors
 * @since 0.0.16
 */
export class NotSerializable extends Data.TaggedError("NotSerializable")<{
  readonly service: string
  readonly method: string
  readonly step?: string
  readonly path: string
  readonly reason: string
  readonly message: string
}> {}

/**
 * The journal every recorded or replayed service of one fixture shares: one
 * file, one lock and one step list.
 *
 * @category services
 * @since 0.0.16
 */
export class ServiceJournal extends /* @__PURE__ */ Context.Service<ServiceJournal, {
  readonly unconsumed: Effect.Effect<ReadonlyArray<ServiceStep>>
}>()("vibelang/experimental/Test/ServiceJournal") {}

interface MethodCodecs {
  readonly args?: Schema.Top | undefined
  readonly success?: Schema.Top | undefined
  readonly failure?: Schema.Top | undefined
}

type Codecs = Readonly<Record<string, MethodCodecs | undefined>> | undefined

interface JournalState {
  readonly steps: ReadonlyArray<ServiceStep>
  /** The canonical JSON of each step's request. */
  readonly texts: ReadonlyArray<string>
  readonly used: ReadonlyArray<boolean>
}

interface JournalInternals {
  readonly state: Ref.Ref<JournalState>
  readonly append: (make: (current: JournalState) => ServiceStep) => Effect.Effect<ServiceStep>
}

const journals = new WeakMap<object, JournalInternals>()

const ServiceStepSchema = Schema.Struct({
  step: Schema.String,
  service: Schema.String,
  method: Schema.String,
  request: Schema.Array(Json),
  exit: Schema.Union([
    Schema.Struct({ _tag: Schema.Literal("Success"), value: Schema.optional(Json) }),
    Schema.Struct({ _tag: Schema.Literal("Failure"), error: Schema.optional(Json) })
  ])
})

const ServiceFixtureSchema = Schema.Struct({ format: Schema.Literal("service/1"), steps: Schema.Array(ServiceStepSchema) })

// The recorded steps are kept as they were read, so a rewrite keeps them
// byte for byte.
const readServiceFixture = (value: unknown, where: string): Effect.Effect<JournalState, InvalidFixture> =>
  Effect.suspend(() => {
    const decoded = Schema.decodeUnknownExit(ServiceFixtureSchema)(value)
    if (decoded._tag === "Failure") {
      return Effect.fail(new InvalidFixture({ message: `${where} is not a service recording: ${String(decoded.cause)}` }))
    }
    const steps = (value as ServiceFixture).steps
    const texts: Array<string> = []
    for (const [index, step] of steps.entries()) {
      try {
        texts.push(canonical.canonicalJson(step.request))
      } catch (error) {
        return Effect.fail(new InvalidFixture({ message: `${where}: steps[${index}].request is not JSON: ${String(error)}` }))
      }
    }
    return Effect.succeed({ steps, texts, used: steps.map(() => false) })
  })

const renderSteps = (steps: ReadonlyArray<ServiceStep>): string =>
  `${JSON.stringify({ format: "service/1", steps }, null, 2)}\n`

const makeJournal = (initial: JournalState, writer: recording.JournalWriter | undefined) =>
  Effect.gen(function*() {
    const state = yield* Ref.make(initial)
    // A read-only journal still serializes its appends; it keeps them in memory.
    const locked = writer?.locked ?? (yield* Effect.map(Semaphore.make(1), (lock): recording.JournalWriter["locked"] => (body) =>
      lock.withPermits(1)(body(() => Effect.void))))
    const append = (make: (current: JournalState) => ServiceStep) =>
      locked((save) =>
        Effect.gen(function*() {
          const current = yield* Ref.get(state)
          const step = make(current)
          const steps = [...current.steps, step]
          const texts = [...current.texts, canonical.canonicalJson(step.request)]
          yield* save(renderSteps(steps))
          // Appends are serialized, but a replay can claim a step during I/O.
          yield* Ref.update(state, (latest) => ({ steps, texts, used: [...latest.used, true] }))
          return step
        })
      )
    const journal = ServiceJournal.of({
      unconsumed: Effect.map(Ref.get(state), (current) => current.steps.filter((_, i) => !current.used[i]))
    })
    journals.set(journal, { state, append })
    return journal
  })

/**
 * A journal over the file at `path`: the steps it holds replay, and a
 * recorded miss is appended through one `Semaphore(1)` per journal, a
 * temporary file and a rename, so services recorded in one run share the
 * file without interleaving and a crash leaves the old file or the new one.
 * A file that does not exist is an empty recording.
 *
 * @category layers
 * @since 0.0.16
 */
export const serviceJournal = (
  path: string
): Layer.Layer<ServiceJournal, PlatformError | InvalidFixture, FileSystem.FileSystem> =>
  Layer.effect(
    ServiceJournal,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const text = (yield* fs.exists(path)) ? yield* fs.readFileString(path) : undefined
      let parsed: unknown = { format: "service/1", steps: [] }
      if (text !== undefined) {
        try {
          parsed = JSON.parse(text)
        } catch (error) {
          return yield* Effect.fail(new InvalidFixture({ message: `${path} is not JSON: ${String(error)}` }))
        }
      }
      const initial = yield* readServiceFixture(parsed, path)
      return yield* makeJournal(initial, yield* recording.journalWriter(path))
    })
  )

/**
 * A read-only journal over a fixture value, such as a JSON import. It never
 * writes: a step a recording adds over it lives in memory only.
 *
 * @category layers
 * @since 0.0.16
 */
export const serviceFixture = (fixture: ServiceFixture): Layer.Layer<ServiceJournal, InvalidFixture> =>
  Layer.effect(ServiceJournal, Effect.flatMap(readServiceFixture(fixture, "the fixture"), (initial) => makeJournal(initial, undefined)))

/**
 * The steps of the current journal that no call has claimed. A test that
 * must use its whole recording asserts this is empty.
 *
 * @category accessors
 * @since 0.0.16
 */
export const unconsumedSteps: Effect.Effect<ReadonlyArray<ServiceStep>, never, ServiceJournal> = Effect.gen(function*() {
  const journal = yield* ServiceJournal
  return yield* journal.unconsumed
})

const jsonCodec = (schema: Schema.Top) => Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, unknown>

const firstLine = (text: string) => text.split("\n")[0] ?? text

const encodePart = (value: unknown, path: string, codec: Schema.Top | undefined): Result.Result<unknown, recording.Unencodable> => {
  const redacted = canonical.findRedacted(value)
  if (redacted !== undefined) {
    return Result.fail({ path: path + redacted.slice(1), reason: "a Redacted value never reaches a recording" })
  }
  if (codec === undefined) return recording.encodeJsonValue(value, path)
  const encoded = Schema.encodeUnknownResult(jsonCodec(codec))(canonical.sortCollections(value))
  if (Result.isFailure(encoded)) return Result.fail({ path, reason: `its codec cannot encode it: ${firstLine(String(encoded.failure))}` })
  return recording.encodeJsonValue(encoded.success, path)
}

const decodePart = (value: unknown, codec: Schema.Top | undefined): Result.Result<unknown, string> => {
  if (codec === undefined) return Result.succeed(recording.decodeJsonValue(value))
  const decoded = Schema.decodeUnknownResult(jsonCodec(codec))(value)
  return Result.isFailure(decoded) ? Result.fail(firstLine(String(decoded.failure))) : Result.succeed(decoded.success)
}

const notSerializable = (service: string, method: string, step: string | undefined, problem: recording.Unencodable) =>
  new NotSerializable({
    service,
    method,
    ...(step === undefined ? {} : { step }),
    path: problem.path,
    reason: problem.reason,
    message: `${step ?? `${service}.${method}`}: ${problem.path} cannot be recorded: ${problem.reason}`
  })

interface Described {
  readonly digest: string
  readonly request: ReadonlyArray<unknown>
  readonly text: string
}

const describeCall = (
  service: string,
  method: string,
  args: ReadonlyArray<unknown>,
  codecs: MethodCodecs | undefined
): Effect.Effect<Described, NotSerializable> =>
  Effect.suspend(() => {
    const encoded = encodePart(args, "args", codecs?.args)
    if (Result.isFailure(encoded)) return Effect.fail(notSerializable(service, method, undefined, encoded.failure))
    if (!Array.isArray(encoded.success)) {
      return Effect.fail(notSerializable(service, method, undefined, {
        path: "args",
        reason: "not a tuple: the args codec must encode the arguments to an array"
      }))
    }
    const request: ReadonlyArray<unknown> = encoded.success
    const text = canonical.canonicalJson(request)
    return Effect.map(canonical.sha256(text), (hash) => ({ digest: hash.slice(0, 16), request, text }))
  })

/**
 * The encoding of one call as a recording stores it: the encoded argument
 * tuple and its digest. It fails with {@link NotSerializable} when an
 * argument has no JSON form, so a caller can check a call before running it.
 *
 * @category encoding
 * @since 0.0.16
 */
export const encodeServiceCall = <S>(
  service: string,
  method: string,
  args: ReadonlyArray<unknown>,
  schema?: ServiceSchema<S>
): Effect.Effect<{ readonly digest: string; readonly request: ReadonlyArray<unknown> }, NotSerializable> =>
  Effect.map(
    describeCall(service, method, args, (schema as Codecs)?.[method]),
    ({ digest, request }) => ({ digest, request })
  )

const sameCall = (current: JournalState, service: string, method: string, text: string) =>
  current.steps.filter((step, i) => step.service === service && step.method === method && current.texts[i] === text).length

const claimStep = (state: Ref.Ref<JournalState>, service: string, method: string, text: string) =>
  Ref.modify(state, (current): readonly [ServiceStep | undefined, JournalState] => {
    const index = current.steps.findIndex((step, i) =>
      !current.used[i] && step.service === service && step.method === method && current.texts[i] === text
    )
    if (index < 0) return [undefined, current]
    return [current.steps[index], { ...current, used: current.used.map((value, i) => value || i === index) }]
  })

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const jsonText = (value: unknown) => (value === undefined ? "undefined" : canonical.canonicalJson(value))

// The JSON paths where two encoded requests differ.
const jsonDiff = (left: unknown, right: unknown, path: string): Array<string> => {
  if (Array.isArray(left) && Array.isArray(right)) {
    const out: Array<string> = []
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      out.push(...jsonDiff(left[index], right[index], `${path}[${index}]`))
    }
    return out
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
    return keys.flatMap((key) =>
      jsonDiff(left[key], right[key], /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`)
    )
  }
  return jsonText(left) === jsonText(right) ? [] : [path]
}

const unrecordedServiceCall = (current: JournalState, service: string, method: string, described: Described) => {
  const step = `${service}.${method}@${described.digest}/${sameCall(current, service, method, described.text) + 1}`
  let nearest: { readonly step: string; readonly differs: ReadonlyArray<string> } | undefined
  for (const recorded of current.steps) {
    if (recorded.service !== service || recorded.method !== method) continue
    const differs = jsonDiff(recorded.request, described.request, "$")
    if (nearest === undefined || differs.length < nearest.differs.length) nearest = { step: recorded.step, differs }
  }
  const paths = nearest === undefined
    ? ""
    : nearest.differs.slice(0, 5).join(", ") + (nearest.differs.length > 5 ? ` and ${nearest.differs.length - 5} more` : "")
  const near = nearest === undefined
    ? `Nearest: none, no ${service}.${method} step was recorded.`
    : nearest.differs.length === 0
    ? `Nearest: ${nearest.step} has this request and was already claimed.`
    : `Nearest: ${nearest.step} differs at ${paths}.`
  const request = described.text.length > 200 ? `${described.text.slice(0, 200)}…` : described.text
  return new UnrecordedServiceCall({
    step,
    request: described.request,
    ...(nearest === undefined ? {} : { nearest }),
    message: `${step} was never recorded. ${near} Request: ${request}`
  })
}

// A typed failure without a codec is stored as its `_tag` and its own
// enumerable fields.
const plainFailure = (error: unknown): unknown => {
  if (typeof error !== "object" || error === null || Array.isArray(error)) return error
  const tag = (error as { readonly _tag?: unknown })._tag
  return { ...(tag === undefined ? {} : { _tag: tag }), ...Object.fromEntries(Object.entries(error)) }
}

const replayStep = (step: ServiceStep, codecs: MethodCodecs | undefined): Effect.Effect<unknown, unknown> => {
  const exit = step.exit
  const decoded = exit._tag === "Success" ? decodePart(exit.value, codecs?.success) : decodePart(exit.error, codecs?.failure)
  if (Result.isFailure(decoded)) {
    return Effect.die(new InvalidFixture({ message: `${step.step}: the recorded ${exit._tag === "Success" ? "value" : "failure"} does not decode: ${decoded.failure}` }))
  }
  return exit._tag === "Success" ? Effect.succeed(decoded.success) : Effect.fail(decoded.success)
}

type Members = Record<string, unknown>

const callLive = (live: Members, service: string, method: string, args: ReadonlyArray<unknown>): Effect.Effect<unknown, unknown> => {
  const member = live[method]
  if (typeof member !== "function") return Effect.die(new TypeError(`${service} has no method ${method}`))
  const result: unknown = member.apply(live, [...args])
  return Effect.isEffect(result)
    ? result as Effect.Effect<unknown, unknown>
    : Effect.die(new TypeError(`${service}.${method} does not return an Effect, so it cannot be recorded`))
}

const serviceLayer = <I, S, E, R>(
  service: Context.Service<I, S>,
  name: string,
  codecs: Codecs,
  live: Layer.Layer<I, E, R> | undefined
): Layer.Layer<I, never, ServiceJournal | Exclude<R, Scope.Scope>> =>
  Layer.effect(
    service,
    Effect.gen(function*() {
      const journal = yield* ServiceJournal
      const internals = journals.get(journal)
      if (internals === undefined) {
        return yield* Effect.die(new InvalidFixture({ message: "a ServiceJournal must come from Test.serviceJournal or Test.serviceFixture" }))
      }
      let built: Members | undefined
      let start: Effect.Effect<Members> | undefined
      if (live !== undefined) {
        const scope = yield* Effect.scope
        const services = yield* Effect.context<Exclude<R, Scope.Scope>>()
        start = yield* Effect.cached(
          Layer.buildWithScope(live, scope).pipe(
            Effect.map((context) => Context.get(context, service) as unknown as Members),
            Effect.tap((members) => Effect.sync(() => void (built = members))),
            Effect.provideContext(services as Context.Context<R>),
            Effect.orDie
          )
        )
      }
      const call = (method: string, args: ReadonlyArray<unknown>, started: Effect.Effect<unknown, unknown> | undefined) =>
        Effect.gen(function*() {
          const methodCodecs = codecs?.[method]
          const described = yield* Effect.orDie(describeCall(name, method, args, methodCodecs))
          const claimed = yield* claimStep(internals.state, name, method, described.text)
          if (claimed !== undefined) return yield* replayStep(claimed, methodCodecs)
          if (start === undefined) {
            return yield* Effect.die(unrecordedServiceCall(yield* Ref.get(internals.state), name, method, described))
          }
          const running = started ?? callLive(yield* start, name, method, args)
          const exit = yield* Effect.exit(running)
          if (Exit.isFailure(exit) && (Cause.hasInterrupts(exit.cause) || Cause.hasDies(exit.cause))) {
            return yield* Effect.failCause(exit.cause)
          }
          const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none()
          if (Exit.isFailure(exit) && Option.isNone(failure)) return yield* Effect.failCause(exit.cause)
          const encoded: Result.Result<ServiceStep["exit"], recording.Unencodable> = Exit.isSuccess(exit)
            ? Result.map(encodePart(exit.value, "success", methodCodecs?.success), (value) => ({ _tag: "Success" as const, value }))
            : Result.map(
              encodePart(methodCodecs?.failure === undefined ? plainFailure(Option.getOrUndefined(failure)) : Option.getOrUndefined(failure), "failure", methodCodecs?.failure),
              (error) => ({ _tag: "Failure" as const, error })
            )
          if (Result.isFailure(encoded)) {
            const pending = `${name}.${method}@${described.digest}/${sameCall(yield* Ref.get(internals.state), name, method, described.text) + 1}`
            return yield* Effect.die(notSerializable(name, method, pending, encoded.failure))
          }
          const body = { service: name, method, request: described.request, exit: encoded.success }
          const rule = recording.credentialIn([JSON.stringify(body)])
          if (rule !== undefined) {
            return yield* Effect.die(new CredentialInRecording({
              rule,
              message: `the ${name}.${method} call holds a credential (${rule}); it was not recorded`
            }))
          }
          yield* internals.append((current) => ({
            step: `${name}.${method}@${described.digest}/${sameCall(current, name, method, described.text) + 1}`,
            ...body
          }))
          return Exit.isSuccess(exit) ? exit.value : yield* Effect.failCause(exit.cause)
        })
      // A proxy over the service's members. Before the live service is built,
      // every member is a method that returns an Effect; after, a member that
      // is not a function, or a method that returns no Effect, passes through
      // unrecorded.
      const known = new Set<string>([
        ...Object.keys(codecs ?? {}),
        ...(yield* Ref.get(internals.state)).steps.filter((step) => step.service === name).map((step) => step.method)
      ])
      const wrappers = new Map<string, (...args: ReadonlyArray<unknown>) => unknown>()
      const target: Members = {}
      const plain = (key: PropertyKey): key is symbol => typeof key !== "string" || key === "then" || key in Object.prototype
      const proxy = new Proxy(target, {
        get: (_, key) => {
          if (plain(key)) return Reflect.get(built ?? target, key)
          if (!known.has(key) && built !== undefined && typeof built[key] !== "function") return built[key]
          let wrapper = wrappers.get(key)
          if (wrapper === undefined) {
            wrapper = (...args) => {
              const members = built
              if (members === undefined || known.has(key)) return call(key, args, undefined)
              const result: unknown = (members[key] as (...args: Array<unknown>) => unknown).apply(members, [...args])
              return Effect.isEffect(result) ? call(key, args, result as Effect.Effect<unknown, unknown>) : result
            }
            wrappers.set(key, wrapper)
          }
          return wrapper
        },
        has: (_, key) => typeof key === "string" && (known.has(key) || (built !== undefined && key in built))
      })
      return proxy as unknown as S
    })
  ) as unknown as Layer.Layer<I, never, ServiceJournal | Exclude<R, Scope.Scope>>

/**
 * A service that replays the journal's steps and records what they miss. A
 * call an unclaimed step records answers from it; a call none records goes
 * to the `live` service, built at the first miss, and its success or typed
 * failure is appended to the journal before the caller sees it.
 *
 * - The call's arguments, result and typed failure are encoded with the
 *   method's codecs in `schema`, else as JSON with tagged BigInt. A value
 *   neither encodes dies with {@link NotSerializable} and nothing is written.
 * - A call that holds a credential dies with {@link CredentialInRecording},
 *   by the same rules {@link record} applies, and nothing is written.
 * - A defect or an interruption is never recorded.
 *
 * @category layers
 * @since 0.0.16
 */
export const recordService = <I, S, E, R>(
  service: Context.Service<I, S>,
  options: { readonly live: Layer.Layer<I, E, R>; readonly schema?: ServiceSchema<S> | undefined }
): Layer.Layer<I, never, ServiceJournal | Exclude<R, Scope.Scope>> =>
  serviceLayer(service, service.key, options.schema as Codecs, options.live)

/**
 * A service that answers every call from the journal's steps and never
 * builds a live service. A call no unclaimed step records dies with
 * {@link UnrecordedServiceCall}, which names the nearest recorded step.
 * Each step is claimed once, in call order per request.
 *
 * @category layers
 * @since 0.0.16
 */
export const replayService = <I, S>(
  service: Context.Service<I, S>,
  options?: { readonly schema?: ServiceSchema<S> | undefined }
): Layer.Layer<I, never, ServiceJournal> =>
  serviceLayer(service, service.key, options?.schema as Codecs, undefined)

type TaskHandlerOf<T> = T extends Durable.Task<string, infer P, infer A, infer F>
  ? Durable.TaskHandler<Schema.Struct.Type<P>, A["Type"], F["Type"]>
  : never

const taskCodecs = (task: Durable.Task<string, Schema.Struct.Fields, Schema.Top, Schema.Top>): Codecs => ({
  run: {
    args: Schema.Tuple([Schema.Struct(task.options.payload)]),
    success: task.options.success ?? Schema.Void,
    failure: task.options.error
  }
})

/**
 * {@link recordService} for a `Durable.task`: its `Handler` service, with the
 * task's payload, success and error schemas as the codecs. Steps are keyed
 * `task:<key>.run@...`.
 *
 * @category layers
 * @since 0.0.16
 */
export const recordTask = <T extends Durable.Task<string, Schema.Struct.Fields, Schema.Top, Schema.Top>, E, R>(
  task: T,
  options: { readonly live: Layer.Layer<TaskHandlerOf<T>, E, R> }
): Layer.Layer<TaskHandlerOf<T>, never, ServiceJournal | Exclude<R, Scope.Scope>> =>
  serviceLayer(
    task.Handler as unknown as Context.Service<TaskHandlerOf<T>, TaskHandlerOf<T>>,
    `task:${task.key}`,
    taskCodecs(task),
    options.live
  )

/**
 * {@link replayService} for a `Durable.task`: its `Handler` answers from the
 * journal's `task:<key>.run@...` steps and never runs the task's handler.
 *
 * @category layers
 * @since 0.0.16
 */
export const replayTask = <T extends Durable.Task<string, Schema.Struct.Fields, Schema.Top, Schema.Top>>(
  task: T
): Layer.Layer<TaskHandlerOf<T>, never, ServiceJournal> =>
  serviceLayer(
    task.Handler as unknown as Context.Service<TaskHandlerOf<T>, TaskHandlerOf<T>>,
    `task:${task.key}`,
    taskCodecs(task),
    undefined
  )
