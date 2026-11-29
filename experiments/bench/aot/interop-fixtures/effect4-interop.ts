import assert from "node:assert/strict";
import * as Foreign from "effect";
import effectPackage from "effect/package.json";
import {
  $allocFiberId,
  $CancelToken,
  $computeWireLayout,
  $EffectBridge,
  $EffectRT,
  $Fiber,
  $SABCodec,
  $ScopeStack,
} from "../../../../packages/aot-runtime/src/index.ts";
import type { BridgeServices } from "../../../../packages/aot-runtime/src/index.ts";

const { Context, Deferred, Effect, Layer, Stream } = Foreign;
type InputValue = { readonly base: number };
const Input = Context.Service<InputValue>("aot-e2e/Input");
const Multiplier = Context.Service<{ readonly factor: number }>("aot-e2e/Multiplier");

class InteropRuntime extends $EffectRT {
  constructor(readonly services: BridgeServices) {
    const id = $allocFiberId();
    super(id, new $CancelToken(id, null));
  }
}

function asEffect<A, R = never>(value: unknown): Foreign.Effect.Effect<A, never, R> {
  assert.ok(Effect.isEffect(value));
  return value as Foreign.Effect.Effect<A, never, R>;
}

async function verifyColdLayerAndStream() {
  const events: string[] = [];
  const runtimes: InteropRuntime[] = [];
  const layer = Layer.effect(Multiplier, Effect.gen(function* () {
    const { base } = yield* Input;
    events.push(`layer:${base}`);
    yield* Effect.addFinalizer(() => Effect.sync(() => { events.push(`release layer:${base}`); }));
    return { factor: base + 1 };
  }));

  const cold = asEffect<number, InputValue>($EffectBridge.toForeignEffect<number, InteropRuntime>(async (rt) => {
    const input = rt.services[Input.key];
    assert.ok(typeof input === "object" && input !== null && "base" in input && typeof input.base === "number");
    assert.ok(rt.scopes instanceof $ScopeStack);
    const label = `base=${input.base} λ`;
    rt.scopes.push(() => { events.push(`release outer:${input.base}`); });
    const services = await $EffectBridge.buildForeignLayer(layer, rt, rt.services);
    assert.equal(rt.failed, 0, "foreign layer must build with the AOT service map");
    rt.scopes.push(() => { events.push(`release inner:${input.base}`); });
    const context = $EffectBridge.bridgeServiceMap(services);

    const fiber = $Fiber.fork(rt, async (childRT) => {
      childRT.scopes.push(() => { events.push(`release child:${input.base}`); });
      const values = await $EffectBridge.runForeignAsync<readonly number[]>(childRT, Effect.gen(function* () {
        const { factor } = yield* Multiplier;
        return yield* Stream.runCollect(Stream.fromIterable([factor, 2 * factor, 3 * factor]));
      }), context);
      assert.equal(childRT.failed, 0, "stream must collect using the foreign Context");

      const value = values.reduce((sum, n) => sum + n, 0);
      const layout = $computeWireLayout("StreamResult", 17, [
        { name: "value", typeText: "int32" },
        { name: "label", typeText: "string" },
      ]);
      const buffer = new SharedArrayBuffer(128);
      const writer = new $SABCodec(buffer);
      writer.arena = layout.byteSize;
      writer.encode(layout, 0, { $tag: 17, value, label });
      const decoded = new $SABCodec(buffer).decode(layout, 0);
      assert.deepEqual(decoded, { $tag: 17, value, label });
      return value;
    });
    const result = await fiber.join(rt);
    assert.equal(rt.failed, 0, "AOT child must complete without a defect");
    return result;
  }, services => {
    const runtime = new InteropRuntime(services);
    runtimes.push(runtime);
    return runtime;
  }));

  assert.deepEqual(runtimes, []);
  assert.deepEqual(events, []);
  const run = (base: number) => Effect.runPromise(Effect.provideService(cold, Input, { base }));
  const results = [await run(2), await run(6)];
  assert.deepEqual(results, [18, 42]);
  assert.equal(new Set(runtimes).size, 2);
  assert.deepEqual(runtimes.map(rt => rt.scopes.mark()), [0, 0]);
  assert.deepEqual(events, [2, 6].flatMap(base => [
    `layer:${base}`, `release child:${base}`, `release inner:${base}`, `release layer:${base}`, `release outer:${base}`,
  ]));
  return { results, events };
}

async function verifyRaceCancellation() {
  const started = Deferred.makeUnsafe<void>();
  const events: string[] = [];
  const loser = asEffect<string>($EffectBridge.toForeignEffect(async (rt) => {
    rt.scopes.push(() => { events.push("release outer"); });
    rt.scopes.push(async (exit) => {
      await Promise.resolve();
      assert.equal(exit._tag, "Failure");
      assert.deepEqual(exit.cause.reasons.map(reason => reason._tag), ["Interrupt"]);
      events.push("release inner");
    });
    const sleep = Effect.gen(function* () {
      events.push("sleep started");
      yield* Deferred.succeed(started, undefined);
      yield* Effect.sleep("30 seconds");
      events.push("sleep completed");
    });
    await $EffectBridge.fromEffect4(rt, Effect.onExit(sleep, exit => Effect.sync(() => {
      assert.equal(exit._tag, "Failure");
      assert.deepEqual(exit.cause.reasons.map(reason => reason._tag), ["Interrupt"]);
      events.push("sleep interrupted");
    })));
    assert.equal(rt.failed, 1);
    assert.equal(rt.token.isCancelled(), true);
    assert.deepEqual(rt.defects, [{ _tag: "Interrupt", fiberId: rt.token.interruptorId }]);
    events.push("AOT interrupted");
    return "loser";
  }, services => new InteropRuntime(services)));

  const winner = Effect.gen(function* () {
    yield* Deferred.await(started);
    return "winner";
  });
  const result = await Effect.runPromise(Effect.race(loser, winner));
  assert.equal(result, "winner");
  assert.deepEqual(events, ["sleep started", "sleep interrupted", "AOT interrupted", "release inner", "release outer"]);
  return { result, events };
}

assert.equal(effectPackage.version, "4.1.6");
$EffectBridge.registerEffectModule(Foreign);
console.log(JSON.stringify({
  effect: effectPackage.version,
  cold: await verifyColdLayerAndStream(),
  race: await verifyRaceCancellation(),
}));
