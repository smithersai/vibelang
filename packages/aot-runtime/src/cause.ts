// The Cause and Exit model of runtime ABI v1. `rt.ts` re-exports the public
// names; the classes and empty singletons are internal to the runtime.

import { $ERR_TAG_UNTAGGED } from "./abi.ts";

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

export class $CauseImpl implements $Cause {
  readonly reasons: readonly $CauseReason[];
  constructor(reasons: readonly $CauseReason[]) {
    this.reasons = reasons;
  }
}

export class $ExitSuccess<A> {
  readonly _tag = "Success" as const;
  readonly value: A;
  constructor(value: A) {
    this.value = value;
  }
}

export class $ExitFailure {
  readonly _tag = "Failure" as const;
  readonly cause: $Cause;
  constructor(cause: $Cause) {
    this.cause = cause;
  }
}

export const $EMPTY_REASONS: readonly $CauseReason[] = [];
export const $EMPTY_CAUSE: $Cause = new $CauseImpl($EMPTY_REASONS);

export function $failReason(error: unknown): $CauseReason {
  return { _tag: "Fail", error };
}

export function $dieReason(defect: unknown): $CauseReason {
  return { _tag: "Die", defect };
}

export function $interruptReason(fiberId: number): $CauseReason {
  return { _tag: "Interrupt", fiberId };
}

export function $causeOf(reasons: readonly $CauseReason[]): $Cause {
  return reasons.length === 0 ? $EMPTY_CAUSE : new $CauseImpl(reasons.slice());
}

export function $exitSucceed<A>(value: A): $Exit<A> {
  return new $ExitSuccess(value);
}

export function $exitFailCause<A = never>(cause: $Cause): $Exit<A> {
  return new $ExitFailure(cause);
}

/**
 * Concatenates two causes. Every reason of `primary` comes first, then every
 * reason of `secondary`, each side in its own order. No reason is dropped or
 * deduplicated (Theorem 1B).
 */
export function mergeCauses(primary: $Cause, secondary: $Cause): $Cause {
  if (secondary.reasons.length === 0) return primary;
  if (primary.reasons.length === 0) return secondary;
  return new $CauseImpl(primary.reasons.concat(secondary.reasons));
}

export function $causeIsInterruptedOnly(cause: $Cause): boolean {
  const reasons = cause.reasons;
  if (reasons.length === 0) return false;
  for (let i = 0; i < reasons.length; i++) {
    if (reasons[i]!._tag !== "Interrupt") return false;
  }
  return true;
}

export function $hasInterrupt(reasons: readonly $CauseReason[]): boolean {
  for (let i = 0; i < reasons.length; i++) {
    if (reasons[i]!._tag === "Interrupt") return true;
  }
  return false;
}

/** Reads the numeric `$tag` of a tagged error, or `$ERR_TAG_UNTAGGED`. */
export function $tagOf(error: unknown): number {
  if (typeof error === "object" && error !== null && "$tag" in error) {
    const tag = error.$tag;
    if (typeof tag === "number") return tag;
  }
  return $ERR_TAG_UNTAGGED;
}
