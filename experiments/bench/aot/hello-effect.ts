import { Context, Data, Effect, Layer, ManagedRuntime } from "effect";

class EmptyName extends Data.TaggedError("EmptyName")<{ readonly reason: string }> {}
class Greeter extends Context.Service<Greeter, { readonly prefix: () => Effect.Effect<string> }>()("hello/Greeter") {}

const GreeterLive = Layer.succeed(Greeter, {
  prefix: () => Effect.succeed("Hello"),
});

const greet = Effect.fnUntraced(function* (name: string) {
  if (name === "") return yield* Effect.fail(new EmptyName({ reason: "blank" }));
  const g = yield* Greeter;
  const p = yield* g.prefix();
  return `${p}, ${name}!`;
});

const program = greet("VibeLang").pipe(
  Effect.catchTag("EmptyName", () => Effect.succeed("fallback")),
);

const rt = ManagedRuntime.make(GreeterLive);
console.log(rt.runSync(program));
await rt.dispose();
