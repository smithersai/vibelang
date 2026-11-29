import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  $ABI_VERSION,
  $bounce,
  $CancelToken,
  $causeOf,
  $causeOfSaved,
  $cold,
  $dieReason,
  $EffectRT,
  $ERR_TAG_DIE,
  $ERR_TAG_INTERRUPT,
  $ERR_TAG_UNTAGGED,
  $failReason,
  $INTERRUPTOR_EXTERNAL,
  $interruptReason,
  $makeRootRT,
  $MAX_SYNC_DEPTH,
  $SAB_CANCEL,
  $SAB_DONE,
  $SAB_ERR_FLAG,
  $SAB_ERR_TAG,
  $SAB_GEN,
  $SAB_HEADER_BYTES,
  $SAB_HEADER_WORDS,
  $SAB_KERNEL,
  $SAB_NEXT,
  $SAB_PAYLOAD_BYTES,
  $SAB_READY,
  $SAB_TOTAL,
  $SAB_WORD_CANCEL_FLAG,
  $SAB_WORD_COMPLETED_TASKS,
  $SAB_WORD_ERROR_FLAG,
  $SAB_WORD_ERROR_TAG,
  $SAB_WORD_GENERATION,
  $SAB_WORD_KERNEL_ID,
  $SAB_WORD_NEXT_TASK,
  $SAB_WORD_PAYLOAD_BYTES,
  $SAB_WORD_READY_WORKERS,
  $SAB_WORD_TOTAL_TASKS,
  $tagOf,
  $TrampolineThunk,
  mergeCauses,
  runTrampoline,
} from "../src/rt.ts";
import type { $CauseReason } from "../src/rt.ts";

const CONTRACTS = new URL("../../../typescript/tsc/internal/vibelangaot/contracts.go", import.meta.url);

function goConst(source: string, name: string): number {
  const match = new RegExp(`\\b${name}\\s*=\\s*(-?\\d+)`).exec(source);
  if (match === null) throw new Error(`contracts.go has no constant ${name}`);
  return Number(match[1]);
}

describe("ABI constants", () => {
  test("match the frozen values in contracts.go", () => {
    const go = readFileSync(CONTRACTS, "utf8");
    expect($ABI_VERSION).toBe(goConst(go, "RuntimeABIVersion"));
    expect($MAX_SYNC_DEPTH).toBe(goConst(go, "MaxSyncRecursionDepth"));
    expect($SAB_GEN).toBe(goConst(go, "SABWordGeneration"));
    expect($SAB_NEXT).toBe(goConst(go, "SABWordNextTask"));
    expect($SAB_TOTAL).toBe(goConst(go, "SABWordTotalTasks"));
    expect($SAB_CANCEL).toBe(goConst(go, "SABWordCancelFlag"));
    expect($SAB_DONE).toBe(goConst(go, "SABWordCompletedTasks"));
    expect($SAB_KERNEL).toBe(goConst(go, "SABWordKernelID"));
    expect($SAB_READY).toBe(goConst(go, "SABWordReadyWorkers"));
    expect($SAB_ERR_FLAG).toBe(goConst(go, "SABWordErrorFlag"));
    expect($SAB_ERR_TAG).toBe(goConst(go, "SABWordErrorTag"));
    expect($SAB_PAYLOAD_BYTES).toBe(goConst(go, "SABWordPayloadBytes"));
    expect($SAB_HEADER_BYTES).toBe(goConst(go, "SABHeaderBytes"));
  });

  test("have the literal ABI v1 values", () => {
    expect($ABI_VERSION).toBe(1);
    expect($MAX_SYNC_DEPTH).toBe(256);
    expect([
      $SAB_GEN,
      $SAB_NEXT,
      $SAB_TOTAL,
      $SAB_CANCEL,
      $SAB_DONE,
      $SAB_KERNEL,
      $SAB_READY,
      $SAB_ERR_FLAG,
      $SAB_ERR_TAG,
      $SAB_PAYLOAD_BYTES,
    ]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect($SAB_HEADER_BYTES).toBe(64);
    expect($SAB_HEADER_WORDS * 4).toBe($SAB_HEADER_BYTES);
  });

  test("long-form aliases equal the short names", () => {
    expect([
      $SAB_WORD_GENERATION,
      $SAB_WORD_NEXT_TASK,
      $SAB_WORD_TOTAL_TASKS,
      $SAB_WORD_CANCEL_FLAG,
      $SAB_WORD_COMPLETED_TASKS,
      $SAB_WORD_KERNEL_ID,
      $SAB_WORD_READY_WORKERS,
      $SAB_WORD_ERROR_FLAG,
      $SAB_WORD_ERROR_TAG,
      $SAB_WORD_PAYLOAD_BYTES,
    ]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("$EffectRT layout", () => {
  test("every field is initialized in the constructor, in one fixed order", () => {
    const a = $makeRootRT();
    const b = $makeRootRT();
    const expected = [
      "fiberId",
      "failed",
      "errTag",
      "errObj",
      "defects",
      "uninterruptible",
      "pendingInterrupt",
      "pendingInterruptor",
      "syncDepth",
      "token",
      "scopes",
    ];
    expect(Object.keys(a)).toEqual(expected);
    expect(Object.keys(b)).toEqual(expected);
    a.fail(3, "x");
    a.die("y");
    a.interrupt(1);
    expect(Object.keys(a)).toEqual(expected);
    expect(b.fiberId).not.toBe(a.fiberId);
  });

  test("a fresh context has not failed", () => {
    const rt = $makeRootRT();
    expect(rt.failed).toBe(0);
    expect(rt.errTag).toBe(0);
    expect(rt.defects).toEqual([]);
    expect(rt.cause()).toBeNull();
    expect(rt.toExit(5)).toEqual({ _tag: "Success", value: 5 });
  });
});

describe("Theorem 1A: nested catch preserves the outer failure", () => {
  test("save, inner fail, inner catch, restore", () => {
    const rt = $makeRootRT();
    const outer = { _tag: "Outer", $tag: 11 };
    rt.fail(11, outer);
    const saved = rt.saveError();
    rt.clear();
    expect(rt.failed).toBe(0);
    rt.fail(22, { _tag: "Inner", $tag: 22 });
    expect(rt.errTag).toBe(22);
    rt.clear();
    rt.restoreError(saved);
    expect(rt.failed).toBe(1);
    expect(rt.errTag).toBe(11);
    expect(rt.errObj).toBe(outer);
    expect(rt.reasons()).toEqual([{ _tag: "Fail", error: outer }]);
  });

  test("three nested levels restore in reverse order", () => {
    const rt = $makeRootRT();
    rt.fail(1, "one");
    const s1 = rt.saveError();
    rt.clear();
    rt.fail(2, "two");
    const s2 = rt.saveError();
    rt.clear();
    rt.die("three");
    const s3 = rt.saveError();
    rt.clear();
    rt.restoreError(s3);
    expect([rt.errTag, rt.errObj]).toEqual([$ERR_TAG_DIE, "three"]);
    rt.restoreError(s2);
    expect([rt.errTag, rt.errObj, rt.defects.length]).toEqual([2, "two", 0]);
    rt.restoreError(s1);
    expect([rt.errTag, rt.errObj, rt.defects.length]).toEqual([1, "one", 0]);
  });

  test("a saved state is immune to later writes on the context", () => {
    const rt = $makeRootRT();
    rt.die("d1");
    const saved = rt.saveError();
    rt.die("d2");
    rt.fail(4, "f");
    expect(saved.defects).toEqual([{ _tag: "Die", defect: "d1" }]);
    rt.restoreError(saved);
    rt.die("d3");
    expect(saved.defects).toEqual([{ _tag: "Die", defect: "d1" }]);
  });

  test("saving an unfailed context allocates nothing and restores to unfailed", () => {
    const rt = $makeRootRT();
    const a = rt.saveError();
    const b = rt.saveError();
    expect(a).toBe(b);
    rt.fail(9, "x");
    rt.restoreError(a);
    expect(rt.failed).toBe(0);
    expect(rt.errTag).toBe(0);
    expect(rt.errObj).toBeUndefined();
  });

  test("restoring a state with defects resets a clean slot", () => {
    const rt = $makeRootRT();
    rt.die("d");
    rt.restoreError($makeRootRT().saveError());
    expect(rt.defects).toEqual([]);
    expect(rt.failed).toBe(0);
  });
});

describe("Theorem 1B: chronological Cause merge", () => {
  test("body Fail then finalizer Die keeps [r1, r2] and the Die becomes primary", () => {
    const rt = $makeRootRT();
    rt.fail(5, "body");
    const primary = rt.saveError();
    rt.clear();
    rt.die("finalizer");
    rt.mergeFailure(primary);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "body" },
      { _tag: "Die", defect: "finalizer" },
    ]);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe("finalizer");
  });

  test("body Die then finalizer Fail keeps order and a later Fail never outranks the Die", () => {
    const rt = $makeRootRT();
    rt.die("body");
    const primary = rt.saveError();
    rt.clear();
    rt.fail(8, "finalizer");
    rt.mergeFailure(primary);
    expect(rt.reasons()).toEqual([
      { _tag: "Die", defect: "body" },
      { _tag: "Fail", error: "finalizer" },
    ]);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe("body");
  });

  test("two typed failures dispatch on the earlier one", () => {
    const rt = $makeRootRT();
    rt.fail(1, "first");
    const primary = rt.saveError();
    rt.clear();
    rt.fail(2, "second");
    rt.mergeFailure(primary);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "first" },
      { _tag: "Fail", error: "second" },
    ]);
    expect(rt.errTag).toBe(1);
  });

  test("Interrupt then Die dispatches on the Die; Die then Interrupt keeps the Die", () => {
    const a = $makeRootRT();
    a.raiseInterrupt(7);
    const sa = a.saveError();
    a.clear();
    a.die("late");
    a.mergeFailure(sa);
    expect(a.reasons()).toEqual([
      { _tag: "Interrupt", fiberId: 7 },
      { _tag: "Die", defect: "late" },
    ]);
    expect([a.errTag, a.errObj]).toEqual([$ERR_TAG_DIE, "late"]);

    const b = $makeRootRT();
    b.die("early");
    const sb = b.saveError();
    b.clear();
    b.raiseInterrupt(7);
    b.mergeFailure(sb);
    expect(b.reasons()).toEqual([
      { _tag: "Die", defect: "early" },
      { _tag: "Interrupt", fiberId: 7 },
    ]);
    expect([b.errTag, b.errObj]).toEqual([$ERR_TAG_DIE, "early"]);
  });

  test("merging with an unfailed side is the identity", () => {
    const rt = $makeRootRT();
    const clean = rt.saveError();
    rt.fail(3, "only");
    rt.mergeFailure(clean);
    expect(rt.reasons()).toEqual([{ _tag: "Fail", error: "only" }]);
    const saved = rt.saveError();
    rt.clear();
    rt.mergeFailure(saved);
    expect([rt.failed, rt.errTag, rt.errObj]).toEqual([1, 3, "only"]);
  });

  test("a chain of n merges drops nothing and keeps order", () => {
    const rt = $makeRootRT();
    const expected: $CauseReason[] = [];
    for (let i = 0; i < 50; i++) {
      const saved = rt.saveError();
      rt.clear();
      if (i % 3 === 0) {
        rt.fail(i + 1, i);
        expected.push($failReason(i));
      } else if (i % 3 === 1) {
        rt.die(i);
        expected.push($dieReason(i));
      } else {
        rt.raiseInterrupt(i);
        expected.push($interruptReason(i));
      }
      rt.mergeFailure(saved);
    }
    expect(rt.reasons()).toEqual(expected);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe(1);
  });

  test("mergeFinalizerFailure(primary, secondary) orders primary first", () => {
    const rt = $makeRootRT();
    rt.fail(1, "body");
    const primary = rt.saveError();
    rt.clear();
    rt.die("fin");
    const secondary = rt.saveError();
    rt.clear();
    rt.mergeFinalizerFailure(primary, secondary);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "body" },
      { _tag: "Die", defect: "fin" },
    ]);
    expect($causeOfSaved(primary).reasons).toEqual([{ _tag: "Fail", error: "body" }]);
  });

  test("mergeCauses concatenates and never mutates its inputs", () => {
    const p = $causeOf([$failReason("a"), $dieReason("b")]);
    const s = $causeOf([$interruptReason(3), $failReason("c")]);
    const merged = mergeCauses(p, s);
    expect(merged.reasons).toEqual([
      { _tag: "Fail", error: "a" },
      { _tag: "Die", defect: "b" },
      { _tag: "Interrupt", fiberId: 3 },
      { _tag: "Fail", error: "c" },
    ]);
    expect(p.reasons.length).toBe(2);
    expect(s.reasons.length).toBe(2);
    const empty = $causeOf([]);
    expect(mergeCauses(p, empty)).toBe(p);
    expect(mergeCauses(empty, s)).toBe(s);
  });

  test("a second failure on a failed context appends instead of overwriting", () => {
    const rt = $makeRootRT();
    rt.fail(1, "a");
    rt.fail(2, "b");
    rt.die("c");
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "a" },
      { _tag: "Fail", error: "b" },
      { _tag: "Die", defect: "c" },
    ]);
    expect([rt.errTag, rt.errObj]).toEqual([$ERR_TAG_DIE, "c"]);
    const two = $makeRootRT();
    two.fail(1, "a");
    two.fail(2, "b");
    expect([two.errTag, two.errObj]).toEqual([1, "a"]);
  });

  test("appendFailure puts the later failure last and keeps its numeric tag", () => {
    const later = $makeRootRT();
    later.fail(31, "untagged later");
    const rt = $makeRootRT();
    rt.appendFailure(later.saveError());
    expect([rt.errTag, rt.errObj, rt.defects.length]).toEqual([31, "untagged later", 0]);
    const failed = $makeRootRT();
    failed.raiseInterrupt(2);
    failed.appendFailure(later.saveError());
    expect(failed.reasons()).toEqual([
      { _tag: "Interrupt", fiberId: 2 },
      { _tag: "Fail", error: "untagged later" },
    ]);
    expect(failed.errTag).toBe($ERR_TAG_INTERRUPT);
    failed.appendFailure($makeRootRT().saveError());
    expect(failed.reasons().length).toBe(2);
  });

  test("failCause replays a Cause and recovers tags from tagged errors", () => {
    const rt = $makeRootRT();
    const err = { _tag: "NotFound", $tag: 42 };
    rt.failCause($causeOf([$dieReason("d"), $failReason(err), $interruptReason(9)]));
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe("d");
    const typed = $makeRootRT();
    typed.failCause($causeOf([$failReason(err), $failReason("later")]));
    expect([typed.errTag, typed.errObj]).toEqual([42, err]);
    expect(rt.reasons().map((r) => r._tag)).toEqual(["Die", "Fail", "Interrupt"]);
    expect($tagOf("plain")).toBe($ERR_TAG_UNTAGGED);
    expect($tagOf(null)).toBe($ERR_TAG_UNTAGGED);
    expect($tagOf({ $tag: "no" })).toBe($ERR_TAG_UNTAGGED);
  });

  test("toExit reports the full Cause and does not clear the slot", () => {
    const rt = $makeRootRT();
    rt.fail(2, "e");
    const exit = rt.toExit(0);
    expect(exit).toEqual({ _tag: "Failure", cause: { reasons: [{ _tag: "Fail", error: "e" }] } });
    expect(rt.failed).toBe(1);
    rt.clearError();
    expect(rt.failed).toBe(0);
  });
});

describe("$CancelToken", () => {
  test("cancellation propagates from parent to every descendant", () => {
    const root = new $CancelToken(1, null);
    const child = root.child(2);
    const grandchild = child.child(3);
    const sibling = root.child(4);
    expect(grandchild.parent).toBe(child);
    child.cancel(99);
    expect(child.isCancelled()).toBe(true);
    expect(grandchild.isCancelled()).toBe(true);
    expect(grandchild.interruptorId).toBe(99);
    expect(root.isCancelled()).toBe(false);
    expect(sibling.isCancelled()).toBe(false);
    root.cancel(5);
    expect(sibling.cancelled).toBe(1);
    expect(sibling.interruptorId).toBe(5);
    expect(child.interruptorId).toBe(99);
  });

  test("a child of a cancelled token starts cancelled", () => {
    const root = new $CancelToken(1, null);
    root.cancel(8);
    const child = root.child(2);
    expect(child.isCancelled()).toBe(true);
    expect(child.interruptorId).toBe(8);
  });

  test("cancel is idempotent and keeps the first interruptor", () => {
    const token = new $CancelToken(1, null);
    let calls = 0;
    token.onCancel(() => {
      calls++;
    });
    token.cancel(3);
    token.cancel(4);
    expect(calls).toBe(1);
    expect(token.interruptorId).toBe(3);
  });

  test("listeners run once with the interruptor id and can be removed", () => {
    const token = new $CancelToken(1, null);
    const seen: number[] = [];
    const offA = token.onCancel((by) => seen.push(by));
    token.onCancel((by) => seen.push(by * 10));
    offA();
    offA();
    expect(token.listeners.length).toBe(1);
    token.cancel(6);
    expect(seen).toEqual([60]);
    expect(token.listeners.length).toBe(0);
  });

  test("a listener registered after cancellation runs immediately", () => {
    const token = new $CancelToken(1, null);
    token.cancel(2);
    const seen: number[] = [];
    const off = token.onCancel((by) => seen.push(by));
    expect(seen).toEqual([2]);
    off();
  });

  test("detach unlinks a finished child from its parent", () => {
    const root = new $CancelToken(1, null);
    const child = root.child(2);
    expect(root.children.length).toBe(1);
    child.detach();
    expect(root.children.length).toBe(0);
    root.cancel(1);
    expect(child.cancelled).toBe(0);
  });

  test("an attached header word is written on cancel and observed by other tokens", () => {
    const ctrl = new Int32Array(new SharedArrayBuffer($SAB_HEADER_BYTES));
    const owner = new $CancelToken(1, null);
    owner.attachShared(ctrl);
    const child = owner.child(2);
    expect(child.isCancelled()).toBe(false);

    const otherThread = new $CancelToken(3, null);
    otherThread.shared = ctrl;
    let notified = -100;
    otherThread.onCancel((by) => {
      notified = by;
    });

    owner.cancel(7);
    expect(Atomics.load(ctrl, $SAB_CANCEL)).toBe(1);
    expect(otherThread.cancelled).toBe(0);
    expect(otherThread.isCancelled()).toBe(true);
    expect(otherThread.interruptorId).toBe($INTERRUPTOR_EXTERNAL);
    expect(notified).toBe($INTERRUPTOR_EXTERNAL);
  });

  test("a child that inherits the header reads it but never writes it", () => {
    const ctrl = new Int32Array(new SharedArrayBuffer($SAB_HEADER_BYTES));
    const owner = new $CancelToken(1, null);
    owner.attachShared(ctrl);
    const child = owner.child(2);
    child.cancel(2);
    expect(Atomics.load(ctrl, $SAB_CANCEL)).toBe(0);
    expect(owner.isCancelled()).toBe(false);
    Atomics.store(ctrl, $SAB_CANCEL, 1);
    expect(owner.isCancelled()).toBe(true);
  });
});

describe("Theorem 2C: masks and deferred interruption", () => {
  test("an interrupt outside a mask is delivered at once", () => {
    const rt = $makeRootRT();
    rt.interrupt(4);
    expect(rt.failed).toBe(1);
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 4 }]);
  });

  test("an interrupt inside a mask is deferred until the mask reaches 0", () => {
    const rt = $makeRootRT();
    expect(rt.enterUninterruptible()).toBe(0);
    expect(rt.enterUninterruptible()).toBe(1);
    rt.interrupt(4);
    rt.interrupt(5);
    expect(rt.failed).toBe(0);
    expect(rt.pendingInterrupt).toBe(true);
    expect(rt.isInterruptPending()).toBe(true);
    expect(rt.checkInterrupt()).toBe(false);
    expect(rt.exitUninterruptible()).toBe(false);
    expect(rt.uninterruptible).toBe(1);
    expect(rt.failed).toBe(0);
    expect(rt.exitUninterruptible()).toBe(true);
    expect(rt.uninterruptible).toBe(0);
    expect(rt.pendingInterrupt).toBe(false);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 4 }]);
  });

  test("token cancellation is deferred by the mask and delivered on exit", () => {
    const rt = $makeRootRT();
    rt.enterUninterruptible();
    rt.token.cancel(12);
    expect(rt.checkInterrupt()).toBe(false);
    expect(rt.failed).toBe(0);
    expect(rt.isInterruptPending()).toBe(true);
    expect(rt.exitUninterruptible()).toBe(true);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 12 }]);
  });

  test("checkInterrupt is false with nothing pending and idempotent after delivery", () => {
    const rt = $makeRootRT();
    expect(rt.checkInterrupt()).toBe(false);
    expect(rt.failed).toBe(0);
    rt.token.cancel(3);
    expect(rt.checkInterrupt()).toBe(true);
    expect(rt.checkInterrupt()).toBe(true);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 3 }]);
  });

  test("checkInterrupt re-raises after the interrupt state was cleared", () => {
    const rt = $makeRootRT();
    rt.token.cancel(3);
    rt.checkInterrupt();
    rt.clear();
    expect(rt.checkInterrupt()).toBe(true);
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });

  test("restore re-opens interruption inside a mask, then the mask closes again", () => {
    const rt = $makeRootRT();
    const outer = rt.enterUninterruptible();
    rt.token.cancel(2);
    expect(rt.checkInterrupt()).toBe(false);
    const masked = rt.uninterruptible;
    expect(rt.restoreMask(outer)).toBe(true);
    expect(rt.failed).toBe(1);
    expect(rt.restoreMask(masked)).toBe(false);
    expect(rt.uninterruptible).toBe(1);
    rt.exitUninterruptible();
    expect(rt.uninterruptible).toBe(0);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 2 }]);
  });

  test("restore to a still-masked depth delivers nothing", () => {
    const rt = $makeRootRT();
    rt.enterUninterruptible();
    const mid = rt.enterUninterruptible();
    rt.enterUninterruptible();
    rt.interrupt(1);
    expect(rt.restoreMask(mid)).toBe(false);
    expect(rt.failed).toBe(0);
    expect(rt.restoreMask(0)).toBe(true);
  });

  test("a deferred interrupt appends after an existing failure", () => {
    const rt = $makeRootRT();
    rt.enterUninterruptible();
    rt.fail(6, "work");
    rt.interrupt(9);
    rt.exitUninterruptible();
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "work" },
      { _tag: "Interrupt", fiberId: 9 },
    ]);
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });

  test("exitUninterruptible never drives the depth below 0", () => {
    const rt = $makeRootRT();
    rt.exitUninterruptible();
    expect(rt.uninterruptible).toBe(0);
  });
});

describe("Theorem 4: bounded-stack trampoline", () => {
  let live = 0;
  let maxLive = 0;

  function sumTo(rt: $EffectRT, n: number, failAt: number): number | $TrampolineThunk<number> {
    live++;
    if (live > maxLive) maxLive = live;
    let out: number | $TrampolineThunk<number>;
    if (n === failAt) {
      rt.fail(77, `failed at ${n}`);
      out = 0;
    } else if (n === 0) {
      out = 0;
    } else if (rt.syncDepth >= $MAX_SYNC_DEPTH) {
      out = $bounce((r) => sumTo(r, n, failAt));
    } else {
      rt.syncDepth++;
      const r = sumTo(rt, n - 1, failAt);
      rt.syncDepth--;
      out =
        r instanceof $TrampolineThunk
          ? r.andThen((v, k) => (k.failed !== 0 ? 0 : v + n))
          : rt.failed !== 0
            ? 0
            : r + n;
    }
    live--;
    return out;
  }

  function direct(rt: $EffectRT, n: number, failAt: number): number {
    if (n === failAt) {
      rt.fail(77, `failed at ${n}`);
      return 0;
    }
    if (n === 0) return 0;
    const r = direct(rt, n - 1, failAt);
    return rt.failed !== 0 ? 0 : r + n;
  }

  test("depth 100_000 completes with native depth <= $MAX_SYNC_DEPTH + 1", () => {
    const rt = $makeRootRT();
    live = 0;
    maxLive = 0;
    const depth = 100_000;
    const result = runTrampoline(rt, sumTo(rt, depth, -1));
    expect(result).toBe((depth * (depth + 1)) / 2);
    expect(rt.failed).toBe(0);
    expect(rt.syncDepth).toBe(0);
    expect(live).toBe(0);
    expect(maxLive).toBeLessThanOrEqual($MAX_SYNC_DEPTH + 1);
    expect(maxLive).toBe($MAX_SYNC_DEPTH + 1);
  });

  test("a failure 100_000 frames deep propagates through every continuation", () => {
    const rt = $makeRootRT();
    live = 0;
    maxLive = 0;
    const result = rt.runTrampoline(sumTo(rt, 100_000, 0));
    expect(result).toBe(0);
    expect(rt.failed).toBe(1);
    expect(rt.errTag).toBe(77);
    expect(rt.errObj).toBe("failed at 0");
    expect(maxLive).toBeLessThanOrEqual($MAX_SYNC_DEPTH + 1);
    expect(rt.syncDepth).toBe(0);
  });

  test("4B: trampolined results equal direct recursion for value, failed and errTag", () => {
    for (const n of [0, 1, 255, 256, 257, 512, 513, 1000, 5000]) {
      for (const failAt of [-1, 0, 1, 100, 256, 257]) {
        if (failAt > n) continue;
        const a = $makeRootRT();
        const b = $makeRootRT();
        const va = runTrampoline(a, sumTo(a, n, failAt));
        const vb = direct(b, n, failAt);
        expect([n, failAt, va, a.failed, a.errTag, a.errObj]).toEqual([n, failAt, vb, b.failed, b.errTag, b.errObj]);
      }
    }
  });

  test("a plain value passes through without touching the context", () => {
    const rt = $makeRootRT();
    rt.syncDepth = 9;
    expect(runTrampoline(rt, 41)).toBe(41);
    expect(rt.syncDepth).toBe(9);
  });

  test("continuations run innermost first and may bounce again", () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    const thunk = $bounce<number>(() => {
      order.push("step");
      return 1;
    })
      .andThen((v) => {
        order.push("inner");
        return $bounce<number>(() => {
          order.push("rebounce");
          return v + 10;
        }).andThen((w) => {
          order.push("rebounce-cont");
          return w * 2;
        });
      })
      .andThen((v) => {
        order.push("outer");
        return `${v}`;
      });
    expect(runTrampoline(rt, thunk)).toBe("22");
    expect(order).toEqual(["step", "inner", "rebounce", "rebounce-cont", "outer"]);
  });

  test("a thrown defect escapes and syncDepth returns to its entry value", () => {
    const rt = $makeRootRT();
    rt.syncDepth = 3;
    const thunk = $bounce<number>((r) => {
      r.syncDepth = 200;
      throw new Error("defect");
    });
    expect(() => runTrampoline(rt, thunk)).toThrow("defect");
    expect(rt.syncDepth).toBe(3);
  });

  test("every step and continuation starts at syncDepth 0", () => {
    const rt = $makeRootRT();
    const depths: number[] = [];
    const thunk = $bounce<number>((r) => {
      depths.push(r.syncDepth);
      r.syncDepth = 17;
      return 1;
    }).andThen((v, r) => {
      depths.push(r.syncDepth);
      return v;
    });
    rt.syncDepth = 250;
    runTrampoline(rt, thunk);
    expect(depths).toEqual([0, 0]);
    expect(rt.syncDepth).toBe(250);
  });
});

describe("$ColdEffect", () => {
  test("nothing runs until run, and every run re-executes the body", () => {
    let runs = 0;
    const effect = $cold<number, { base: number }>((rt, env) => {
      runs++;
      if (runs === 2) {
        rt.fail(5, "second run fails");
        return 0;
      }
      return env.base + runs;
    });
    expect(effect._tag).toBe("$ColdEffect");
    expect(runs).toBe(0);
    const rt = $makeRootRT();
    expect(effect.run(rt, { base: 100 })).toBe(101);
    expect(rt.failed).toBe(0);
    effect.run(rt, { base: 100 });
    expect(rt.errTag).toBe(5);
    rt.clear();
    expect(effect.run(rt, { base: 100 })).toBe(103);
    expect(runs).toBe(3);
  });

  test("an async body returns a promise", async () => {
    const effect = $cold(async () => "done");
    expect(await effect.run($makeRootRT(), undefined)).toBe("done");
  });
});
