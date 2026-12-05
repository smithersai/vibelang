package rtlib

// AdoptHead opens $adopt, which maps a foreign failure value to a declared
// error class. bunemit writes one test per `error` declaration after it,
// then Bridge. A nullish or primitive payload has no tag and stays untagged.
const AdoptHead = `function $adopt(e: unknown): $AnyError {
  const tag = typeof e === "object" && e !== null ? (e as { _tag?: unknown })._tag : undefined;
`

// Bridge is the Effect 4 interop adapter, emitted only when the program uses a
// foreign Effect value. An interrupt of the calling fiber aborts the foreign
// run through the runner's AbortSignal and keeps the interruptor's fiber id.
const Bridge = `  return new $Defect($ERR_TAG_UNTAGGED, e);
}
// Translates a foreign Exit into the direct-style error slot.
function $bridgeExit<A>(rt: $EffectRT, exit: $FX.Exit.Exit<A, unknown>): A {
  if ($FX.Exit.isSuccess(exit)) return exit.value;
  for (const reason of exit.cause.reasons) {
    if (reason._tag === "Fail") rt.fail($adopt(reason.error));
    else if (reason._tag === "Die") rt.die(reason.defect);
    else rt.raiseInterrupt(typeof reason.fiberId === "number" ? reason.fiberId | 0 : rt.fiberId);
  }
  if (rt.failed === 0) rt.die(new Error("a foreign Effect failed without a Cause reason"));
  return undefined as never;
}
function $bridgeSync<A>(rt: $EffectRT, eff: $FX.Effect.Effect<A, unknown>): A {
  return $bridgeExit(rt, $FX.Effect.runSyncExit(eff));
}
// Runs a foreign effect to its Exit. Interrupting rt aborts the run. ctx, when given, supplies
// the services the foreign effect requires.
async function $bridgeAsync<A>(rt: $EffectRT, eff: $FX.Effect.Effect<A, unknown>, ctx?: $FX.Context.Context<never>): Promise<A> {
  const ctl = new AbortController();
  rt.wake = (): void => { rt.wake = $noop; ctl.abort(); };
  rt.park();
  const exit = await $FX.Effect.runPromiseExit(ctx === undefined ? eff : $FX.Effect.provideContext(eff, ctx), { signal: ctl.signal });
  rt.wake = $noop;
  // An aborted run reports an anonymous interrupt: rt already holds the real one.
  if (ctl.signal.aborted && rt.failed !== 0) return undefined as never;
  return $bridgeExit(rt, exit);
}
function $force<A>(rt: $EffectRT, env: $Env, v: A | $ColdEffect<A> | $FX.Effect.Effect<A, unknown>): A | Promise<A> {
  if (v instanceof $ColdEffect) return v.run(rt, env);
  return $FX.Effect.isEffect(v) ? $bridgeAsync(rt, v) : v;
}
// Forces v where the caller cannot suspend. An effect that suspends there is a defect.
function $forceSync<A>(rt: $EffectRT, env: $Env, v: A | $ColdEffect<A> | $FX.Effect.Effect<A, unknown>): A {
  const out = v instanceof $ColdEffect ? v.run(rt, env) : $FX.Effect.isEffect(v) ? $bridgeSync(rt, v) : v;
  if (out instanceof Promise) {
    out.then($noop, $noop);
    rt.die(new Error("an asynchronous effect ran where it cannot suspend"));
    return undefined as never;
  }
  return out as A;
}
`
