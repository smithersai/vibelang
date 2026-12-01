import { expect, test } from "bun:test";
import * as Foreign from "../../../experiments/node_modules/effect/dist/index.js";
import type { $EffectBridgeContract } from "../../../typescript/tsc/internal/vibelangaot/spec/runtime-abi";
import { $EffectBridge, EffectBridge, type BridgeExit } from "../src/bridge";
import { $CancelToken, $EffectRT, $ERR_TAG_DIE, $ERR_TAG_INTERRUPT, $ERR_TAG_UNTAGGED, $makeRootRT } from "../src/rt";

const { Cause, Context, Data, Effect, Exit, Fiber, Layer, Scope, Stream } = Foreign;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class MyTaggedError extends Data.TaggedError("MyTaggedError")<{ message: string }> {}

function makeBridge() {
  const bridge = new EffectBridge();
  bridge.registerEffectModule(Foreign);
  return bridge;
}

// The ABI returns opaque values. Narrow at the boundary where Effect's types are available.
function foreignEffect<A, E = never>(value: unknown): Foreign.Effect.Effect<A, E> {
  expect(Effect.isEffect(value)).toBe(true);
  return value as Foreign.Effect.Effect<A, E>;
}

test("detects foreign effects before loading and executes sync and async success through the ABI", async () => {
  let loads = 0;
  const bridge = new EffectBridge({
    loadEffectModule: () => { loads++; return Effect; },
    rtFactory: () => $makeRootRT(),
  });
  const abi: $EffectBridgeContract = bridge;
  const defaultABI: $EffectBridgeContract = $EffectBridge;
  expect(defaultABI).toBe($EffectBridge);
  const rt = $makeRootRT();
  expect(bridge.isForeignEffect(Effect.succeed(1))).toBe(true);
  expect(bridge.isForeignEffect({ _tag: "Success" })).toBe(false);
  expect(bridge.isForeignEffect(null)).toBe(false);
  expect(loads).toBe(0);
  expect(abi.fromEffect4Sync(rt, Effect.succeed(42))).toBe(42);
  expect(abi.fromEffect4Sync(rt, Effect.sync(() => 43))).toBe(43);
  expect(await abi.fromEffect4(rt, Effect.succeed(44))).toBe(44);
  expect(await abi.fromEffect4(rt, Effect.sync(() => 45))).toBe(45);
  expect(await abi.fromEffect4(rt, Effect.promise(async () => 46))).toBe(46);
  expect(Effect.runSync(foreignEffect<number>(abi.toEffect4({
    _tag: "$ColdEffect",
    run: (_rt, env) => env + 1,
  }, 46)))).toBe(47);
  expect(loads).toBe(1);
});

test("collects a real asynchronous Effect stream", async () => {
  const bridge = makeBridge();
  const stream = Stream.fromIterable([1, 2, 3]).pipe(Stream.mapEffect(n =>
    Effect.sleep("1 millis").pipe(Effect.as(n * 2))));
  expect(await bridge.runForeignAsync($makeRootRT(), Stream.runCollect(stream))).toEqual([2, 4, 6]);
});

test("maps typed failures to the AOT error tag and object slots", async () => {
  const bridge = new EffectBridge({
    loadEffectModule: () => Effect,
    tagMapper: error => error instanceof MyTaggedError ? 17 : undefined,
  });
  const error = new MyTaggedError({ message: "bad input" });
  const rt = $makeRootRT();
  expect(bridge.runForeignSync(rt, Effect.fail(error))).toBeUndefined();
  expect(rt.failed).toBe(1);
  expect(rt.errTag).toBe(17);
  expect(rt.errObj).toBe(error);
  expect(rt.defects).toEqual([]);

  const existingTag = { _tag: "Generated", $tag: 31 };
  const asyncRt = $makeRootRT();
  await bridge.runForeignAsync(asyncRt, Effect.fail(existingTag));
  expect(asyncRt.errTag).toBe(31);
  expect(asyncRt.errObj).toBe(existingTag);
});

test("records foreign defects outside the typed error slots", async () => {
  const bridge = makeBridge();
  const defect = new Error("foreign defect");
  const syncRt = $makeRootRT();
  expect(bridge.runForeignSync(syncRt, Effect.die(defect))).toBeUndefined();
  const asyncRt = $makeRootRT();
  await bridge.runForeignAsync(asyncRt, Effect.die(defect));
  for (const rt of [syncRt, asyncRt]) {
    expect(rt.errTag).toBe($ERR_TAG_DIE);
    expect(rt.errObj).toBe(defect);
    expect(rt.toExit(undefined)).toEqual({ _tag: "Failure", cause: { reasons: [{ _tag: "Die", defect }] } });
  }
});

test("preserves failure when a foreign Cause has no reasons", () => {
  const bridge = makeBridge();
  const rt = $makeRootRT();
  expect(bridge.runForeignSync(rt, Effect.failCause(Cause.empty))).toBeUndefined();
  expect(rt.toExit(undefined)._tag).toBe("Failure");
  expect(rt.defects[0]?._tag).toBe("Die");
});

test("preserves all reasons from a foreign compound cause, including explicit interruptors", async () => {
  const bridge = makeBridge();
  const rt = $makeRootRT();
  const first = { $tag: 23, value: "first" };
  const second = { $tag: 24, value: "second" };
  const effect = Effect.failCause(Cause.fromReasons([
    Cause.makeFailReason(first),
    Cause.makeFailReason(second),
    Cause.makeInterruptReason(81),
  ]));
  await bridge.runForeignAsync(rt, effect);
  expect(rt.errTag).toBe($ERR_TAG_INTERRUPT);
  expect(rt.errObj).toBe(undefined);
  expect(rt.toExit(undefined)).toEqual({ _tag: "Failure", cause: { reasons: [
    { _tag: "Fail", error: first },
    { _tag: "Fail", error: second },
    { _tag: "Interrupt", fiberId: 81 },
  ] } });
});

test("interrupts a pending foreign Effect on parent cancellation and waits for Effect cleanup", async () => {
  const bridge = makeBridge();
  const parent = new $CancelToken(10, null);
  const rt = new $EffectRT(11, parent.child(11));
  let cleaned = false;
  let markStarted = (): void => {};
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  // The Effect never completes by itself: only interruption can end it, and the
  // test runner's timeout catches a cancellation that does not arrive.
  const effect = Effect.sync(markStarted).pipe(
    Effect.andThen(Effect.never),
    Effect.ensuring(Effect.sync(() => { cleaned = true; })),
  );
  const running = bridge.runForeignAsync(rt, effect);
  await started;
  expect(cleaned).toBe(false);
  parent.cancel(92);
  expect(await running).toBeUndefined();
  expect(cleaned).toBe(true);
  expect(rt.defects).toEqual([{ _tag: "Interrupt", fiberId: 92 }]);
}, 5000);

test("skips a pre-cancelled Effect and defers cancellation while the AOT runtime is masked", async () => {
  const bridge = makeBridge();
  const rt = $makeRootRT();
  rt.token.cancel(12);
  const unexpected = Effect.die("already cancelled");
  bridge.runForeignSync(rt, unexpected);
  expect(rt.defects).toEqual([{ _tag: "Interrupt", fiberId: 12 }]);
  rt.clear();
  await bridge.runForeignAsync(rt, unexpected);
  expect(rt.defects).toEqual([{ _tag: "Interrupt", fiberId: 12 }]);

  rt.clear();
  rt.uninterruptible++;
  expect(await bridge.runForeignAsync(rt, Effect.sleep("20 millis").pipe(Effect.as(42)))).toBe(42);
  expect(rt.defects).toEqual([]);
  rt.uninterruptible--;
  await bridge.runForeignAsync(rt, unexpected);
  expect(rt.defects).toEqual([{ _tag: "Interrupt", fiberId: 12 }]);
});

test("wraps AOT functions for Effect.gen and Effect.all with a fresh runtime per evaluation", async () => {
  const bridge = makeBridge();
  let runs = 0;
  const runtimes: $EffectRT[] = [];
  const aot = foreignEffect<number>(bridge.toForeignEffect(
    () => ++runs,
    () => {
      const rt = $makeRootRT();
      runtimes.push(rt);
      return rt;
    },
  ));
  const asyncAot = foreignEffect<number>(bridge.toForeignEffect(async () => 20, () => $makeRootRT()));
  const program = Effect.gen(function*() {
    const value = yield* aot;
    const [next, asyncValue] = yield* Effect.all([aot, asyncAot]);
    return [value, next, asyncValue];
  });
  expect(runtimes).toHaveLength(0);
  expect(await Effect.runPromise(program)).toEqual([1, 2, 20]);
  expect(await Effect.runPromise(program)).toEqual([3, 4, 20]);
  expect(new Set(runtimes).size).toBe(4);
  expect(Effect.runSync(aot)).toBe(5);
});

test("foreign catchTag handles typed AOT failures and leaves AOT defects in the defect channel", async () => {
  const bridge = makeBridge();
  const error = new MyTaggedError({ message: "recovered" });
  const typed = foreignEffect<never, MyTaggedError>(bridge.toForeignEffect(rt => {
    rt.fail(17, error);
    return undefined;
  }, () => $makeRootRT()));
  const caught = Effect.catchTag(typed, "MyTaggedError", failed => Effect.succeed(failed.message));
  expect(Effect.runSync(caught)).toBe("recovered");

  const defect = new Error("AOT rejected");
  const rejected = foreignEffect<never>(bridge.toForeignEffect(async () => { throw defect; }, () => $makeRootRT()));
  const exit = await Effect.runPromiseExit(rejected);
  expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
  expect(Exit.isFailure(exit) && exit.cause.reasons.map(reason => reason._tag === "Die" && reason.defect)).toEqual([defect]);
});

test("Effect.race interrupts a losing AOT function and waits for scoped cleanup", async () => {
  const bridge = makeBridge();
  let runtime: $EffectRT | undefined;
  let cleanupExit: BridgeExit<unknown> | undefined;
  const aot = foreignEffect<number>(bridge.toForeignEffect(async rt => {
    rt.scopes.push(async exit => {
      await sleep(5);
      cleanupExit = exit;
    });
    return bridge.runForeignAsync<number>(rt, Effect.never);
  }, () => (runtime = $makeRootRT())));

  const winner = Effect.sleep("15 millis").pipe(Effect.as("winner"));
  expect(await Effect.runPromise(Effect.race(aot, winner))).toBe("winner");
  expect(runtime?.token.isCancelled()).toBe(true);
  expect(cleanupExit?._tag).toBe("Failure");
  expect(cleanupExit?._tag === "Failure" && cleanupExit.cause.reasons.map(reason => reason._tag)).toEqual(["Interrupt"]);
});

test("foreign fiber interruption retains a defect from AOT cancellation cleanup", async () => {
  const bridge = makeBridge();
  const defect = new Error("AOT cleanup");
  const aot = foreignEffect<void>(bridge.toForeignEffect(async rt => {
    rt.scopes.push(() => rt.die(defect));
    await bridge.runForeignAsync(rt, Effect.never);
  }, () => $makeRootRT()));
  const fiber = Effect.runFork(aot);
  await Effect.runPromise(Fiber.interrupt(fiber));
  const exit = fiber.pollUnsafe();
  if (!exit || !Exit.isFailure(exit)) throw new Error("expected an interrupted fiber");
  expect(Cause.hasInterrupts(exit.cause)).toBe(true);
  expect(exit.cause.reasons.some(reason => reason._tag === "Die" && reason.defect === defect)).toBe(true);
});

test("bridges Context services both ways and closes scoped Layer.effect resources in AOT LIFO order", async () => {
  const bridge = makeBridge();
  const Input = Context.Service<number>("test/Input");
  const Output = Context.Service<number>("test/Output");
  const rt = $makeRootRT();
  const events: string[] = [];
  const failure = new MyTaggedError({ message: "AOT scope failed" });
  const start = rt.scopes.mark();
  rt.scopes.push(() => { events.push("outer"); });

  const readInput = foreignEffect<number>(bridge.toForeignEffect(
    () => 21,
    services => {
      expect(services[Input.key]).toBe(21);
      expect(services["local"]).toBe("override");
      return $makeRootRT();
    },
    { local: "override" },
  ));
  const layer = Layer.effect(Output, Effect.gen(function*() {
    const scope = yield* Effect.scope;
    yield* Scope.addFinalizerExit(scope, exit => Effect.sync(() => {
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons[0]).toMatchObject({ _tag: "Fail", error: failure });
      }
      events.push(`layer:${exit._tag}`);
    }));
    const input = yield* Input;
    return input + (yield* readInput);
  }));
  const context = bridge.bridgeServiceMap({ [Input.key]: 21, local: "foreign" });
  expect(bridge.runForeignSync(rt, Input, context)).toBe(21);
  const output = await bridge.buildForeignLayer(layer, rt, context);
  expect(output[Output.key]).toBe(42);
  expect(await bridge.runForeignAsync(rt, Output, output)).toBe(42);

  rt.scopes.push(() => { events.push("inner"); });
  expect(events).toEqual([]);
  rt.fail(17, failure);
  await rt.scopes.closeTo(rt, start, rt.toExit(undefined));
  expect(events).toEqual(["inner", "layer:Failure", "outer"]);
  expect(rt.errObj).toBe(failure);
  expect(rt.scopes.mark()).toBe(start);
});

test("a failed Layer closes partial acquisitions immediately and records the failure once", async () => {
  const bridge = makeBridge();
  const Service = Context.Service<void>("test/FailedLayer");
  const rt = $makeRootRT();
  const error = new MyTaggedError({ message: "acquisition failed" });
  let closed = 0;
  const layer = Layer.effect(Service, Effect.gen(function*() {
    const scope = yield* Effect.scope;
    yield* Scope.addFinalizerExit(scope, exit => Effect.sync(() => {
      if (Exit.isFailure(exit)) closed++;
    }));
    return yield* Effect.fail(error);
  }));
  const start = rt.scopes.mark();
  expect(await bridge.buildForeignLayer(layer, rt)).toBeUndefined();
  expect(closed).toBe(1);
  expect(rt.errTag).toBe($ERR_TAG_UNTAGGED);
  expect(rt.errObj).toBe(error);
  expect(rt.toExit(undefined)).toEqual({ _tag: "Failure", cause: { reasons: [{ _tag: "Fail", error }] } });
  expect(rt.scopes.mark()).toBe(start);
});

test("interrupting a Layer build releases partial acquisitions before returning", async () => {
  const bridge = makeBridge();
  const Service = Context.Service<void>("test/InterruptedLayer");
  const rt = $makeRootRT();
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let cleaned = false;
  const layer = Layer.effect(Service, Effect.gen(function*() {
    yield* Effect.addFinalizer(() => Effect.sync(() => { cleaned = true; }));
    yield* Effect.sync(markReady);
    return yield* Effect.never;
  }));
  const start = rt.scopes.mark();
  const pending = bridge.buildForeignLayer(layer, rt);
  await ready;
  rt.token.cancel(32);
  expect(await pending).toBeUndefined();
  expect(rt.defects).toEqual([{ _tag: "Interrupt", fiberId: 32 }]);
  expect(cleaned).toBe(true);
  expect(rt.scopes.mark()).toBe(start);
});
