import { describe, expect, test } from "bun:test";
import { $ERR_TAG_DIE, $ERR_TAG_INTERRUPT, $exitSucceed, $makeRootRT } from "../src/rt.ts";
import type { $Exit } from "../src/rt.ts";
import { $ScopeStack } from "../src/scope.ts";

const OK: $Exit<unknown> = $exitSucceed(undefined);

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 1));
}

describe("Theorem 2A: strict LIFO", () => {
  test("close runs finalizers in reverse registration order and empties the stack", () => {
    const rt = $makeRootRT();
    const order: number[] = [];
    for (let i = 0; i < 6; i++) rt.scopes.addFinalizer(() => void order.push(i));
    expect(rt.scopes.mark()).toBe(6);
    expect(rt.scopes.close(rt)).toBeUndefined();
    expect(order).toEqual([5, 4, 3, 2, 1, 0]);
    expect(rt.scopes.mark()).toBe(0);
  });

  test("closeTo(mark) runs len-1 .. mark and leaves the stack at mark", () => {
    const rt = $makeRootRT();
    const scopes = rt.scopes;
    const order: string[] = [];
    scopes.push(() => void order.push("a"));
    scopes.push(() => void order.push("b"));
    const mark = scopes.mark();
    scopes.push(() => void order.push("c"));
    scopes.push(() => void order.push("d"));
    scopes.push(() => void order.push("e"));
    scopes.closeTo(rt, mark, OK);
    expect(order).toEqual(["e", "d", "c"]);
    expect(scopes.mark()).toBe(mark);
    scopes.closeTo(rt, 0, OK);
    expect(order).toEqual(["e", "d", "c", "b", "a"]);
  });

  test("closing at or above the current height runs nothing", () => {
    const rt = $makeRootRT();
    let ran = 0;
    rt.scopes.push(() => void ran++);
    rt.scopes.closeTo(rt, 1, OK);
    rt.scopes.closeTo(rt, 5, OK);
    expect(ran).toBe(0);
    expect(rt.scopes.mark()).toBe(1);
    expect(new $ScopeStack().close(rt)).toBeUndefined();
  });

  test("nested scopes unwind inner first", () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    const outer = rt.scopes.mark();
    rt.scopes.push(() => void order.push("outer-1"));
    const inner = rt.scopes.mark();
    rt.scopes.push(() => void order.push("inner-1"));
    rt.scopes.push(() => void order.push("inner-2"));
    rt.scopes.closeTo(rt, inner, OK);
    rt.scopes.push(() => void order.push("outer-2"));
    rt.scopes.closeTo(rt, outer, OK);
    expect(order).toEqual(["inner-2", "inner-1", "outer-2", "outer-1"]);
  });

  test("a finalizer registered during close runs before older finalizers", () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    rt.scopes.push(() => void order.push("first"));
    rt.scopes.push(() => {
      order.push("second");
      rt.scopes.push(() => void order.push("late"));
    });
    rt.scopes.close(rt);
    expect(order).toEqual(["second", "late", "first"]);
  });

  test("addFinalizerExit receives the exit passed to closeTo", () => {
    const rt = $makeRootRT();
    const seen: $Exit<unknown>[] = [];
    rt.scopes.addFinalizerExit((exit) => void seen.push(exit));
    rt.fail(4, "boom");
    rt.scopes.close(rt);
    expect(seen).toEqual([{ _tag: "Failure", cause: { reasons: [{ _tag: "Fail", error: "boom" }] } }]);
  });
});

describe("Theorem 2B: uninterruptible cleanup", () => {
  test("every finalizer runs with uninterruptible >= 1 and the depth is restored", () => {
    for (const startDepth of [0, 1, 3]) {
      const rt = $makeRootRT();
      rt.uninterruptible = startDepth;
      const depths: number[] = [];
      for (let i = 0; i < 4; i++) rt.scopes.push(() => void depths.push(rt.uninterruptible));
      rt.scopes.close(rt);
      expect(depths).toEqual([startDepth + 1, startDepth + 1, startDepth + 1, startDepth + 1]);
      expect(rt.uninterruptible).toBe(startDepth);
    }
  });

  test("a pending interrupt cannot abort cleanup", () => {
    const rt = $makeRootRT();
    const ran: number[] = [];
    for (let i = 0; i < 3; i++) {
      rt.scopes.push(() => {
        expect(rt.checkInterrupt()).toBe(false);
        expect(rt.failed).toBe(0);
        ran.push(i);
      });
    }
    rt.token.cancel(9);
    rt.scopes.close(rt);
    expect(ran).toEqual([2, 1, 0]);
  });

  test("the depth is restored when a finalizer throws", () => {
    const rt = $makeRootRT();
    rt.scopes.push(() => {
      throw new Error("x");
    });
    rt.scopes.close(rt);
    expect(rt.uninterruptible).toBe(0);
  });
});

describe("Theorem 2C: deferred interrupt delivery around close", () => {
  test("an interrupt that arrives during a finalizer is delivered right after close", () => {
    const rt = $makeRootRT();
    const during: number[] = [];
    rt.scopes.push(() => void during.push(rt.failed));
    rt.scopes.push(() => {
      rt.interrupt(21);
      during.push(rt.failed);
    });
    rt.scopes.close(rt);
    expect(during).toEqual([0, 0]);
    expect(rt.failed).toBe(1);
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 21 }]);
  });

  test("inside an outer mask the interrupt stays deferred after close", () => {
    const rt = $makeRootRT();
    rt.enterUninterruptible();
    rt.scopes.push(() => rt.interrupt(21));
    rt.scopes.close(rt);
    expect(rt.failed).toBe(0);
    expect(rt.pendingInterrupt).toBe(true);
    expect(rt.exitUninterruptible()).toBe(true);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 21 }]);
  });

  test("an already-interrupted context still runs finalizers and keeps one Interrupt", () => {
    const rt = $makeRootRT();
    let ran = 0;
    rt.scopes.push(() => void ran++);
    rt.token.cancel(5);
    expect(rt.checkInterrupt()).toBe(true);
    rt.scopes.close(rt);
    expect(ran).toBe(1);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 5 }]);
  });
});

describe("Theorem 1: close never clobbers the outer error slot", () => {
  test("a clean close preserves the primary failure exactly", () => {
    const rt = $makeRootRT();
    const err = { _tag: "Primary", $tag: 3 };
    const seen: number[] = [];
    rt.scopes.push(() => void seen.push(rt.failed));
    rt.scopes.push(() => void seen.push(rt.failed));
    rt.fail(3, err);
    rt.scopes.close(rt);
    expect(seen).toEqual([0, 0]);
    expect([rt.failed, rt.errTag]).toEqual([1, 3]);
    expect(rt.errObj).toBe(err);
    expect(rt.defects).toEqual([]);
  });

  test("a finalizer that fails and recovers leaves the primary failure intact", () => {
    const rt = $makeRootRT();
    rt.scopes.push(() => {
      rt.fail(50, "inner");
      rt.clear();
    });
    rt.fail(3, "primary");
    rt.scopes.close(rt);
    expect(rt.reasons()).toEqual([{ _tag: "Fail", error: "primary" }]);
    expect(rt.errTag).toBe(3);
  });

  test("finalizer failures merge after the primary in execution order", () => {
    const rt = $makeRootRT();
    rt.scopes.push(() => rt.fail(10, "registered first, runs last"));
    rt.scopes.push(() => void 0);
    rt.scopes.push(() => rt.die("registered last, runs first"));
    rt.fail(1, "body");
    rt.scopes.close(rt);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "body" },
      { _tag: "Die", defect: "registered last, runs first" },
      { _tag: "Fail", error: "registered first, runs last" },
    ]);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe("registered last, runs first");
  });

  test("a failing finalizer turns a success into a failure, and later finalizers still run", () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    rt.scopes.push(() => void order.push("a"));
    rt.scopes.push(() => {
      order.push("b");
      rt.fail(8, "release failed");
    });
    rt.scopes.push(() => void order.push("c"));
    rt.scopes.close(rt);
    expect(order).toEqual(["c", "b", "a"]);
    expect([rt.failed, rt.errTag, rt.errObj]).toEqual([1, 8, "release failed"]);
  });

  test("a throwing finalizer becomes a Die reason", () => {
    const rt = $makeRootRT();
    const defect = new Error("kaboom");
    rt.scopes.push(() => {
      throw defect;
    });
    rt.scopes.close(rt);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.reasons()).toEqual([{ _tag: "Die", defect }]);
  });

  test("each finalizer starts with a clear slot even after an earlier one failed", () => {
    const rt = $makeRootRT();
    const seen: number[] = [];
    rt.scopes.push(() => void seen.push(rt.failed));
    rt.scopes.push(() => rt.die("d"));
    rt.scopes.close(rt);
    expect(seen).toEqual([0]);
    expect(rt.failed).toBe(1);
  });
});

describe("async finalizers", () => {
  test("close returns a promise and keeps strict LIFO across awaits", async () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    rt.scopes.push(() => void order.push("sync-a"));
    rt.scopes.push(async () => {
      await tick();
      order.push("async-b");
    });
    rt.scopes.push(() => void order.push("sync-c"));
    rt.scopes.push(async () => {
      await tick();
      order.push("async-d");
    });
    const closing = rt.scopes.close(rt);
    expect(closing).toBeInstanceOf(Promise);
    expect(rt.uninterruptible).toBe(1);
    await closing;
    expect(order).toEqual(["async-d", "sync-c", "async-b", "sync-a"]);
    expect(rt.uninterruptible).toBe(0);
    expect(rt.scopes.mark()).toBe(0);
  });

  test("rejections and slot failures merge chronologically after the primary", async () => {
    const rt = $makeRootRT();
    rt.scopes.push(async () => {
      await tick();
      rt.fail(30, "slot");
    });
    rt.scopes.push(async () => {
      await tick();
      throw "rejected";
    });
    rt.fail(2, "body");
    await rt.scopes.close(rt);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "body" },
      { _tag: "Die", defect: "rejected" },
      { _tag: "Fail", error: "slot" },
    ]);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
  });

  test("a token cancelled during an async finalizer is delivered after close", async () => {
    const rt = $makeRootRT();
    let sawDuring = -1;
    rt.scopes.push(async () => {
      await tick();
      sawDuring = rt.checkInterrupt() ? 1 : 0;
    });
    const closing = rt.scopes.close(rt);
    rt.token.cancel(33);
    await closing;
    expect(sawDuring).toBe(0);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 33 }]);
  });

  test("closeTo(mark) with async finalizers stops at the mark", async () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    rt.scopes.push(() => void order.push("kept"));
    const mark = rt.scopes.mark();
    rt.scopes.push(async () => {
      await tick();
      order.push("x");
    });
    rt.scopes.push(() => void order.push("y"));
    await rt.scopes.closeTo(rt, mark, OK);
    expect(order).toEqual(["y", "x"]);
    expect(rt.scopes.mark()).toBe(1);
  });
});
