// 22 Language-Neutral Coding Benchmark Tasks:
// - 18 stratified tasks from benchmark-30 (3 per category x 6 categories), rewritten to be 100% syntax-neutral!
// - 4 HARD multi-subsystem composite Effect engineering tasks (50-100 lines each)!
import { TASKS as B30 } from "../index.mjs"

const b30Map = new Map(B30.map(t => [t.id, t]))

export const BENCH_TASKS = [
  // ── Category 1: Typed Errors & Recovery ──
  {
    id: "err-02-selective-match",
    category: "typed-errors",
    tier: "standard",
    prompt: `Define three tagged errors: NotFound { id: string }, RateLimited { retryAfter: number }, and AuthDenied { role: string }.
Write an effectful function callApi(kind: "nf" | "rl" | "auth") that fails with NotFound({ id: "u1" }) for "nf", RateLimited({ retryAfter: 5 }) for "rl", and AuthDenied({ role: "guest" }) for "auth".
Write an effectful function handle(kind) whose error channel is narrowed to ONLY AuthDenied: recover NotFound to "missing" and RateLimited to \`retry:\${e.retryAfter}\`, while re-failing AuthDenied typed.
Export run() that calls handle("nf"), handle("rl"), and handle("auth"), recovering any remaining AuthDenied to \`denied:\${e.role}\`, and returns the 3-element string array.`,
    expectedOutput: b30Map.get("err-02-selective-match").expectedOutput,
  },
  {
    id: "err-03-retry-transient",
    category: "typed-errors",
    tier: "standard",
    prompt: `Define two tagged errors: Unavailable { attempt: number } and InvalidInput { field: string }.
In exported run():
1. Create a stateful flaky effect that increments transientAttempts (starting at 0), fails with Unavailable({ attempt: transientAttempts }) while transientAttempts < 3, and returns \`ok-on-\${transientAttempts}\` on attempt 3. Retry it up to 3 times ONLY while the error is an instance of Unavailable, saving the result as okValue.
2. Create a stateful bad effect that increments permanentAttempts (starting at 0) and always fails with InvalidInput({ field: "email" }). Retry it with the exact same policy (up to 3 times ONLY while error is Unavailable), then recover the failure to "stopped".
Return { okValue, transientAttempts, permanentAttempts }.`,
    expectedOutput: b30Map.get("err-03-retry-transient").expectedOutput,
  },
  {
    id: "err-05-exit-inspection",
    category: "typed-errors",
    tier: "standard",
    prompt: `Define tagged error Boom { code: number }.
Write an effectful function compute(shouldFail: boolean) that fails with Boom({ code: 500 }) when shouldFail is true, else returns 42.
Write an effectful function audit(shouldFail: boolean) that captures the Exit of compute(shouldFail) and inspects it:
- on success, return { status: "ok", value }
- on failure, return { status: "failed", empty: cause.reasons.length === 0 }
Export run() returning [audit(false), audit(true)].`,
    expectedOutput: b30Map.get("err-05-exit-inspection").expectedOutput,
  },

  // ── Category 2: Services & Layers ──
  {
    id: "svc-02-composed-layers",
    category: "services-layers",
    tier: "standard",
    prompt: `Define two services:
- Prefix with readonly property value: string
- Formatter with method format(msg: string) returning an infallible Effect<string>
Build PrefixLive providing { value: "[SYS]" }, build FormatterLive as an effectful layer that reads Prefix and formats msg as \`\${p.value} \${msg}\`, and compose them into AppLive.
Export run() that provides AppLive, looks up Formatter, calls format("ready"), and returns { formatted: "[SYS] ready" }.`,
    expectedOutput: b30Map.get("svc-02-composed-layers").expectedOutput,
  },
  {
    id: "svc-04-reference-default",
    category: "services-layers",
    tier: "standard",
    prompt: `Define a reference service FeatureFlags with shape { readonly beta: boolean } and default value () => ({ beta: false }).
In exported run():
1. Read FeatureFlags.beta without providing any layer and store as defaultBeta.
2. Inside a locally scoped override providing FeatureFlags = { beta: true }, read FeatureFlags.beta and store as overrideBeta.
Return { defaultBeta, overrideBeta }.`,
    expectedOutput: b30Map.get("svc-04-reference-default").expectedOutput,
  },
  {
    id: "svc-05-test-layer-swap",
    category: "services-layers",
    tier: "standard",
    prompt: `Define tagged error CacheMiss { id: string }, service Cache with get(id: string) returning string or failing with CacheMiss, and service Db with infallible get(id: string) returning string.
Write effectful loadProfile(id: string) that reads Cache and Db, calls cache.get(id), and falls back to db.get(id) on failure.
In exported run(), create dbLayer returning \`db:\${id}\`, hitLayer returning \`cached:\${id}\`, and missLayer failing with CacheMiss({ id }). Run loadProfile("u1") under dbLayer + hitLayer (as hitPath) and under dbLayer + missLayer (as missPath), returning { hitPath, missPath }.`,
    expectedOutput: b30Map.get("svc-05-test-layer-swap").expectedOutput,
  },

  // ── Category 3: Structured Concurrency ──
  {
    id: "conc-02-try-race-cancel",
    category: "structured-concurrency",
    tier: "standard",
    prompt: `In exported run():
Track let loserInterrupted = false.
Create a fast effect that sleeps "5 millis" and returns "fast".
Create a slow effect that sleeps "5 seconds" and returns "slow", with an interruption hook that sets loserInterrupted = true when interrupted.
Race fast and slow concurrently (first to finish wins and cancels the loser), and return { winner, loserInterrupted }.`,
    expectedOutput: b30Map.get("conc-02-try-race-cancel").expectedOutput,
  },
  {
    id: "conc-03-try-all-settled",
    category: "structured-concurrency",
    tier: "standard",
    prompt: `Define tagged error BadItem { id: number }.
Write effectful work(n: number) that fails with BadItem({ id: n }) if n === 20, else returns n.
In exported run(), execute work(10), work(20), and work(30) concurrently without aborting on error (capturing each result as an Exit).
Collect all success values into successes: number[] (in order) and count failures into failures: number. Return { successes, failures }.`,
    expectedOutput: b30Map.get("conc-03-try-all-settled").expectedOutput,
  },
  {
    id: "conc-04-for-concurrent-bounded",
    category: "structured-concurrency",
    tier: "standard",
    prompt: `In exported run():
Process items = [1, 2, 3, 4, 5, 6] concurrently with a strict maximum concurrency bound of 2.
Track active (increment on start, decrement on finish), peak (max observed active), and processed (count of processed items > 0), sleeping "5 millis" inside each item's work.
Return { processed, respectedBound: peak <= 2 }.`,
    expectedOutput: b30Map.get("conc-04-for-concurrent-bounded").expectedOutput,
  },

  // ── Category 4: Resource Safety & Streams ──
  {
    id: "res-01-scoped-acquire-release",
    category: "resources-streams",
    tier: "standard",
    prompt: `Define tagged error WorkFailed { reason: string }.
Write effectful withHandle(name: string, shouldFail: boolean, log: string[]) that creates a scoped region and acquires a resource:
- acquire pushes \`acquire:\${name}\` to log and returns name
- release pushes \`release:\${id}\` to log
Inside the scope, if shouldFail is true fail with WorkFailed({ reason: "boom" }); otherwise push \`use:\${h}\` to log and return h.
In exported run(), run withHandle("h1", false, okEvents) and run withHandle("h2", true, errEvents) recovering the error to its _tag (stored as errTag).
Return { okEvents, errEvents, errTag }.`,
    expectedOutput: b30Map.get("res-01-scoped-acquire-release").expectedOutput,
  },
  {
    id: "res-03-uninterruptible-restore",
    category: "resources-streams",
    tier: "standard",
    prompt: `In exported run():
Maintain steps: string[] = [].
Enter an uninterruptible region: push "enter", then inside a restored (interruptible) inner region sleep "1 millis" and push "restored", then after the restored region push "commit".
Return { steps }.`,
    expectedOutput: b30Map.get("res-03-uninterruptible-restore").expectedOutput,
  },
  {
    id: "res-04-producer-stream",
    category: "resources-streams",
    tier: "standard",
    prompt: `Create a stream/producer integers(max: number) emitting 1 through max inclusive.
In exported run(), consume integers(20) element by element, skipping odd numbers, pushing even numbers into collected: number[], and stopping consumption immediately once collected.length === 3.
Return { collected }.`,
    expectedOutput: b30Map.get("res-04-producer-stream").expectedOutput,
  },

  // ── Category 5: Platform & Boundary Soundness ──
  {
    id: "plat-01-json-parse-bridge",
    category: "platform-boundaries",
    tier: "standard",
    prompt: `Define tagged error InvalidJson { raw: string }.
Write effectful safeParse(raw: string) that safely wraps JSON.parse(raw) into an Effect, mapping any thrown error to InvalidJson({ raw }).
In exported run(), run safeParse('{"a":1}') as ok, and run safeParse("{bad") recovering the error to e._tag as bad.
Return { ok, bad }.`,
    expectedOutput: b30Map.get("plat-01-json-parse-bridge").expectedOutput,
  },
  {
    id: "plat-03-config-provider-no-process",
    category: "platform-boundaries",
    tier: "standard",
    prompt: `In exported run():
Build a ConfigProvider layer from { APP_ENV: "staging" } (do NOT read process.env).
Inside that provider, read string config "APP_ENV" with default "dev" as env, and string config "APP_REGION" with default "us-east" as region.
Return { env, region }.`,
    expectedOutput: b30Map.get("plat-03-config-provider-no-process").expectedOutput,
  },
  {
    id: "plat-05-promise-bridge-typed",
    category: "platform-boundaries",
    tier: "standard",
    prompt: `Define tagged error UpstreamError { id: string; message: string }.
Write a plain function fetchToken(id: string): Promise<string> returning Promise.resolve("tok:1") if id === "1" else Promise.reject("bad").
Write effectful getToken(id: string) bridging fetchToken(id) into an Effect, mapping rejection cause to UpstreamError({ id, message: String(cause) }).
In exported run(), run getToken("1") as ok, and run getToken("2") recovering the error to \`\${e._tag}:\${e.message}\` as failed.
Return { ok, failed }.`,
    expectedOutput: b30Map.get("plat-05-promise-bridge-typed").expectedOutput,
  },

  // ── Category 6: Algebraic State Machines / Effect UI ──
  {
    id: "ui-02-async-command-transition",
    category: "effect-ui",
    tier: "standard",
    prompt: `Define tagged union LoadState with variants Idle, Loading { query: string }, Ready { items: readonly string[] }, Errored { message: string }.
Define tagged union SearchMsg with variants QuerySubmitted { query: string }, Loaded { items: readonly string[] }, Failed { message: string }.
Define tagged error SearchFailed { reason: string }.
Write effectful runSearch(query: string): fails with SearchFailed({ reason: "empty" }) if query === "", else returns [\`\${query}-core\`, \`\${query}-ui\`].
Write pure update(state, msg) transitioning to Loading/Ready/Errored, and pure render(state) returning "Idle", \`Loading:\${query}\`, \`Ready:\${items.length}\`, or \`Errored:\${message}\`.
In exported run(), start at Idle, record render to trace, apply QuerySubmitted({ query: "vibe" }), record render, execute runSearch("vibe") mapping success to Loaded and failure to Failed, apply that message, record render, and return { trace }.`,
    expectedOutput: b30Map.get("ui-02-async-command-transition").expectedOutput,
  },
  {
    id: "ui-03-exhaustive-view-match",
    category: "effect-ui",
    tier: "standard",
    prompt: `Define tagged union UploadStatus with variants Queued, Uploading { pct: number }, Done { url: string }, Failed { reason: string }.
Define type Badge = { readonly tag: string; readonly tone: string; readonly text: string }.
Write pure exhaustive viewStatus(status: UploadStatus): Badge mapping:
- Queued -> { tag: "span", tone: "neutral", text: "Queued" }
- Uploading -> { tag: "progress", tone: "info", text: \`\${pct}%\` }
- Done -> { tag: "a", tone: "success", text: url }
- Failed -> { tag: "alert", tone: "danger", text: reason }
In exported run(), map [Queued, Uploading(65), Done("/files/a.png"), Failed("timeout")] through viewStatus and return the array of Badges.`,
    expectedOutput: b30Map.get("ui-03-exhaustive-view-match").expectedOutput,
  },
  {
    id: "ui-05-story-replay-test",
    category: "effect-ui",
    tier: "standard",
    prompt: `Define TodoItem { readonly title: string; readonly done: boolean }, TodoModel { readonly items: readonly TodoItem[]; readonly filter: "all" | "active" }, and tagged union TodoMsg with variants Add { title: string }, Toggle { title: string }, SetFilter { filter: "all" | "active" }, ClearCompleted.
Write pure update(model, msg) handling all 4 variants immutably, and pure visibleTitles(model): string[] returning titles of items where filter === "all" || !item.done.
In exported run(), start with { items: [], filter: "all" }, apply Add("write"), Add("ship"), Toggle("write"), SetFilter("active"), save visibleTitles(model) as visibleAfterFilter, then apply ClearCompleted, compute remainingTitles = model.items.map(it => it.title), and return { visibleAfterFilter, remainingTitles, totalRemaining: model.items.length }.`,
    expectedOutput: b30Map.get("ui-05-story-replay-test").expectedOutput,
  },

  // ── Category 7: HARD Multi-Subsystem Composite Tasks (4 realistic 50-100 LOC programs) ──
  {
    id: "hard-01-order-pipeline",
    category: "hard-composite",
    tier: "hard",
    prompt: `Build a resilient multi-service order processor combining services, tagged errors, selective retry, bounded concurrency, and algebraic outcomes.
1. Tagged errors: OutOfStock { sku: string }, TransientGateway { orderId: string }, CardDeclined { orderId: string }.
2. Tagged union OrderOutcome with variants Approved { orderId: string; total: number } and Rejected { orderId: string; reason: string }.
3. Services:
   - Inventory: reserve(sku: string) returning unit price (number) or failing with OutOfStock.
   - Payment: charge(orderId: string, amount: number) returning number (charged amount) or failing with TransientGateway | CardDeclined.
4. Write effectful processOrder(order: { readonly id: string; readonly sku: string; readonly qty: number }):
   - Looks up Inventory and Payment.
   - Calls inventory.reserve(order.sku) to get price, computes total = price * order.qty.
   - Calls payment.charge(order.id, total) with retry policy { times: 2, while: (e) => e instanceof TransientGateway }.
   - Returns OrderOutcome.Approved({ orderId: order.id, total }).
   - Recovers all errors into OrderOutcome.Rejected({ orderId: order.id, reason }):
     - OutOfStock -> reason \`oos:\${e.sku}\`
     - TransientGateway -> reason "gateway-down"
     - CardDeclined -> reason "declined"
5. In exported run():
   - Track let gatewayAttempts = 0, active = 0, peak = 0.
   - InventoryLive: sku "book" -> 20, sku "pen" -> 5, anything else fails with OutOfStock({ sku }).
   - PaymentLive: for orderId "o1", increment gatewayAttempts, sleep "3 millis", fail with TransientGateway on attempt 1, succeed with amount on attempt >= 2. For orderId "o3", sleep "3 millis", fail with CardDeclined. Otherwise sleep "3 millis" and succeed with amount.
   - Compose InventoryLive and PaymentLive, and process orders = [{ id: "o1", sku: "book", qty: 2 }, { id: "o2", sku: "missing", qty: 1 }, { id: "o3", sku: "pen", qty: 3 }, { id: "o4", sku: "pen", qty: 4 }] concurrently with concurrency limit 2, tracking active/peak around each processOrder call and storing results by index (preserving input order).
   - Map results into outcomes using exhaustive pattern matching on OrderOutcome: Approved -> \`ok:\${orderId}:\${total}\`, Rejected -> \`err:\${orderId}:\${reason}\`.
   - Return { outcomes, gatewayAttempts, bounded: peak <= 2 }.`,
    expectedOutput: {
      outcomes: ["ok:o1:40", "err:o2:oos:missing", "err:o3:declined", "ok:o4:20"],
      gatewayAttempts: 2,
      bounded: true,
    },
  },
  {
    id: "hard-02-tx-resource-saga",
    category: "hard-composite",
    tier: "hard",
    prompt: `Build a transactional scoped resource workflow with LIFO finalizers, uninterruptible commit with restore, guaranteed audit finalizer, and selective error recovery.
1. Tagged errors: ConflictError { txId: string } and FatalDbError { txId: string; code: number }.
2. Write effectful runTx(txId: string, mode: "ok" | "conflict" | "fatal", trace: string[]):
   - Wraps the whole body in a guaranteed finalizer (ensuring) that pushes \`audit:\${txId}\` to trace.
   - Inside a scoped region:
     - Acquire "conn" (pushes \`open:conn:\${txId}\`, releases with \`close:conn:\${txId}\`).
     - Acquire "lock" (pushes \`open:lock:\${txId}\`, releases with \`close:lock:\${txId}\`).
     - If mode === "conflict", fail with ConflictError({ txId }).
     - If mode === "fatal", fail with FatalDbError({ txId, code: 99 }).
     - Otherwise enter an uninterruptible region: push \`begin:\${txId}\`, inside a restored (interruptible) inner block sleep "1 millis" and push \`flush:\${txId}\`, then push \`commit:\${txId}\`.
     - Return \`committed:\${txId}\`.
3. Write effectful safeTx(txId: string, mode: "ok" | "conflict" | "fatal", trace: string[]) whose error channel is narrowed to ONLY FatalDbError: recover ConflictError to \`retried:\${e.txId}\`, while re-failing FatalDbError typed.
4. In exported run():
   - Run okTrace = [] with safeTx("t1", "ok", okTrace) -> r1
   - Run conflictTrace = [] with safeTx("t2", "conflict", conflictTrace) -> r2
   - Run fatalTrace = [] with safeTx("t3", "fatal", fatalTrace), recovering FatalDbError to \`fatal:\${e.code}\` -> r3
   - Return { results: [r1, r2, r3], okTrace, conflictTrace, fatalTrace }.`,
    expectedOutput: {
      results: ["committed:t1", "retried:t2", "fatal:99"],
      okTrace: ["open:conn:t1", "open:lock:t1", "begin:t1", "flush:t1", "commit:t1", "close:lock:t1", "close:conn:t1", "audit:t1"],
      conflictTrace: ["open:conn:t2", "open:lock:t2", "close:lock:t2", "close:conn:t2", "audit:t2"],
      fatalTrace: ["open:conn:t3", "open:lock:t3", "close:lock:t3", "close:conn:t3", "audit:t3"],
    },
  },
  {
    id: "hard-03-stream-config-fsm",
    category: "hard-composite",
    tier: "hard",
    prompt: `Build a streaming JSON event processor combining a stream producer, ConfigProvider, safe JSON parsing, and an algebraic state machine.
1. Tagged error BadJson { raw: string }.
2. Tagged union CollectorState with variants Idle, Collecting { sum: number; count: number }, Done { sum: number; count: number }.
3. Write effectful parseNum(raw: string) using safe Effect.try around JSON.parse(raw): if parsed object has typeof parsed.n === "number" return parsed.n, else fail with BadJson({ raw }). (Any JSON.parse exception also maps to BadJson({ raw }).)
4. Create a stream/producer rawEvents() yielding these 6 strings in order:
   '{"n":10}', '{bad', '{"n":25}', '{"n":-5}', '{"n":15}', '{"n":100}'.
5. Write pure stepState(state: CollectorState, n: number, limit: number): CollectorState:
   - From Idle: nextCount = 1, nextSum = n; if nextCount >= limit return Done else Collecting.
   - From Collecting { sum, count }: nextCount = count + 1, nextSum = sum + n; if nextCount >= limit return Done else Collecting.
   - From Done: stay Done.
6. In exported run():
   - Provide ConfigProvider from { MAX_ACCEPT: "3" } and read MAX_ACCEPT via Config.withDefault(Config.String("MAX_ACCEPT"), "2"), convert to Number -> limit.
   - Track state: CollectorState = Idle, skippedBad = 0, skippedNeg = 0.
   - Consume rawEvents() element by element:
     - Parse raw with parseNum(raw), recovering BadJson to null (increment skippedBad and continue on null).
     - If value <= 0, increment skippedNeg and continue.
     - Advance state = stepState(state, value, limit).
     - Stop consuming immediately once state._tag === "Done".
   - Exhaustively match final state to summary string: Idle -> "idle", Collecting -> \`partial:\${count}:\${sum}\`, Done -> \`done:\${count}:\${sum}\`.
   - Return { summary, skippedBad, skippedNeg }.`,
    expectedOutput: {
      summary: "done:3:50",
      skippedBad: 1,
      skippedNeg: 1,
    },
  },
  {
    id: "hard-04-hedged-cache-deferred",
    category: "hard-composite",
    tier: "hard",
    prompt: `Build a hedged cache-aside lookup combining composed services, tagged errors, concurrent race with loser interruption, and a forked fiber Deferred handshake.
1. Tagged error CacheMiss { key: string }.
2. Services:
   - Region with readonly code: string
   - Cache with get(key: string) returning string or failing with CacheMiss
   - Replica with fetch(key: string) returning infallible string
   - Primary with fetch(key: string) returning infallible string
3. Build layers:
   - RegionLive = { code: "us" }
   - CacheLive: returns "hit:k1" for key === "k1", else fails with CacheMiss({ key }).
   - PrimaryLive (effectful layer reading Region): sleeps "5 seconds" then returns \`primary:\${r.code}:\${key}\`.
   - ReplicaLive (effectful layer reading Region): sleeps "5 millis" then returns \`replica:\${r.code}:\${key}\`.
4. Write effectful resolveKey(key: string, onPrimaryCancel: () => void):
   - Looks up Cache, Primary, Replica.
   - Calls cache.get(key); on failure, races primary.fetch(key) (with an onInterrupt hook calling onPrimaryCancel) against replica.fetch(key), returning the winner.
5. In exported run():
   - Track let primaryInterrupted = false.
   - Compose all layers (PrimaryLive and ReplicaLive both need RegionLive).
   - Provide the composed layer:
     - Create a Deferred<string> named auditGate.
     - Fork a child fiber that awaits auditGate and returns \`audited:\${msg}\`.
     - Run hit = resolveKey("k1", () => { primaryInterrupted = true }) and miss = resolveKey("k2", () => { primaryInterrupted = true }).
     - Complete auditGate with \`\${hit}|\${miss}\`, then join the child fiber into auditResult.
     - Return { hit, miss, primaryInterrupted, auditResult }.`,
    expectedOutput: {
      hit: "hit:k1",
      miss: "replica:us:k2",
      primaryInterrupted: true,
      auditResult: "audited:hit:k1|replica:us:k2",
    },
  },
]
