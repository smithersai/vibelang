/**
 * A journaled `WorkflowEngine`. The fiber logic is Effect 4.1.1's
 * `WorkflowEngine.layerMemory` (MIT), unchanged where it could be. What
 * changes is where state lives: run rows, step results and resolved
 * deferreds go to a {@link Store}, so another engine over the same store,
 * after a crash or in a new process, resumes the run and serves every
 * finished step from the journal instead of running it again.
 *
 * @internal
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberMap from "effect/FiberMap"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import { Workflow, WorkflowEngine } from "effect/workflow"
import type { Activity } from "effect/workflow"
import { canonicalJson, refuseRedacted, sha256, sortCollections } from "./canonical.js"
import { isTerminal, type JournalEntry, type NewEvent, type RunRow, type RunStatus, type Store } from "./durableStore.js"
import { StepScope } from "./modelStepScope.js"

const WorkflowInstance = WorkflowEngine.WorkflowInstance
type Instance = WorkflowEngine.WorkflowInstance["Service"]

/** Activity and deferred exits as stored: values already encoded by their schemas. */
const ExitJson = Schema.toCodecJson(Schema.Exit(Schema.Unknown, Schema.Unknown, Schema.Defect()))
const toJsonExit = Exit.map((value: unknown) => value ?? null)
export const encodeExit = (exit: Exit.Exit<unknown, unknown>): unknown => Schema.encodeSync(ExitJson)(toJsonExit(exit))
export const decodeExit = (json: unknown): Exit.Exit<unknown, unknown> => Schema.decodeUnknownSync(ExitJson)(json)

const resultCodec = (workflow: Workflow.Any) =>
  Schema.toCodecJson(Workflow.Result({ success: workflow.successSchema, error: workflow.errorSchema })) as unknown as Schema.Codec<
    Workflow.Result<unknown, unknown>,
    unknown
  >
const payloadCodec = (workflow: Workflow.Any) =>
  Schema.toCodecJson(workflow.payloadSchema) as unknown as Schema.Codec<object, unknown>

/** The payload as VIP-44 hashes it: sets and maps sorted, then encoded. */
export const encodePayload = (workflow: Workflow.Any, payload: object): unknown => {
  refuseRedacted(payload, `The payload of workflow ${workflow._tag}`)
  return Schema.encodeSync(payloadCodec(workflow))(sortCollections(payload))
}
export const decodePayload = (workflow: Workflow.Any, json: unknown): object => Schema.decodeUnknownSync(payloadCodec(workflow))(json)

const statusOf = (result: Workflow.Result<unknown, unknown>): RunStatus => {
  if (result._tag === "Suspended") return "suspended"
  if (Exit.isSuccess(result.exit)) return "succeeded"
  return Cause.hasInterruptsOnly(result.exit.cause) ? "interrupted" : "failed"
}

/**
 * A workflow's plan as a function of its payload, set by `Durable.workflow`'s
 * `plan` option. The engine journals the plan's digest when a run starts.
 */
export class PlanOf extends Context.Reference<((payload: never) => unknown) | undefined>("vibelang/experimental/Durable/PlanOf", {
  defaultValue: () => undefined
}) {}

/** A resume whose workflow now builds a different plan than the run recorded. */
export class PlanChanged extends Data.TaggedError("PlanChanged")<{
  readonly run: string
  readonly recorded: string | null
  readonly current: string | null
}> {
  override get message() {
    return `plan_changed: run ${this.run} recorded plan ${this.recorded ?? "none"}, and the workflow now builds ${this.current ?? "none"}`
  }
}

/** The digest of the plan `workflow` builds for `payload`, or null when it declares none. */
export const planDigest = (workflow: Workflow.Any, payload: object): Effect.Effect<string | null> => {
  const plan = Context.get(workflow.annotations, PlanOf)
  return plan === undefined ? Effect.succeed(null) : sha256(canonicalJson((plan as (p: unknown) => unknown)(payload)))
}

/** The step annotations the journal records with `StepStarted`. */
export class StepInfo extends Context.Reference<Record<string, unknown>>("vibelang/experimental/Durable/StepInfo", {
  defaultValue: () => ({})
}) {}

type ResumeMode = "explicit" | "automatic"

interface Execution {
  payload: object
  readonly workflow: Workflow.Any
  readonly execute: (payload: object, executionId: string) => Effect.Effect<unknown, unknown, WorkflowEngine.WorkflowInstance | WorkflowEngine.WorkflowEngine>
  instance: Instance
  interrupted: boolean
  interruptedUnsafe: boolean
  resumeRequested: ResumeMode | undefined
  fiber: Fiber.Fiber<Workflow.Result<unknown, unknown>, unknown> | undefined
  readonly done: Deferred.Deferred<void>
  readonly scope: Scope.Closeable
  readonly parent: string | undefined
  fence: number
  /** `name/attempt` to the encoded exit of every finished step. */
  readonly steps: Map<string, unknown>
  /** Deferred name to its encoded exit. */
  readonly deferreds: Map<string, unknown>
  /** Durable clock name to the time it wakes, in epoch milliseconds. */
  readonly clocks: Map<string, number>
  /** Serializes resumes, which read the store before they start the body. */
  readonly lock: Semaphore.Semaphore
}

interface Registered {
  readonly workflow: Workflow.Any
  readonly execute: (payload: object, executionId: string) => Effect.Effect<unknown, unknown, WorkflowEngine.WorkflowInstance | WorkflowEngine.WorkflowEngine>
  readonly scope: Scope.Scope
}

/** What the rest of `Experimental.Durable` needs from a running engine. */
export interface EngineInternals {
  readonly store: Store
  readonly owner: string
  readonly executionCount: () => number
  /** True while this engine is driving the run. */
  readonly isLive: (run: string) => boolean
  /** Forgets a run that is not live, and its clocks, so the next execute reloads it from the store. */
  readonly evict: (run: string) => Effect.Effect<void>
  readonly workflow: (tag: string) => Workflow.Any | undefined
}

const isUnwakeable = (result: Workflow.Result<unknown, unknown>, mode: ResumeMode) =>
  result._tag === "Complete" || (mode === "automatic" && result.failed === true)

const indexEntries = (
  entries: ReadonlyArray<JournalEntry>,
  steps: Map<string, unknown>,
  deferreds: Map<string, unknown>,
  clocks: Map<string, number>
) => {
  for (const entry of entries) {
    const payload = entry.payload as Record<string, unknown>
    if (entry.eventType === "StepCompleted") {
      const key = typeof payload.stepKey === "string" ? payload.stepKey : (payload.step as string)
      steps.set(`${key}/${payload.attempt}`, payload.exit)
    }
    else if (entry.eventType === "DeferredDone" && !deferreds.has(payload.name as string)) deferreds.set(payload.name as string, payload.exit)
    else if (entry.eventType === "ClockScheduled" && !clocks.has(payload.name as string)) clocks.set(payload.name as string, payload.wakeAt as number)
  }
}

// The store the engine works through. A store that cannot be changed in
// place (a frozen one) is copied into an object the engine owns, so a layer
// that orders the engine's writes (`Logger.journal`) changes the engine's
// object and never the caller's. The copy holds every operation the store
// answers, its own and its prototypes', each called on the store itself: a
// class's methods read private fields that only the store has.
const owned = (supplied: Store): Store => {
  if (Object.isExtensible(supplied)) return supplied
  const copy: Store = Object.create(null)
  for (let from: object | null = supplied; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from)) {
    for (const key of Reflect.ownKeys(from)) {
      if (key === "constructor" || Object.hasOwn(copy, key)) continue
      const descriptor = Object.getOwnPropertyDescriptor(from, key)!
      if (!("value" in descriptor)) {
        Object.defineProperty(copy, key, {
          get: () => Reflect.get(supplied, key, supplied),
          enumerable: descriptor.enumerable ?? false,
          configurable: true
        })
        continue
      }
      const value: unknown = descriptor.value
      Object.defineProperty(copy, key, {
        value: typeof value === "function" ? value.bind(supplied) : value,
        writable: true,
        enumerable: true,
        configurable: true
      })
    }
  }
  return copy
}

export const make = (supplied: Store) =>
  Effect.gen(function*() {
    const store = owned(supplied)
    const scope = yield* Effect.scope
    const owner = globalThis.crypto.randomUUID()
    const workflows = new Map<string, Registered>()
    const executions = new Map<string, Execution>()
    const deferredState = WorkflowEngine.makeDeferredState()
    const loading = Semaphore.makeUnsafe(1)
    const clocks = yield* FiberMap.make<string>()
    const now = Clock.currentTimeMillis

    const commit = (state: Execution, run: string, events: ReadonlyArray<NewEvent>, update?: { status: RunStatus; result?: unknown }) =>
      Effect.flatMap(now, (at) =>
        store.commit(run, { fence: state.fence, events, status: update?.status, result: update?.result }, at)
      ).pipe(Effect.orDie)

    const persistResult = (state: Execution, run: string, result: Workflow.Result<unknown, unknown>) => {
      const status = statusOf(result)
      if (result._tag === "Suspended") return commit(state, run, [{ eventType: "RunSuspended", payload: {} }], { status })
      refuseRedacted(result.exit, `The result of workflow ${state.workflow._tag}`)
      const encoded = Schema.encodeSync(resultCodec(state.workflow))(result)
      return commit(state, run, [{ eventType: "RunCompleted", payload: { status, result: encoded } }], { status, result: encoded })
    }

    const resume = (executionId: string, mode: ResumeMode): Effect.Effect<void> =>
      Effect.suspend(() => {
        const state = executions.get(executionId)
        // Two resumes must not both start the body: the store read below
        // yields, so each run's resumes take turns.
        return state ? state.lock.withPermits(1)(resumeLocked(state, executionId, mode)) : Effect.void
      })

    const resumeLocked: (state: Execution, executionId: string, mode: ResumeMode) => Effect.Effect<void> = Effect.fnUntraced(function*(
      state: Execution,
      executionId: string,
      mode: ResumeMode
    ) {
      const exit = state.fiber?.pollUnsafe()
      if (exit && exit._tag === "Success" && isUnwakeable(exit.value, mode)) {
        return
      } else if (state.fiber && !exit) {
        const requested = state.resumeRequested
        state.resumeRequested = mode === "explicit" ? mode : requested ?? mode
        if (requested === undefined) {
          yield* Fiber.await(state.fiber).pipe(
            Effect.flatMap(() => {
              const next = state.resumeRequested!
              state.resumeRequested = undefined
              return resume(executionId, next)
            }),
            Effect.forkIn(scope)
          )
        }
        return
      }
      // A signal written by another process is in the journal, not in memory.
      indexEntries(yield* store.entries(executionId), state.steps, state.deferreds, state.clocks)
      const entry = workflows.get(state.workflow._tag)!
      const instance = WorkflowInstance.initial(state.workflow, executionId, { scope: Scope.forkUnsafe(state.scope) })
      state.instance = instance
      state.fiber = (yield* state.execute(state.payload, executionId).pipe(
        Effect.onExit((exit) => {
          if (
            !state.interrupted ||
            (!state.interruptedUnsafe && !instance.suspended && !instance.abandoned &&
              !(Context.get(instance.workflow.annotations, Workflow.SuspendOnFailure) && Exit.isFailure(exit)))
          ) {
            return Effect.void
          }
          instance.interrupted = true
          instance.suspended = false
          return Effect.withFiber((fiber) => Effect.interruptible(Fiber.interrupt(fiber)))
        }),
        Workflow.intoResult,
        Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
        (effect) => deferredState.trackRun(instance, effect),
        Effect.tap((result) => persistResult(state, executionId, result)),
        Effect.tap((result) => {
          if (!state.parent || result._tag !== "Complete") return Effect.void
          return Effect.forkIn(resume(state.parent, "automatic"), scope)
        }),
        Effect.onExit((exit) => {
          if (Exit.isSuccess(exit) && exit.value._tag === "Suspended") return Effect.void
          return Effect.andThen(
            Scope.close(state.scope, Exit.void),
            Exit.isSuccess(exit) && exit.value._tag === "Complete"
              ? Effect.andThen(forget(executionId, state), Deferred.succeed(state.done, void 0))
              : Effect.void
          )
        }),
        Effect.forkIn(entry.scope)
      )) as Fiber.Fiber<Workflow.Result<unknown, unknown>, unknown>
    })

    /** Builds this engine's state for a run, creating the stored run if it is new. */
    const load = (entry: Registered, executionId: string, payload: object | undefined, parent: string | undefined, row: RunRow | undefined) =>
      Effect.gen(function*() {
        const at = yield* now
        if (row === undefined) {
          if (payload === undefined) return undefined
          row = yield* store.open({ run: executionId, workflow: entry.workflow._tag, payload: encodePayload(entry.workflow, payload), parent, at })
        }
        const entries = yield* store.entries(executionId)
        // The body sees the stored snapshot, so the hash covers exactly what it reads.
        const snapshot = decodePayload(entry.workflow, row.payload)
        // A changed plan is refused, not rerun: a run records its plan's digest
        // before its first step, and a resume must build the same one. The
        // check comes before the claim, so a refused engine takes nothing.
        const current = yield* planDigest(entry.workflow, snapshot)
        const recorded = entries.find((entry) => entry.eventType === "PlanRecorded")
        const started = entries.some((entry) => entry.eventType === "StepStarted")
        const record = recorded === undefined && !started && current !== null
        if (recorded !== undefined || started) {
          const digest = recorded === undefined ? null : (recorded.payload as { readonly digest: string }).digest
          if (digest !== current) return yield* Effect.die(new PlanChanged({ run: executionId, recorded: digest, current }))
        }
        const fence = yield* Effect.orDie(store.claim(executionId, owner, at))
        if (record) {
          yield* Effect.orDie(store.commit(executionId, { fence, events: [{ eventType: "PlanRecorded", payload: { digest: current } }] }, at))
        }
        const steps = new Map<string, unknown>()
        const deferreds = new Map<string, unknown>()
        const clocks = new Map<string, number>()
        indexEntries(entries, steps, deferreds, clocks)
        const state: Execution = {
          payload: snapshot,
          workflow: entry.workflow,
          execute: entry.execute,
          instance: WorkflowInstance.initial(entry.workflow, executionId),
          interrupted: false,
          interruptedUnsafe: false,
          resumeRequested: undefined,
          fiber: undefined,
          done: Deferred.makeUnsafe(),
          scope: Scope.makeUnsafe(),
          parent: row.parent,
          fence,
          steps,
          deferreds,
          clocks,
          lock: Semaphore.makeUnsafe(1)
        }
        executions.set(executionId, state)
        return state
      })

    const isLive = (state: Execution) => state.fiber !== undefined && state.fiber.pollUnsafe() === undefined

    /**
     * This engine's state for a run, unless another engine claimed the run
     * since: then the state is stale, and it is dropped so the run reloads.
     */
    const current = (executionId: string) =>
      Effect.gen(function*() {
        const known = executions.get(executionId)
        if (!known || isLive(known)) return known
        const row = yield* store.get(executionId)
        if (Option.isSome(row) && row.value.fence === known.fence) return known
        yield* forget(executionId, known)
        return undefined
      })

    const forget = (executionId: string, state: Execution) =>
      Effect.gen(function*() {
        if (executions.get(executionId) !== state) return
        for (const name of state.clocks.keys()) yield* FiberMap.remove(clocks, `${executionId}/${name}`)
        if (executions.get(executionId) === state) executions.delete(executionId)
      })

    /** This engine's state for a stored, unfinished run, loading it when needed. */
    const ensure = (executionId: string) =>
      loading.withPermits(1)(Effect.gen(function*() {
        const known = yield* current(executionId)
        if (known) return known
        const row = yield* store.get(executionId)
        if (Option.isNone(row) || isTerminal(row.value.status)) return undefined
        const entry = workflows.get(row.value.workflow)
        if (!entry) return undefined
        const state = yield* load(entry, executionId, undefined, undefined, row.value)
        return state
      }))

    const base: WorkflowEngine.WorkflowEngine["Service"] = WorkflowEngine.makeUnsafe({
      register: Effect.fnUntraced(function*(workflow, execute) {
        workflows.set(workflow._tag, { workflow, execute: execute as Registered["execute"], scope: yield* Effect.scope })
      }),
      execute: Effect.fnUntraced(function*(workflow, options) {
        const entry = workflows.get(workflow._tag)
        if (!entry) {
          return yield* Effect.die(`Workflow ${workflow._tag} is not registered`)
        }
        const started = yield* loading.withPermits(1)(Effect.gen(function*() {
          const known = yield* current(options.executionId)
          if (known) return { state: known, stored: undefined }
          const row = yield* store.get(options.executionId)
          if (Option.isSome(row) && isTerminal(row.value.status)) return { state: undefined, stored: row.value }
          const state = yield* load(
            entry,
            options.executionId,
            options.payload,
            options.detached ? undefined : options.parent?.executionId,
            Option.getOrUndefined(row)
          )
          yield* resume(options.executionId, "explicit")
          return { state, stored: undefined }
        }))
        if (started.stored) {
          // A finished run is joined: its recorded result, and nothing runs.
          if (options.discard) return undefined as never
          return Schema.decodeUnknownSync(resultCodec(workflow))(started.stored.result) as never
        }
        const state = started.state!
        if (options.discard) return undefined as never
        const instance = state.instance
        const exit = yield* Fiber.await(state.fiber!)
        if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) && instance.suspended) {
          return new Workflow.Suspended({}) as never
        }
        return yield* (exit as Exit.Exit<never, never>)
      }),
      awaitComplete: (_workflow, executionId) =>
        Effect.suspend(() => {
          const state = executions.get(executionId)
          return state ? Deferred.await(state.done) : Effect.flatMap(store.get(executionId), (row) =>
            Option.isSome(row) && isTerminal(row.value.status) ? Effect.void : Effect.never
          )
        }),
      interrupt: Effect.fnUntraced(function*(_workflow, executionId) {
        const state = yield* ensure(executionId)
        if (!state) return
        state.interrupted = true
        yield* resume(executionId, "explicit")
      }),
      interruptUnsafe: Effect.fnUntraced(function*(_workflow, executionId) {
        const state = yield* ensure(executionId)
        if (!state) return
        state.interrupted = true
        state.interruptedUnsafe = true
        if (state.fiber) {
          yield* Fiber.interrupt(state.fiber)
        }
        yield* resume(executionId, "explicit")
      }),
      resume: (_workflow, executionId) =>
        Effect.flatMap(ensure(executionId), (state) => state ? resume(executionId, "explicit") : Effect.void),
      activityExecute: Effect.fnUntraced(function*(activity: Activity.Any, attempt: number) {
        const instance = yield* WorkflowInstance
        const state = executions.get(instance.executionId)
        if (!state) return yield* Effect.die(`Run ${instance.executionId} is not loaded`)
        const info = yield* StepInfo
        const stepKey = typeof info.stepKey === "string" ? info.stepKey : activity.name
        const stepId = `${stepKey}/${attempt}`
        const recorded = state.steps.get(stepId)
        if (recorded !== undefined) {
          return new Workflow.Complete({ exit: decodeExit(recorded) })
        }
        // A pending interrupt replays only to rebuild compensations, so it must
        // not run new activities. Finalizers run once `interrupted` is set.
        if (state.interrupted && !instance.interrupted) {
          return new Workflow.Suspended({})
        }
        const startedPayload: Record<string, unknown> = { ...info, step: activity.name, attempt }
        delete startedPayload.stepKey
        yield* commit(state, instance.executionId, [{ eventType: "StepStarted", payload: startedPayload }])
        const activityInstance = WorkflowInstance.initial(instance.workflow, instance.executionId)
        activityInstance.interrupted = instance.interrupted
        return yield* activity.executeEncoded.pipe(
          // Step metadata belongs to this activity. Nested calls get their own
          // journal key, scoped to this occurrence and retry attempt.
          Effect.provideService(StepInfo, {}),
          Effect.provideService(StepScope, stepId),
          Workflow.intoResult,
          Effect.provideService(WorkflowInstance, activityInstance),
          Effect.tap((result) => {
            if (result._tag !== "Complete") return Effect.void
            const exit = encodeExit(result.exit)
            const completedPayload = typeof info.stepKey === "string"
              ? { step: activity.name, stepKey: info.stepKey, attempt, exit }
              : { step: activity.name, attempt, exit }
            // The event and the step's state commit together.
            return Effect.andThen(
              commit(state, instance.executionId, [{ eventType: "StepCompleted", payload: completedPayload }]),
              Effect.sync(() => void state.steps.set(stepId, exit))
            )
          })
        )
      }),
      poll: (workflow, executionId) =>
        Effect.suspend(() => {
          const state = executions.get(executionId)
          if (state) {
            const exit = state.fiber?.pollUnsafe()
            if (!exit) return Effect.succeedNone
            return exit._tag === "Success" ? Effect.succeedSome(exit.value) : Effect.die(exit.cause)
          }
          return Effect.map(store.get(executionId), (row) => {
            if (Option.isNone(row)) return Option.none()
            if (row.value.status === "suspended") return Option.some(new Workflow.Suspended({}) as Workflow.Result<unknown, unknown>)
            if (!isTerminal(row.value.status)) return Option.none()
            return Option.some(Schema.decodeUnknownSync(resultCodec(workflow))(row.value.result))
          })
        }),
      deferredResult: Effect.fnUntraced(function*(deferred) {
        const instance = yield* WorkflowInstance
        const json = executions.get(instance.executionId)?.deferreds.get(deferred.name)
        return json === undefined ? Option.none() : Option.some(decodeExit(json))
      }),
      deferredDone: (options) =>
        Effect.gen(function*() {
          const state = executions.get(options.executionId)
          if (state?.deferreds.has(options.deferredName)) return
          const exit = encodeExit(options.exit)
          // A signal is not the owner's write, so it is appended unfenced.
          yield* Effect.orDie(Effect.flatMap(now, (at) =>
            store.append(options.executionId, [{ eventType: "DeferredDone", payload: { name: options.deferredName, exit } }], at)
          ))
          // A concurrent signal may have won; the journal keeps the first.
          if (!state || state.deferreds.has(options.deferredName)) return
          state.deferreds.set(options.deferredName, exit)
          const wake = Effect.andThen(
            deferredState.deferredDone(options.executionId, options.deferredName),
            resume(options.executionId, "automatic")
          )
          const current = yield* Effect.serviceOption(WorkflowInstance)
          if (Option.isSome(current) && current.value.executionId === options.executionId) {
            yield* Effect.forkIn(wake, scope)
          } else {
            yield* wake
          }
        }),
      // A clock's wake time is journaled once, so a run resumed after a
      // crash waits only for what is left of it.
      scheduleClock: (workflow, options) =>
        Effect.gen(function*() {
          const state = executions.get(options.executionId)
          const at = yield* now
          let wakeAt = state?.clocks.get(options.clock.name)
          if (wakeAt === undefined) {
            wakeAt = at + Duration.toMillis(options.clock.duration)
            if (state) {
              yield* commit(state, options.executionId, [{ eventType: "ClockScheduled", payload: { name: options.clock.name, wakeAt } }])
              state.clocks.set(options.clock.name, wakeAt)
            }
          }
          yield* engine.deferredDone(options.clock.deferred, {
            workflowName: workflow._tag,
            executionId: options.executionId,
            deferredName: options.clock.deferred.name,
            exit: Exit.void
          }).pipe(
            Effect.delay(Math.max(0, wakeAt - at)),
            FiberMap.run(clocks, `${options.executionId}/${options.clock.name}`, { onlyIfMissing: true })
          )
        })
    } as WorkflowEngine.Encoded)

    // Effect encodes a deferred's exit before the engine sees it, and its JSON
    // codec writes a Redacted secret as plain text, so refuse one first.
    const engine: WorkflowEngine.WorkflowEngine["Service"] = {
      ...base,
      deferredDone: (deferred, options) =>
        Effect.andThen(
          Effect.sync(() => refuseRedacted(options.exit, `The result of deferred ${options.deferredName}`)),
          base.deferredDone(deferred, options)
        )
    }

    const internals: EngineInternals = {
      store,
      owner,
      executionCount: () => executions.size,
      isLive: (run) => {
        const state = executions.get(run)
        return state !== undefined && state.fiber !== undefined && state.fiber.pollUnsafe() === undefined
      },
      evict: (run) =>
        Effect.suspend(() => {
          const state = executions.get(run)
          return state && !isLive(state) ? forget(run, state) : Effect.void
        }),
      workflow: (tag) => workflows.get(tag)?.workflow
    }
    return { engine, internals } as const
  })
