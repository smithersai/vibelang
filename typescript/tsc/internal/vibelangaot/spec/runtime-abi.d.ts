/**
 * Frozen Runtime ABI Contract (v1) for VibeLang Effect-Aware AOT (`--target=bun`).
 *
 * Commits #2 (formal proofs), #3 (runtime implementation), #4 (EffectBridge),
 * #6 (full emitter), #7 (concurrency & multi-core workers), #8 (differential
 * fuzzer), #9 (E2E corpus), and #10 (perf gates) all code against this contract.
 */

export declare const $ABI_VERSION: 1;

/** SharedArrayBuffer control header indices (Int32Array[0..15], 64 bytes). */
export declare const $SAB_GEN: 0;
export declare const $SAB_NEXT: 1;
export declare const $SAB_TOTAL: 2;
export declare const $SAB_CANCEL: 3;
export declare const $SAB_DONE: 4;
export declare const $SAB_KERNEL: 5;
export declare const $SAB_READY: 6;
export declare const $SAB_ERR_FLAG: 7;
export declare const $SAB_ERR_TAG: 8;
export declare const $SAB_PAYLOAD_BYTES: 9;
export declare const $SAB_HEADER_BYTES: 64;

/** Maximum synchronous direct-style recursion depth before heap trampolining. */
export declare const $MAX_SYNC_DEPTH: 256;

export interface $TaggedError {
  readonly _tag: string;
  readonly $tag: number;
}

export type $CauseReason =
  | { readonly _tag: "Fail"; readonly error: unknown }
  | { readonly _tag: "Die"; readonly defect: unknown }
  | { readonly _tag: "Interrupt"; readonly fiberId: number };

export interface $Cause {
  readonly reasons: readonly $CauseReason[];
}

export type $Exit<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: $Cause };

export interface $CancelToken {
  readonly id: number;
  readonly parent: $CancelToken | null;
  cancelled: number;
  interruptorId: number;
  cancel(byFiberId: number): void;
  isCancelled(): boolean;
  child(fiberId: number): $CancelToken;
}

/**
 * Stack frame saved across nested catch / finalizer execution so inner errors
 * or cleanup steps NEVER clobber an outer failure or cause (Theorem 1).
 */
export interface $SavedErrorState {
  readonly failed: number;
  readonly errTag: number;
  readonly errObj: unknown;
  readonly defects: readonly $CauseReason[];
}

export type $Finalizer = (exit: $Exit<unknown>) => void | Promise<void>;

export interface $ScopeStack {
  mark(): number;
  push(finalizer: $Finalizer): void;
  /** Runs finalizers in strict LIFO order while uninterruptible, merging causes (Theorem 2). */
  closeTo(rt: $EffectRTContract, mark: number, exit: $Exit<unknown>): void | Promise<void>;
}

/** Per-fiber / per-thread execution context passed to SyncFail and Async functions. */
export interface $EffectRTContract {
  readonly fiberId: number;
  failed: number;
  errTag: number;
  errObj: unknown;
  defects: $CauseReason[];
  uninterruptible: number;
  syncDepth: number;
  readonly token: $CancelToken;
  readonly scopes: $ScopeStack;

  fail(tag: number, err: unknown): void;
  die(defect: unknown): void;
  interrupt(byFiberId: number): void;
  clear(): void;
  saveError(): $SavedErrorState;
  restoreError(saved: $SavedErrorState): void;
  mergeFailure(other: $SavedErrorState): void;
  isInterruptPending(): boolean;
  toExit<A>(value: A): $Exit<A>;
}

/** Lightweight structured-concurrency fiber with auto-supervision. */
export interface $FiberContract<A> {
  readonly id: number;
  readonly token: $CancelToken;
  join(callerRT: $EffectRTContract): Promise<A>;
  awaitExit(): Promise<$Exit<A>>;
  interrupt(byFiberId: number): Promise<void>;
  poll(): $Exit<A> | undefined;
}

/** Cold Effect thunk emitted when an `effect` value escapes without `try`. */
export interface $ColdEffect<A, Env = unknown> {
  readonly _tag: "$ColdEffect";
  run(rt: $EffectRTContract, env: Env): A | Promise<A>;
}

/** Bidirectional interop bridge between AOT cold thunks and foreign Effect 4. */
export interface $EffectBridgeContract {
  /** Convert a VibeLang AOT cold thunk into an Effect 4 Effect<A, E, R>. */
  toEffect4<A, Env>(thunk: $ColdEffect<A, Env>, env: Env): unknown;
  /** Execute a foreign Effect 4 value inside an AOT $EffectRT fiber, preserving Cause & interruption. */
  fromEffect4<A>(rt: $EffectRTContract, foreignEffect: unknown): Promise<A>;
  /** Synchronous fast-path execution for foreign Effect 4 values that do not suspend. */
  fromEffect4Sync<A>(rt: $EffectRTContract, foreignEffect: unknown): A;
}

/** Zero-copy SharedArrayBuffer struct codec for Sendable values. */
export interface $SABCodec {
  readonly view: DataView;
  readonly int32: Int32Array;
  readonly bytes: Uint8Array;
  writeInt32(offset: number, v: number): void;
  readInt32(offset: number): number;
  writeFloat64(offset: number, v: number): void;
  readFloat64(offset: number): number;
  writeBool(offset: number, v: boolean): void;
  readBool(offset: number): boolean;
  writeString(slotOffset: number, arenaCursor: number, s: string): number;
  readString(slotOffset: number): string;
}
