/** The bridge is linked without loading Effect. Interop callers supply its namespace. */
export type BridgeCauseReason =
  | { readonly _tag: "Fail"; readonly error: unknown }
  | { readonly _tag: "Die"; readonly defect: unknown }
  | { readonly _tag: "Interrupt"; readonly fiberId: number };

export type BridgeExit<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: { readonly reasons: readonly BridgeCauseReason[] } };

export interface BridgeCancelToken {
  readonly id: number;
  readonly parent: BridgeCancelToken | null;
  cancelled: number;
  interruptorId: number;
  cancel(byFiberId: number): void;
  isCancelled(): boolean;
  child(fiberId: number): BridgeCancelToken;
  onCancel?(listener: (byFiberId: number) => void): () => void;
}

interface BridgeErrorState {
  readonly failed: number;
  readonly errTag: number;
  readonly errObj: unknown;
  readonly defects: readonly BridgeCauseReason[];
}

export interface BridgeScope {
  mark(): number;
  push(finalizer: (exit: BridgeExit<unknown>) => void | Promise<void>): void;
  closeTo(rt: BridgeEffectRT, mark: number, exit: BridgeExit<unknown>): void | Promise<void>;
}

export interface BridgeEffectRT extends BridgeErrorState {
  readonly fiberId: number;
  failed: number;
  errTag: number;
  errObj: unknown;
  defects: BridgeCauseReason[];
  uninterruptible: number;
  syncDepth: number;
  readonly token: BridgeCancelToken;
  readonly scopes: BridgeScope;
  fail(tag: number, err: unknown): void;
  die(defect: unknown): void;
  interrupt(byFiberId: number): void;
  clear(): void;
  saveError(): BridgeErrorState;
  restoreError(saved: BridgeErrorState): void;
  mergeFailure(other: BridgeErrorState): void;
  isInterruptPending(): boolean;
  toExit<A>(value: A): BridgeExit<A>;
}

export type BridgeServices = Readonly<Record<string, unknown>>;
type RuntimeFactory<RT extends BridgeEffectRT = BridgeEffectRT> = (services: BridgeServices) => RT;
type ForeignReason = Exclude<BridgeCauseReason, { _tag: "Interrupt" }>
  | { readonly _tag: "Interrupt"; readonly fiberId: number | undefined };
type ForeignCause = { readonly reasons: readonly ForeignReason[] };
type ForeignExit =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly cause: ForeignCause };

interface ForeignContext {
  readonly mapUnsafe: ReadonlyMap<string, unknown>;
}

// Registration accepts the concrete Effect library's resume function. Only
// values made by that same library are passed to it below.
type ForeignResume = { resume(effect: unknown): void }["resume"];

interface ForeignEffectAPI {
  isEffect(value: unknown): boolean;
  runSyncExit(effect: unknown): ForeignExit;
  runPromiseExit(effect: unknown, options?: { readonly signal?: AbortSignal }): Promise<ForeignExit>;
  provideContext(effect: unknown, context: ForeignContext): unknown;
  withFiber(body: (fiber: { readonly id: number; readonly context: ForeignContext }) => unknown): unknown;
  callback(register: (resume: ForeignResume, signal: AbortSignal) => unknown): unknown;
  succeed(value: unknown): unknown;
  fail(error: unknown): unknown;
  die(defect: unknown): unknown;
  failCause(cause: ForeignCause): unknown;
  readonly interrupt: unknown;
}

interface ForeignEffectNamespaces {
  readonly Effect: ForeignEffectAPI;
  readonly Context?: {
    isContext(value: unknown): value is ForeignContext;
    makeUnsafe(services: ReadonlyMap<string, unknown>): ForeignContext;
  };
  readonly Cause?: {
    fromReasons(reasons: readonly ForeignReason[]): ForeignCause;
    makeFailReason(error: unknown): ForeignReason;
    makeDieReason(defect: unknown): ForeignReason;
    makeInterruptReason(fiberId: number): ForeignReason;
  };
  readonly Exit?: {
    succeed(value: unknown): ForeignExit;
    failCause(cause: ForeignCause): ForeignExit;
  };
  readonly Layer?: {
    buildWithScope(layer: unknown, scope: unknown): unknown;
  };
  readonly Scope?: {
    makeUnsafe(strategy: "sequential"): unknown;
    close(scope: unknown, exit: ForeignExit): unknown;
  };
}

/** Register the package namespace to construct Contexts, compound Causes and scoped Layers. */
export type ForeignEffectModule = ForeignEffectAPI | ForeignEffectNamespaces;

export interface EffectBridgeOptions {
  /** Resolved once on first use. Synchronous ABI entry points need the namespace immediately. */
  readonly loadEffectModule?: () => ForeignEffectModule;
  /** Maps a foreign error to its compiler-assigned tag. Defaults to its numeric $tag or the runtime's untagged sentinel. */
  readonly tagMapper?: (error: unknown) => number | undefined;
  /** Supplies the runtime when the emitter uses the frozen toEffect4 ABI. */
  readonly rtFactory?: RuntimeFactory;
}

interface ColdEffect<A, Env> {
  readonly _tag: "$ColdEffect";
  run(rt: BridgeEffectRT, env: Env): A | Promise<A>;
}

const cancellationPollMs = 4;
const untaggedError = 0x7fffffff; // Mirrors $ERR_TAG_UNTAGGED in the runtime.

function canInterrupt(rt: BridgeEffectRT): boolean {
  return rt.uninterruptible === 0 && rt.isInterruptPending();
}

function interruptor(rt: BridgeEffectRT): number {
  for (let token: BridgeCancelToken | null = rt.token; token !== null; token = token.parent) {
    if (token.cancelled !== 0) return token.interruptorId;
  }
  return rt.fiberId;
}

function appendFailure(rt: BridgeEffectRT, record: () => void): void {
  if (rt.failed === 0 && rt.defects.length === 0) {
    record();
    return;
  }

  const previous = rt.saveError();
  rt.clear();
  try {
    record();
  } catch (error) {
    rt.restoreError(previous);
    throw error;
  }
  rt.mergeFailure(previous);
}

function foreignCause(cause: NonNullable<ForeignEffectNamespaces["Cause"]>, reasons: readonly BridgeCauseReason[]): ForeignCause {
  return cause.fromReasons(reasons.map(reason => {
    switch (reason._tag) {
      case "Fail": return cause.makeFailReason(reason.error);
      case "Die": return cause.makeDieReason(reason.defect);
      case "Interrupt": return cause.makeInterruptReason(reason.fiberId);
    }
  }));
}

function isPromiseLike<A>(value: A | Promise<A>): value is Promise<A> {
  return (typeof value === "object" && value !== null || typeof value === "function")
    && "then" in value && typeof value.then === "function";
}

function runAot<A, RT extends BridgeEffectRT>(rt: RT, body: (rt: RT) => A | Promise<A>) {
  const mark = rt.scopes.mark();
  const currentExit = (value: A | undefined): BridgeExit<A | undefined> => {
    const exit = rt.toExit(value);
    if (canInterrupt(rt) && !(exit._tag === "Failure" &&
        exit.cause.reasons.some(reason => reason._tag === "Interrupt"))) {
      appendFailure(rt, () => rt.interrupt(interruptor(rt)));
      return rt.toExit(value);
    }
    return exit;
  };
  const close = (value: A | undefined) => {
    if (rt.scopes.mark() === mark) return currentExit(value);
    const failedCleanup = (defect: unknown) => {
      appendFailure(rt, () => rt.die(defect));
      return currentExit(value);
    };
    try {
      const closed = rt.scopes.closeTo(rt, mark, currentExit(value));
      return closed === undefined ? currentExit(value) : closed.then(() => currentExit(value), failedCleanup);
    } catch (defect) {
      return failedCleanup(defect);
    }
  };
  const failedBody = (defect: unknown) => {
    appendFailure(rt, () => rt.die(defect));
    return close(undefined);
  };

  if (canInterrupt(rt)) return close(undefined);
  try {
    const value = body(rt);
    return isPromiseLike(value) ? Promise.resolve(value).then(close, failedBody) : close(value);
  } catch (defect) {
    return failedBody(defect);
  }
}

export class EffectBridge {
  private module?: ForeignEffectNamespaces;

  constructor(private options: EffectBridgeOptions = {}) {}

  registerEffectModule(mod: ForeignEffectModule, options?: EffectBridgeOptions): void {
    this.module = "Effect" in mod ? mod : { Effect: mod };
    if (options !== undefined) this.options = options;
  }

  isForeignEffect(value: unknown): boolean {
    return this.module?.Effect.isEffect(value) ??
      ((typeof value === "object" && value !== null || typeof value === "function") && "~effect/Effect" in value);
  }

  runForeignSync<A>(rt: BridgeEffectRT, effect: unknown, services?: BridgeServices | ForeignContext): A {
    const mod = this.requireModule();
    const cancelled = this.pendingExit(rt);
    const exit = cancelled ?? mod.Effect.runSyncExit(this.provide(mod, effect, services));
    return this.readExit<A>(rt, exit);
  }

  async runForeignAsync<A>(rt: BridgeEffectRT, effect: unknown, services?: BridgeServices | ForeignContext): Promise<A> {
    const mod = this.requireModule();
    return this.readExit<A>(rt, await this.runAsyncExit(mod, rt, effect, services));
  }

  /** Returns a cold Effect that passes its current services to a fresh AOT runtime. */
  toForeignEffect<A, RT extends BridgeEffectRT = BridgeEffectRT>(
    body: (rt: RT) => A | Promise<A>,
    rtFactory: RuntimeFactory<RT>,
    services?: BridgeServices,
  ): unknown {
    const mod = this.requireModule();
    return mod.Effect.withFiber(fiber => mod.Effect.callback((resume, signal) => {
      const rt = rtFactory({ ...Object.fromEntries(fiber.context.mapUnsafe), ...services });
      const cancel = () => rt.token.cancel(fiber.id);
      signal.addEventListener("abort", cancel, { once: true });
      const result = runAot(rt, body);
      const complete = (exit: BridgeExit<A | undefined>) => {
        signal.removeEventListener("abort", cancel);
        if (!signal.aborted) resume(this.writeExit(mod, exit));
        return exit;
      };
      if (!isPromiseLike(result)) {
        complete(result);
        return;
      }
      const completion = result.then(complete, defect => complete({ _tag: "Failure", cause: {
        reasons: [{ _tag: "Die", defect }],
      } }));

      // Effect aborts the signal before running this cleanup. Wait for the AOT
      // scopes to finish before the foreign fiber reports interruption.
      return mod.Effect.callback(done => {
        void completion.then(exit => {
          const reasons = exit._tag === "Failure" ? exit.cause.reasons.filter(reason => reason._tag !== "Interrupt") : [];
          done(reasons.length === 0
            ? mod.Effect.succeed(undefined)
            : this.writeExit(mod, { _tag: "Failure", cause: { reasons } }));
        }, defect => done(mod.Effect.die(defect)));
      });
    }));
  }

  bridgeServiceMap(services: BridgeServices): ForeignContext {
    const { Context } = this.requireModule();
    if (!Context) throw new Error("Register the Effect package namespace to bridge services");
    return Context.makeUnsafe(new Map(Object.entries(services)));
  }

  /** Builds into a dedicated Effect scope owned by the caller's current AOT scope. */
  async buildForeignLayer(
    layer: unknown,
    rt: BridgeEffectRT,
    services?: BridgeServices | ForeignContext,
  ): Promise<BridgeServices> {
    const mod = this.requireModule();
    const { Cause, Exit, Layer, Scope } = mod;
    if (!Cause || !Exit || !Layer || !Scope) {
      throw new Error("Register the Effect package namespace to build a foreign Layer");
    }
    const scope = Scope.makeUnsafe("sequential");
    const built = await this.runAsyncExit(mod, rt, Layer.buildWithScope(layer, scope), services);
    if (built._tag === "Failure") {
      // pendingExit is structural, so make a native Exit before giving it to Scope.
      const cleaned = await mod.Effect.runPromiseExit(Scope.close(scope, Exit.failCause(foreignCause(
        Cause, this.readReasons(rt, built.cause),
      ))));
      const unavailable = this.readExit<BridgeServices>(rt, built);
      this.readExit(rt, cleaned);
      return unavailable;
    }

    rt.scopes.push(async exit => {
      const foreignExit = exit._tag === "Success"
        ? Exit.succeed(exit.value)
        : Exit.failCause(foreignCause(Cause, exit.cause.reasons));
      this.readExit(rt, await mod.Effect.runPromiseExit(Scope.close(scope, foreignExit)));
    });
    return Object.fromEntries((built.value as ForeignContext).mapUnsafe);
  }

  toEffect4<A, Env>(thunk: ColdEffect<A, Env>, env: Env): unknown {
    const factory = this.options.rtFactory;
    if (!factory) throw new Error("Configure an AOT runtime factory to use toEffect4");
    return this.toForeignEffect(rt => thunk.run(rt, env), factory);
  }

  fromEffect4<A>(rt: BridgeEffectRT, effect: unknown): Promise<A> {
    return this.runForeignAsync(rt, effect);
  }

  fromEffect4Sync<A>(rt: BridgeEffectRT, effect: unknown): A {
    return this.runForeignSync(rt, effect);
  }

  private requireModule(): ForeignEffectNamespaces {
    if (!this.module && this.options.loadEffectModule) this.registerEffectModule(this.options.loadEffectModule());
    if (!this.module) throw new Error("Register the Effect namespace before running foreign effects");
    return this.module;
  }

  private provide(mod: ForeignEffectNamespaces, effect: unknown, services?: BridgeServices | ForeignContext): unknown {
    if (services === undefined) return effect;
    if (mod.Context?.isContext(services)) return mod.Effect.provideContext(effect, services);
    const context = this.bridgeServiceMap(services as BridgeServices);
    return mod.Effect.provideContext(effect, context);
  }

  private pendingExit(rt: BridgeEffectRT): ForeignExit | undefined {
    if (!canInterrupt(rt)) return undefined;
    return { _tag: "Failure", cause: { reasons: [{ _tag: "Interrupt", fiberId: interruptor(rt) }] } };
  }

  private async runAsyncExit(
    mod: ForeignEffectNamespaces,
    rt: BridgeEffectRT,
    effect: unknown,
    services?: BridgeServices | ForeignContext,
  ): Promise<ForeignExit> {
    const cancelled = this.pendingExit(rt);
    if (cancelled) return cancelled;
    const controller = new AbortController();
    let abortedBy: number | undefined;
    const abort = (byFiberId: number) => {
      if (abortedBy !== undefined) return;
      abortedBy = byFiberId;
      clearInterval(poll);
      controller.abort();
    };
    // Poll for shared-worker cancellation and for delivery after an AOT mask.
    const poll = setInterval(() => {
      if (canInterrupt(rt)) abort(interruptor(rt));
    }, cancellationPollMs);
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = rt.token.onCancel?.(byFiberId => {
        if (rt.uninterruptible === 0) abort(byFiberId);
      });
      const exit = await mod.Effect.runPromiseExit(this.provide(mod, effect, services), { signal: controller.signal });
      if (abortedBy !== undefined && exit._tag === "Failure") {
        // Effect's AbortSignal runner records an anonymous interrupt.
        const byFiberId = abortedBy;
        return { _tag: "Failure", cause: { reasons: exit.cause.reasons.map(reason =>
          reason._tag === "Interrupt" && reason.fiberId === undefined ? { ...reason, fiberId: byFiberId } : reason,
        ) } };
      }
      return exit;
    } finally {
      clearInterval(poll);
      unsubscribe?.();
    }
  }

  private readReasons(rt: BridgeEffectRT, cause: ForeignCause): BridgeCauseReason[] {
    return cause.reasons.map(reason => reason._tag === "Interrupt"
      ? { _tag: "Interrupt", fiberId: reason.fiberId ?? rt.fiberId }
      : reason);
  }

  private readExit<A>(rt: BridgeEffectRT, exit: ForeignExit): A {
    if (exit._tag === "Success") return exit.value as A;
    if (exit.cause.reasons.length === 0) {
      appendFailure(rt, () => rt.die(new Error("Foreign Effect failed without a Cause reason")));
    }
    for (const reason of this.readReasons(rt, exit.cause)) {
      switch (reason._tag) {
        case "Fail": {
          const { error } = reason;
          const numericTag = typeof error === "object" && error !== null && "$tag" in error
            && typeof error.$tag === "number" ? error.$tag : untaggedError;
          const tag = this.options.tagMapper?.(error) ?? numericTag;
          appendFailure(rt, () => rt.fail(tag, error));
          break;
        }
        case "Die":
          appendFailure(rt, () => rt.die(reason.defect));
          break;
        case "Interrupt":
          appendFailure(rt, () => rt.interrupt(reason.fiberId));
          break;
      }
    }
    // Compiled callers inspect the runtime failure slots before using the value.
    return undefined as A;
  }

  private writeExit(mod: ForeignEffectNamespaces, exit: BridgeExit<unknown>): unknown {
    if (exit._tag === "Success") return mod.Effect.succeed(exit.value);
    const reasons = exit.cause.reasons;
    if (mod.Cause) return mod.Effect.failCause(foreignCause(mod.Cause, reasons));
    const [reason] = reasons;
    if (reason !== undefined && reasons.length === 1) {
      switch (reason._tag) {
        case "Fail": return mod.Effect.fail(reason.error);
        case "Die": return mod.Effect.die(reason.defect);
        case "Interrupt": return mod.Effect.interrupt;
      }
    }
    return mod.Effect.die(new Error("Register the Effect package namespace to bridge compound causes", {
      cause: exit.cause,
    }));
  }
}

export const $EffectBridge = new EffectBridge();
