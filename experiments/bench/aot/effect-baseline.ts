// Exact apples-to-apples Vanilla Effect 4.1.6 counterpart of bench_suite.vibe!
import { Context, Data, Effect, Layer, ManagedRuntime } from "effect";

interface User {
  readonly id: number;
  readonly name: string;
  readonly role: string;
}

class Unauthorized extends Data.TaggedError("Unauthorized")<{ readonly token: string }> {}
class NotFound extends Data.TaggedError("NotFound")<{ readonly id: number }> {}
class ValidationError extends Data.TaggedError("ValidationError")<{ readonly field: string }> {}

class Users extends Context.Service<
  Users,
  { readonly find: (id: number) => Effect.Effect<User, NotFound> }
>()("bench/Users") {}

class Audit extends Context.Service<
  Audit,
  { readonly record: (msg: string) => Effect.Effect<number> }
>()("bench/Audit") {}

let auditSeq = 0;
let releasedCount = 0;

const UsersLive = Layer.succeed(Users, {
  find: (id: number) =>
    id === 999
      ? Effect.fail(new NotFound({ id }))
      : Effect.succeed({ id, name: "ada", role: "eng" }),
});

const AuditLive = Layer.succeed(Audit, {
  record: (_msg: string) => Effect.sync(() => { auditSeq = auditSeq + 1; return auditSeq; }),
});

const AppLive = Layer.merge(UsersLive, AuditLive);
const runtime = ManagedRuntime.make(AppLive);

const authenticate = Effect.fnUntraced(function* (token: string) {
  if (token !== "Bearer secret") return yield* Effect.fail(new Unauthorized({ token }));
  return 1;
});

const parseUserId = Effect.fnUntraced(function* (path: string) {
  if (!path.startsWith("/users/")) return yield* Effect.fail(new NotFound({ id: -1 }));
  const id = Number(path.slice(7));
  if (!(id >= 0)) return yield* Effect.fail(new ValidationError({ field: "id" }));
  return id;
});

const handleRequest = Effect.fnUntraced(
  function* (token: string, path: string) {
    yield* authenticate(token);
    const id = yield* parseUserId(path);
    const users = yield* Users;
    const user = yield* users.find(id);
    const audit = yield* Audit;
    const seq = yield* audit.record(user.name);
    return `${user.id}:${user.name}:${seq}`;
  },
  Effect.catchTags({
    Unauthorized: () => Effect.succeed("401"),
    NotFound: () => Effect.succeed("404"),
    ValidationError: () => Effect.succeed("400"),
  }),
);

function deepChain(n: number): Effect.Effect<number, never, Users> {
  return Effect.gen(function* () {
    if (n <= 0) {
      const u = yield* Users;
      const user = yield* u.find(0).pipe(
        Effect.catchTag("NotFound", () => Effect.succeed({ id: 0, name: "root", role: "admin" })),
      );
      return user.id;
    }
    const prev = yield* deepChain(n - 1);
    return prev + n;
  });
}

const stepWithError = Effect.fnUntraced(function* (x: number) {
  if ((x & 3) === 0) return yield* Effect.fail(new NotFound({ id: x }));
  return x * 3 + 1;
});

const errorLoop = Effect.fnUntraced(function* (iters: number) {
  let acc = 0;
  for (let i = 0; i < iters; i++) {
    const v = yield* stepWithError(i).pipe(
      Effect.catchTag("NotFound", (e) => Effect.succeed(e.id + 1)),
    );
    acc = acc + v;
  }
  return acc;
});

const scopedOp = Effect.fnUntraced(function* (id: number) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const res = yield* Effect.acquireRelease(
        Effect.sync(() => ({ handle: id, active: true })),
        (r) => Effect.sync(() => { r.active = false; releasedCount = releasedCount + 1; }),
      );
      return (res.handle * 3 + 7) & 65535;
    }),
  );
});

function fibWork(n: number): number {
  let a = 0;
  let b = 1;
  for (let i = 0; i < n; i++) {
    const t = (a + b) | 0;
    a = b;
    b = t;
  }
  return a;
}

const cpuChunk = (seed: number, work: number) =>
  Effect.sync(() => {
    let sum = 0;
    for (let i = 0; i < work; i++) {
      sum = (sum + fibWork(30 + ((seed + i) & 7))) | 0;
    }
    return sum;
  });

const parallelCpu = Effect.fnUntraced(function* (work: number) {
  const results = yield* Effect.all(
    [
      cpuChunk(0, work),
      cpuChunk(1, work),
      cpuChunk(2, work),
      cpuChunk(3, work),
      cpuChunk(4, work),
      cpuChunk(5, work),
      cpuChunk(6, work),
      cpuChunk(7, work),
    ],
    { concurrency: "unbounded" },
  );
  let total = 0;
  for (let i = 0; i < 8; i++) {
    total = (total + results[i]!) | 0;
  }
  return total;
});

async function main() {
  for (let w = 0; w < 200; w++) {
    await runtime.runPromise(handleRequest("Bearer secret", "/users/42"));
  }
  // B1b (50k scaled to ns/op so run finishes fast; also verify exact checksums on 200k? Let's run full 200k so checksums match 100%!)
  let t0 = performance.now();
  let lastReq = "";
  let lenSum = 0;
  for (let i = 0; i < 200000; i++) {
    const p = (i & 1) === 0 ? "/users/42" : "/users/43";
    lastReq = runtime.runSync(handleRequest("Bearer secret", p));
    lenSum = lenSum + lastReq.length;
  }
  let dt1 = performance.now() - t0;
  console.log("B1b req happy (200k)      ms=", dt1.toFixed(2), "ns/op=", ((dt1 * 1e6) / 200000).toFixed(2), "sample=", lastReq, "chk=", lenSum);

  t0 = performance.now();
  let lastErr = "";
  let errLenSum = 0;
  for (let i = 0; i < 200000; i++) {
    const p = (i & 1) === 0 ? "/users/999" : "/missing";
    lastErr = runtime.runSync(handleRequest("Bearer secret", p));
    errLenSum = errLenSum + lastErr.length;
  }
  let dt2 = performance.now() - t0;
  console.log("B1c req error 404 (200k)  ms=", dt2.toFixed(2), "ns/op=", ((dt2 * 1e6) / 200000).toFixed(2), "sample=", lastErr, "chk=", errLenSum);

  t0 = performance.now();
  let last401 = "";
  let err401Sum = 0;
  for (let i = 0; i < 200000; i++) {
    const tok = (i & 1) === 0 ? "Bearer bad" : "Bearer nope";
    last401 = runtime.runSync(handleRequest(tok, "/users/42"));
    err401Sum = err401Sum + last401.length;
  }
  let dt2b = performance.now() - t0;
  console.log("B1d req error 401 (200k)  ms=", dt2b.toFixed(2), "ns/op=", ((dt2b * 1e6) / 200000).toFixed(2), "sample=", last401, "chk=", err401Sum);

  t0 = performance.now();
  let chainSum = 0;
  let lastChain = 0;
  for (let i = 0; i < 200000; i++) {
    const depth = 16 + ((chainSum ^ i) & 7);
    lastChain = runtime.runSync(deepChain(depth));
    chainSum = (chainSum + lastChain) | 0;
  }
  let dt3 = performance.now() - t0;
  console.log("B2 deepChain(16..23 200k) ms=", dt3.toFixed(2), "ns/op=", ((dt3 * 1e6) / 200000).toFixed(2), "sample=", lastChain, "chk=", chainSum);

  t0 = performance.now();
  let loopSum = 0;
  let lastLoop = 0;
  for (let i = 0; i < 50000; i++) {
    const cnt = 96 + ((loopSum ^ i) & 7);
    lastLoop = runtime.runSync(errorLoop(cnt));
    loopSum = (loopSum + lastLoop) | 0;
  }
  let dt4 = performance.now() - t0;
  console.log("B3 errorLoop(96..103 50k) ms=", dt4.toFixed(2), "ns/op=", ((dt4 * 1e6) / 50000).toFixed(2), "sample=", lastLoop, "chk=", loopSum);

  t0 = performance.now();
  let scopeSum = 0;
  let lastScope = 0;
  for (let i = 0; i < 200000; i++) {
    lastScope = runtime.runSync(scopedOp((scopeSum ^ i) & 1023));
    scopeSum = (scopeSum + lastScope) | 0;
  }
  let dt5 = performance.now() - t0;
  console.log("B4 scopedOp (200k)        ms=", dt5.toFixed(2), "ns/op=", ((dt5 * 1e6) / 200000).toFixed(2), "sample=", lastScope, "chk=", scopeSum, "released=", releasedCount);

  for (let w = 0; w < 3; w++) {
    await runtime.runPromise(parallelCpu(50000));
  }
  t0 = performance.now();
  let parLast = 0;
  let parSum = 0;
  for (let i = 0; i < 20; i++) {
    parLast = await runtime.runPromise(parallelCpu(50000));
    parSum = (parSum + parLast) | 0;
  }
  let dt6 = performance.now() - t0;
  console.log("B5a parallelCpu(8x50k)    ms=", dt6.toFixed(2), "ns/op=", ((dt6 * 1e6) / 20).toFixed(2), "sample=", parLast, "chk=", parSum);

  t0 = performance.now();
  let parBigLast = 0;
  let parBigSum = 0;
  for (let i = 0; i < 5; i++) {
    parBigLast = await runtime.runPromise(parallelCpu(250000));
    parBigSum = (parBigSum + parBigLast) | 0;
  }
  let dt7 = performance.now() - t0;
  console.log("B5b parallelCpu(8x250k)   ms=", dt7.toFixed(2), "ns/op=", ((dt7 * 1e6) / 5).toFixed(2), "sample=", parBigLast, "chk=", parBigSum);

  await runtime.dispose();
}

await main();
