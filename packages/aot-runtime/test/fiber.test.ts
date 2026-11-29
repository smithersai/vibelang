import { describe, expect, test } from "bun:test";
import {
  $cancellable,
  $Fiber,
  $resolveConcurrency,
  $interruptChildren,
  $sleep,
  allSettled,
  anyAll,
  forEachConcurrent,
  raceAll,
  raceAllFirst,
} from "../src/fiber.ts";
import { $ERR_TAG_DIE, $ERR_TAG_INTERRUPT, $makeRootRT } from "../src/rt.ts";
import type { $EffectRT } from "../src/rt.ts";
import type { $Concurrency } from "../src/fiber.ts";

function sleepMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function never(): Promise<void> {
  return new Promise<void>(() => {});
}

describe("$Fiber fork and join", () => {
  test("join returns the value of a successful child", async () => {
    const rt = $makeRootRT();
    const fiber = $Fiber.fork(rt, async (child) => {
      await $sleep(child, 1);
      return 42;
    });
    expect(fiber.poll()).toBeUndefined();
    expect(await fiber.join(rt)).toBe(42);
    expect(rt.failed).toBe(0);
    expect(fiber.poll()).toEqual({ _tag: "Success", value: 42 });
    expect(await fiber.awaitExit()).toEqual({ _tag: "Success", value: 42 });
  });

  test("a sync body works and the child starts after the forking code yields", async () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    const fiber = $Fiber.fork(rt, () => {
      order.push("child");
      return "v";
    });
    order.push("parent");
    expect(await fiber.join(rt)).toBe("v");
    expect(order).toEqual(["parent", "child"]);
  });

  test("each fiber has its own id, token, context and scope", async () => {
    const rt = $makeRootRT();
    const a = $Fiber.fork(rt, () => 1);
    const b = $Fiber.fork(rt, () => 2);
    expect(a.id).not.toBe(b.id);
    expect(a.id).not.toBe(rt.fiberId);
    expect(a.token.parent).toBe(rt.token);
    expect(a.rt.fiberId).toBe(a.id);
    expect(a.scope).toBe(a.rt.scopes);
    expect(a.scope).not.toBe(b.scope);
    await a.join(rt);
    await b.join(rt);
  });

  test("join propagates a typed failure with its tag and full Cause", async () => {
    const rt = $makeRootRT();
    const err = { _tag: "NotFound", $tag: 17 };
    const fiber = $Fiber.fork(rt, (child) => {
      child.fail(17, err);
      return 0;
    });
    await fiber.join(rt);
    expect(rt.failed).toBe(1);
    expect(rt.errTag).toBe(17);
    expect(rt.errObj).toBe(err);
    const untagged = $makeRootRT();
    await $Fiber.fork(untagged, (child) => (child.fail(23, "plain string"), 0)).join(untagged);
    expect([untagged.errTag, untagged.errObj]).toEqual([23, "plain string"]);
    const already = $makeRootRT();
    already.die("earlier");
    await fiber.join(already);
    expect(already.reasons()).toEqual([
      { _tag: "Die", defect: "earlier" },
      { _tag: "Fail", error: err },
    ]);
    expect([already.errTag, already.errObj]).toEqual([$ERR_TAG_DIE, "earlier"]);
    expect(await fiber.awaitExit()).toEqual({
      _tag: "Failure",
      cause: { reasons: [{ _tag: "Fail", error: err }] },
    });
  });

  test("a thrown or rejected body becomes a Die", async () => {
    const rt = $makeRootRT();
    const defect = new Error("bug");
    const thrown = $Fiber.fork<number>(rt, () => {
      throw defect;
    });
    await thrown.join(rt);
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.reasons()).toEqual([{ _tag: "Die", defect }]);

    const rt2 = $makeRootRT();
    const rejected = $Fiber.fork<number>(rt2, async () => {
      await Promise.resolve();
      throw defect;
    });
    await rejected.join(rt2);
    expect(rt2.reasons()).toEqual([{ _tag: "Die", defect }]);
  });

  test("the fiber scope closes on exit, LIFO, and a failing finalizer joins the Cause", async () => {
    const rt = $makeRootRT();
    const order: string[] = [];
    const fiber = $Fiber.fork(rt, (child) => {
      child.scopes.addFinalizer(() => void order.push("release-a"));
      child.scopes.addFinalizer(() => {
        order.push("release-b");
        child.die("release-b failed");
      });
      child.fail(4, "body");
      return 0;
    });
    const exit = await fiber.awaitExit();
    expect(order).toEqual(["release-b", "release-a"]);
    expect(exit).toEqual({
      _tag: "Failure",
      cause: {
        reasons: [
          { _tag: "Fail", error: "body" },
          { _tag: "Die", defect: "release-b failed" },
        ],
      },
    });
  });
});

describe("$Fiber interruption", () => {
  test("interrupt ends a sleeping fiber promptly and runs its finalizers", async () => {
    const rt = $makeRootRT();
    const events: string[] = [];
    const fiber = $Fiber.fork(rt, async (child) => {
      child.scopes.addFinalizer(() => void events.push("finalizer"));
      events.push("start");
      await $sleep(child, 60_000);
      if (child.failed !== 0) return 0;
      events.push("unreachable");
      return 1;
    });
    await Promise.resolve();
    await Promise.resolve();
    const started = performance.now();
    await fiber.interrupt(rt.fiberId);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(events).toEqual(["start", "finalizer"]);
    expect(fiber.poll()).toEqual({
      _tag: "Failure",
      cause: { reasons: [{ _tag: "Interrupt", fiberId: rt.fiberId }] },
    });
  });

  test("a fiber interrupted before it starts never runs its body", async () => {
    const rt = $makeRootRT();
    let ran = false;
    const fiber = $Fiber.fork(rt, () => {
      ran = true;
      return 1;
    });
    await fiber.interrupt(77);
    expect(ran).toBe(false);
    expect(fiber.rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });

  test("joining an interrupted fiber interrupts the joiner", async () => {
    const rt = $makeRootRT();
    const fiber = $Fiber.fork(rt, async (child) => {
      await $sleep(child, 60_000);
      return 1;
    });
    const joined = fiber.join(rt);
    await Promise.resolve();
    fiber.token.cancel(5);
    await joined;
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
    expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 5 }]);
  });

  test("an uninterruptible region finishes before the interrupt is delivered", async () => {
    const rt = $makeRootRT();
    const events: string[] = [];
    const fiber = $Fiber.fork(rt, async (child) => {
      child.enterUninterruptible();
      events.push("critical-start");
      await $sleep(child, 20);
      events.push(`critical-end failed=${child.failed}`);
      const delivered = child.exitUninterruptible();
      events.push(`delivered=${delivered}`);
      if (child.failed !== 0) return 0;
      events.push("unreachable");
      return 1;
    });
    await Promise.resolve();
    await Promise.resolve();
    fiber.token.cancel(rt.fiberId);
    const exit = await fiber.awaitExit();
    expect(events).toEqual(["critical-start", "critical-end failed=0", "delivered=true"]);
    expect(exit._tag).toBe("Failure");
  });

  test("interrupting the parent token interrupts forked children", async () => {
    const root = $makeRootRT();
    let grandchild: $Fiber<number> | null = null;
    const parent = $Fiber.fork(root, async (prt) => {
      grandchild = $Fiber.fork(prt, async (grt) => {
        await $sleep(grt, 60_000);
        return 1;
      });
      await $sleep(prt, 60_000);
      return 2;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await parent.interrupt(root.fiberId);
    const child: $Fiber<number> = grandchild!;
    expect(child.poll()?._tag).toBe("Failure");
    expect(child.rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });

  test("a parent that completes interrupts and awaits its supervised children", async () => {
    const root = $makeRootRT();
    const events: string[] = [];
    let child: $Fiber<number> | null = null;
    const parent = $Fiber.fork(root, (prt) => {
      child = $Fiber.fork(prt, async (crt) => {
        crt.scopes.addFinalizer(() => void events.push("child-finalizer"));
        await $sleep(crt, 60_000);
        return 1;
      });
      return "parent-done";
    });
    expect(await parent.join(root)).toBe("parent-done");
    events.push("parent-exited");
    const forked: $Fiber<number> = child!;
    expect(forked.poll()?._tag).toBe("Failure");
    expect(events).toEqual(["child-finalizer", "parent-exited"]);
  });

  test("$interruptChildren supervises forks of a root context", async () => {
    const root = $makeRootRT();
    const child = $Fiber.fork(root, async (crt) => {
      await $sleep(crt, 60_000);
      return 1;
    });
    await $interruptChildren(root);
    expect(child.poll()?._tag).toBe("Failure");
    await $interruptChildren(root);
  });

  test("forkDetached is not tied to any parent", async () => {
    const root = $makeRootRT();
    let detached: $Fiber<string> | null = null;
    const parent = $Fiber.fork(root, () => {
      detached = $Fiber.forkDetached(async (drt) => {
        await $sleep(drt, 15);
        return "survived";
      });
      return 0;
    });
    await parent.join(root);
    root.token.cancel(1);
    const fiber: $Fiber<string> = detached!;
    expect(fiber.token.parent).toBeNull();
    expect(await fiber.awaitExit()).toEqual({ _tag: "Success", value: "survived" });
  });

  test("forkScoped is interrupted when the enclosing scope closes", async () => {
    const rt = $makeRootRT();
    const events: string[] = [];
    const mark = rt.scopes.mark();
    const fiber = $Fiber.forkScoped(rt, async (crt) => {
      crt.scopes.addFinalizer(() => void events.push("scoped-finalizer"));
      await $sleep(crt, 60_000);
      return 1;
    });
    await Promise.resolve();
    await Promise.resolve();
    await rt.scopes.closeTo(rt, mark, rt.toExit(undefined));
    events.push("scope-closed");
    expect(events).toEqual(["scoped-finalizer", "scope-closed"]);
    expect(fiber.poll()?._tag).toBe("Failure");
    expect(rt.failed).toBe(0);
  });

  test("closing a scope whose forkScoped fiber already finished stays synchronous", async () => {
    const rt = $makeRootRT();
    const fiber = $Fiber.forkScoped(rt, () => 1);
    await fiber.awaitExit();
    expect(rt.scopes.close(rt)).toBeUndefined();
  });

  test("$cancellable stops waiting on interruption and passes values through", async () => {
    const rt = $makeRootRT();
    expect(await $cancellable(rt, Promise.resolve(5))).toBe(5);
    expect(rt.token.listeners.length).toBe(0);
    const waiting = $cancellable(rt, never());
    rt.token.cancel(3);
    expect(await waiting).toBeUndefined();
    expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });

  test("$sleep removes its cancel listener when the timer fires", async () => {
    const rt = $makeRootRT();
    await $sleep(rt, 1);
    expect(rt.token.listeners.length).toBe(0);
    expect(rt.failed).toBe(0);
  });

  test("finished fibers are unlinked from the parent token", async () => {
    const rt = $makeRootRT();
    for (let i = 0; i < 20; i++) await $Fiber.fork(rt, () => i).join(rt);
    expect(rt.token.children.length).toBe(0);
  });
});

describe("raceAll", () => {
  test("the first success wins and every loser is cancelled at once", async () => {
    const rt = $makeRootRT();
    const events: string[] = [];
    const slow = (name: string) => async (crt: $EffectRT) => {
      crt.scopes.addFinalizer(() => void events.push(`${name}-released`));
      await $sleep(crt, 60_000);
      if (crt.failed !== 0) {
        events.push(`${name}-interrupted`);
        return name;
      }
      events.push(`${name}-finished`);
      return name;
    };
    const started = performance.now();
    const winner = await raceAll(rt, [
      slow("a"),
      async (crt) => {
        await $sleep(crt, 5);
        return "fast";
      },
      slow("c"),
    ]);
    expect(winner).toBe("fast");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(events.sort()).toEqual(["a-interrupted", "a-released", "c-interrupted", "c-released"]);
    expect(rt.failed).toBe(0);
    expect(rt.token.children.length).toBe(0);
  });

  test("a failure does not win while another body can still succeed", async () => {
    const rt = $makeRootRT();
    const winner = await raceAll(rt, [
      (crt) => {
        crt.fail(3, "fast failure");
        return "x";
      },
      async (crt) => {
        await $sleep(crt, 5);
        return "slow success";
      },
    ]);
    expect(winner).toBe("slow success");
    expect(rt.failed).toBe(0);
  });

  test("when every body fails the Cause lists all failures in completion order", async () => {
    const rt = $makeRootRT();
    await raceAll<number>(rt, [
      async (crt) => {
        await $sleep(crt, 15);
        crt.fail(1, "slow");
        return 0;
      },
      (crt) => {
        crt.fail(2, "fast");
        return 0;
      },
    ]);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "fast" },
      { _tag: "Fail", error: "slow" },
    ]);
  });

  test("anyAll lists all failures in input order", async () => {
    const rt = $makeRootRT();
    await anyAll<number>(rt, [
      async (crt) => {
        await $sleep(crt, 15);
        crt.fail(1, "slow");
        return 0;
      },
      (crt) => {
        crt.fail(2, "fast");
        return 0;
      },
    ]);
    expect(rt.reasons()).toEqual([
      { _tag: "Fail", error: "slow" },
      { _tag: "Fail", error: "fast" },
    ]);
    const ok = $makeRootRT();
    expect(await anyAll(ok, [(crt) => (crt.fail(1, "e"), 0), () => 7])).toBe(7);
    expect(ok.failed).toBe(0);
  });

  test("raceAllFirst lets a failure win and cancels the rest", async () => {
    const rt = $makeRootRT();
    let loserInterrupted = false;
    await raceAllFirst<number>(rt, [
      (crt) => {
        crt.fail(9, "first exit");
        return 0;
      },
      async (crt) => {
        await $sleep(crt, 60_000);
        loserInterrupted = crt.failed !== 0;
        return 1;
      },
    ]);
    expect(loserInterrupted).toBe(true);
    expect([rt.errTag, rt.errObj]).toEqual([9, "first exit"]);
  });

  test("an empty race or any never completes until the caller is interrupted", async () => {
    for (const run of [raceAll, anyAll, raceAllFirst]) {
      const rt = $makeRootRT();
      let settled = false;
      const pending = run<number>(rt, []).then((value) => {
        settled = true;
        return value;
      });
      await sleepMs(40);
      expect(settled).toBe(false);
      expect(rt.failed).toBe(0);
      rt.token.cancel(77);
      expect(await pending).toBeUndefined();
      expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
      expect(rt.reasons()).toEqual([{ _tag: "Interrupt", fiberId: 77 }]);
    }
  });

  test("an empty race inside a fiber ends when that fiber is interrupted", async () => {
    const root = $makeRootRT();
    const fiber = $Fiber.fork(root, (crt) => anyAll<number>(crt, []));
    await sleepMs(20);
    expect(fiber.poll()).toBeUndefined();
    await fiber.interrupt(root.fiberId);
    const exit = fiber.poll();
    expect(exit !== undefined && exit._tag === "Failure" && exit.cause.reasons).toEqual([
      { _tag: "Interrupt", fiberId: root.fiberId },
    ]);
  });

  test("interrupting the caller interrupts every racer", async () => {
    const root = $makeRootRT();
    const racer = $Fiber.fork(root, (prt) =>
      raceAll(prt, [
        async (crt) => {
          await $sleep(crt, 60_000);
          return 1;
        },
        async (crt) => {
          await $sleep(crt, 60_000);
          return 2;
        },
      ]),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await racer.interrupt(root.fiberId);
    expect(racer.rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });
});

describe("allSettled", () => {
  test("returns every exit in input order without failing the caller", async () => {
    const rt = $makeRootRT();
    const exits = await allSettled<number>(rt, [
      async (crt) => {
        await $sleep(crt, 10);
        return 1;
      },
      (crt) => {
        crt.fail(5, "bad");
        return 0;
      },
      () => {
        throw "defect";
      },
      () => 4,
    ]);
    expect(exits).toEqual([
      { _tag: "Success", value: 1 },
      { _tag: "Failure", cause: { reasons: [{ _tag: "Fail", error: "bad" }] } },
      { _tag: "Failure", cause: { reasons: [{ _tag: "Die", defect: "defect" }] } },
      { _tag: "Success", value: 4 },
    ]);
    expect(rt.failed).toBe(0);
    expect(await allSettled(rt, [])).toEqual([]);
  });
});

describe("forEachConcurrent", () => {
  async function measure(count: number, concurrency: $Concurrency): Promise<{ max: number; out: number[] }> {
    const rt = $makeRootRT();
    let active = 0;
    let max = 0;
    const items = Array.from({ length: count }, (_, i) => i);
    const out = await forEachConcurrent(rt, items, concurrency, async (crt, item) => {
      active++;
      if (active > max) max = active;
      await $sleep(crt, 1 + ((item * 7) % 5));
      active--;
      return item * 2;
    });
    expect(rt.failed).toBe(0);
    return { max, out };
  }

  test("never runs more than `concurrency` tasks at once and keeps input order", async () => {
    for (const concurrency of [1, 2, 3, 8]) {
      const { max, out } = await measure(24, concurrency);
      expect(max).toBe(concurrency);
      expect(out).toEqual(Array.from({ length: 24 }, (_, i) => i * 2));
    }
  });

  test("\"unbounded\", Infinity and a limit above the item count run every item at once", async () => {
    expect((await measure(10, "unbounded")).max).toBe(10);
    expect((await measure(10, Number.POSITIVE_INFINITY)).max).toBe(10);
    expect((await measure(10, 99)).max).toBe(10);
  });

  test("0, -1, 0.5 and 1 resolve to 1 and visit every item one at a time", async () => {
    for (const concurrency of [0, -1, 0.5, 1, Number.NEGATIVE_INFINITY]) {
      expect($resolveConcurrency(concurrency)).toBe(1);
      const { max, out } = await measure(6, concurrency);
      expect(max).toBe(1);
      expect(out).toEqual([0, 2, 4, 6, 8, 10]);
    }
  });

  test("a NaN limit completes: one item at a time, each on its own fiber", async () => {
    const rt = $makeRootRT();
    let calls = 0;
    const single = await forEachConcurrent(rt, [1], Number.NaN, (crt, item) => {
      calls++;
      expect(crt).not.toBe(rt);
      return item + 1;
    });
    expect(single).toEqual([2]);
    expect(calls).toBe(1);
    expect(rt.failed).toBe(0);
    const { max, out } = await measure(5, Number.NaN);
    expect(max).toBe(1);
    expect(out).toEqual([0, 2, 4, 6, 8]);
  });

  test("limit 1 runs on the caller's fiber and pulls the iterator lazily", async () => {
    const rt = $makeRootRT();
    const log: string[] = [];
    let produced = 0;
    function* source(): Generator<number> {
      for (let i = 0; i < 3; i++) {
        log.push(`pull ${i} after ${produced} bodies`);
        yield i;
      }
      log.push(`end after ${produced} bodies`);
    }
    const out = await forEachConcurrent(rt, source(), 1, async (crt, item, index) => {
      expect(crt).toBe(rt);
      await $sleep(crt, 1);
      produced++;
      log.push(`body ${item}@${index}`);
      return item * 10;
    });
    expect(out).toEqual([0, 10, 20]);
    expect(log).toEqual([
      "pull 0 after 0 bodies",
      "body 0@0",
      "pull 1 after 1 bodies",
      "body 1@1",
      "pull 2 after 2 bodies",
      "body 2@2",
      "end after 3 bodies",
    ]);
  });

  test("limit 1 stops at the first failure without closing the iterator", async () => {
    const rt = $makeRootRT();
    let pulls = 0;
    let returned = 0;
    const iterable: Iterable<number> = {
      [Symbol.iterator]: () => ({
        next: () => ({ done: false, value: pulls++ }),
        return: () => {
          returned++;
          return { done: true, value: undefined };
        },
      }),
    };
    const out = await forEachConcurrent(rt, iterable, 1, (crt, item) => {
      if (item === 2) crt.fail(5, "stop");
      return item;
    });
    expect(out).toEqual([0, 1]);
    expect(pulls).toBe(3);
    expect(returned).toBe(0);
    expect(rt.errTag).toBe(5);
    expect(rt.reasons()).toEqual([{ _tag: "Fail", error: "stop" }]);
  });

  test("the parallel branch materializes a non-array iterable before any body starts", async () => {
    const rt = $makeRootRT();
    const log: string[] = [];
    function* source(): Generator<number> {
      for (let i = 0; i < 3; i++) {
        log.push(`pull ${i}`);
        yield i;
      }
    }
    const out = await forEachConcurrent(rt, source(), 2, (_crt, item) => {
      log.push(`body ${item}`);
      return item;
    });
    expect(out).toEqual([0, 1, 2]);
    expect(log.slice(0, 3)).toEqual(["pull 0", "pull 1", "pull 2"]);
    const set = await forEachConcurrent(rt, new Set(["a", "b"]), "unbounded", (_crt, item) => item + "!");
    expect(set).toEqual(["a!", "b!"]);
  });

  test("an empty input returns an empty array", async () => {
    const rt = $makeRootRT();
    expect(await forEachConcurrent(rt, [], 4, () => 1)).toEqual([]);
  });

  test("passes the index and supports sync bodies", async () => {
    const rt = $makeRootRT();
    expect(await forEachConcurrent(rt, ["a", "b", "c"], 2, (_crt, item, index) => `${index}:${item}`)).toEqual([
      "0:a",
      "1:b",
      "2:c",
    ]);
  });

  test("the first failure stops new work, cancels running tasks and fails the caller", async () => {
    const rt = $makeRootRT();
    const started: number[] = [];
    const interrupted: number[] = [];
    const items = Array.from({ length: 20 }, (_, i) => i);
    await forEachConcurrent(rt, items, 3, async (crt, item) => {
      started.push(item);
      if (item === 4) {
        await $sleep(crt, 2);
        crt.fail(13, "item 4 failed");
        return 0;
      }
      await $sleep(crt, item < 3 ? 1 : 60_000);
      if (crt.failed !== 0) interrupted.push(item);
      return item;
    });
    expect(rt.failed).toBe(1);
    expect([rt.errTag, rt.errObj]).toEqual([13, "item 4 failed"]);
    expect(rt.reasons()).toEqual([{ _tag: "Fail", error: "item 4 failed" }]);
    expect(started.length).toBeLessThan(20);
    expect(started).toContain(4);
    expect(interrupted.length).toBe(2);
    expect(rt.token.children.length).toBe(0);
  });

  test("interrupting the caller interrupts the running tasks", async () => {
    const root = $makeRootRT();
    const fiber = $Fiber.fork(root, (prt) =>
      forEachConcurrent(prt, [1, 2, 3, 4, 5, 6], 2, async (crt, item) => {
        await $sleep(crt, 60_000);
        return item;
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fiber.interrupt(root.fiberId);
    expect(fiber.rt.errTag).toBe($ERR_TAG_INTERRUPT);
  });
});
