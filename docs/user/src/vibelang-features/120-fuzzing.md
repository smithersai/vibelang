# Fuzzing with Experimental.Fuzz

> **Experimental.** `Experimental.Fuzz` and `Experimental.FuzzSimulation` need `{ "vibe": { "experimental": ["builtins"] } }` in `tsconfig.json` or `vibe.config.json`. Both files take the same `"vibe"` object. Without it, the compiler reports `EK3013`. A release can change or remove them.

`Experimental.Fuzz.run` generates inputs from a schema, keeps the inputs that produce feedback it has not seen, mutates them, and reports shrunk, replayable failures. With `Experimental.FuzzSimulation.execution()`, it also controls fiber interleaving and virtual timers, so it finds, shrinks and replays races and deadlocks. Both modules are in scope with no import. TypeScript imports them from `vibelang-runtime/experimental/Fuzz` and `vibelang-runtime/experimental/FuzzSimulation`. They need no layer.

The modules mirror, file for file, a `Fuzz` module written for Effect, so that code can move to Effect's module when Effect ships one. The design is [VIP-70](https://vibelang.sh/vips/0070-std-fuzz).

```text
 seed ─► pick a kept input ─► mutate ─► generate a value ─► run the property
                                                                 │
   kept inputs ◄── new feedback: spans, error tags, observations ┤
                                                                 │
                       failure ─► shrink, same signature ─► recheck ─► finding + replay token
```

## When to use it

Use `Arbitrary.checkEffect` for laws that random inputs test well. Use `Experimental.Fuzz` when failures hide behind narrow conditions: magic bytes, protocol prefixes, command sequences, or rare fiber interleavings.

## Run a first campaign

The following parser fails only when its input starts with `0x7f 0x45`. Each `Fuzz.observe` label marks a matched byte, so the fuzzer keeps the closer inputs and reaches the failure.

```vibe
// run: try Console.log(try firstRun())
// experimental: builtins
const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))

effect function parse(bytes: ReadonlyArray<number>) {
  if (bytes[0] !== 0x7f) return true
  try Experimental.Fuzz.observe("magic 1")
  if (bytes[1] !== 0x45) return true
  try Experimental.Fuzz.observe("magic 2")
  return false
}

export effect function firstRun() {
  const report = try Experimental.Fuzz.run(Schema.Array(Byte), parse, { seed: 1, executions: 50_000 })
  return report._tag === "Falsified" ? report.findings[0].input : report._tag
}
// Output: [ 127, 69 ]
```

The first argument is a schema, including a `schema` declaration, or an Effect `Arbitrary`. `Fuzz.run` compiles a schema with `Arbitrary.schema`. `Fuzz.formatReport(report)` returns a diagnostic string, or `undefined` for a run that passed.

The property contract matches `Arbitrary.checkEffect`: to pass, return `true` or an Effect of `true`. Any other value, a typed failure or a defect is a finding, and interruption propagates. A property must give the same outcome for the same input and must not mutate its input, because the fuzzer evaluates one value several times to shrink and confirm it.

## Budgets

A run stops at the first limit it reaches. The following table lists the limits.

| Option | Stops after | Default |
| --- | --- | --- |
| `duration` | Wall time | `10 seconds` (when no other budget is set) |
| `executions` | Execution count | None |
| `plateau` | Executions without new feedback or findings | None |
| `maxFindings` | Distinct failure signatures | `1` |

In tests, set `executions`, because a run bounded only by `duration` does not run the same number of executions on every machine. `seed` makes a run reproducible. Without it, the fuzzer draws a seed and records it in `report.stats.seed`. `size` is the largest generation size and defaults to `100`. `maxShrinks` bounds the shrink candidates for each finding and defaults to `1,000`. `report.stats.stoppedBy` names the limit that ended the run: `"Duration"`, `"Executions"`, `"Plateau"`, `"Findings"` or `"Replay"`.

## What guides the search

The following table lists the five feedback sources.

| Source | Records | Setup |
| --- | --- | --- |
| Spans | `(parent span, span)` edges from `Effect.fn("Bank.withdraw")` or `withSpan` | On by default as `Experimental.Fuzz.spans`. To disable, pass `feedback: []` |
| Causes | Exit tag, error `_tag`, defect constructor | Always |
| Observations | `Experimental.Fuzz.observe(label)` calls | Call at milestones |
| Scores | Highest `Experimental.Fuzz.score(label, value)` per label | Call to climb toward a goal |
| Structure | Generated input shape | Always |

An `effect function` starts no span of its own. To give the fuzzer span feedback, wrap a call in `withSpan(program, "name")` ([Tracing](../observability/033-tracing.md)), or call `observe` and `score`. Both do nothing outside a fuzz run, so they can stay in production code. A `score` of the negative distance to a target turns a needle into a hill:

```vibe
// run: try Console.log(try climb())
// experimental: builtins
const Wide = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }))

export effect function climb() {
  const report = try Experimental.Fuzz.run(Wide, effect (n) => {
    try Experimental.Fuzz.score("closeness", -Math.abs(n - 777_777_777))
    return n !== 777_777_777
  }, { seed: 1, executions: 100_000, feedback: [] })
  return report._tag === "Falsified" ? report.findings[0].input : report._tag
}
// Output: 777777777
```

`feedback` replaces the span source with your own `Experimental.Fuzz.Feedback` collectors, each `{ name, measure }`. Remove the span source when span names include data such as IDs, because every execution then looks different. `report.stats.features` counts the distinct features from each source. A formatted report that says `structural exploration` means that only structure and causes guided the search.

## Findings

The following table lists the tags of a report.

| Report `_tag` | Meaning |
| --- | --- |
| `Passed` | No failure within budget |
| `Falsified` | `findings` holds the distinct failures, and `flaky` holds failures that did not repeat |
| `Flaky` | Every failure was flaky |
| `Exhausted` | Every execution was discarded |
| `ReplayMismatch` | A replay token no longer regenerates its input |

The fuzzer shrinks each failure and then evaluates the final input once more. A failure that does not repeat is flaky, which points to shared state or a dependence on real time. The following table lists the fields of a finding.

| Field | Holds |
| --- | --- |
| `signature` | The deduplication key: `ReturnedFalse`, `PropertyError:<tag>`, `Died:<constructor>` or `Deadlock`. Shrinking keeps it |
| `failure` | The failure itself, tagged `ReturnedFalse`, `PropertyError`, `Died` or `Deadlock` |
| `input`, `initialInput` | The shrunk input, and the input that first failed |
| `shrinks` | The number of shrink steps taken |
| `execution` | The execution that found the failure, `0` for a saved failure that still fails, or `1` for a replay |
| `replay` | A token that holds the generator tape, the schedule tape and the shrink path |
| `saved` | How a corpus store kept the finding: `"Value"`, `"Tape"` or `"None"` |

To reproduce a finding, pass its token as `replay`. A replay ignores every other option except `execution`.

```vibe
// run: try replayed()
// experimental: builtins
const Small = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
const under500 = (n: number) => n < 500

export effect function replayed() {
  const report = try Experimental.Fuzz.run(Small, under500, { seed: 1, executions: 1_000 })
  if (report._tag !== "Falsified") return
  const finding = report.findings[0]
  try Console.log(finding.signature, finding.initialInput, finding.input, finding.shrinks, report.stats.stoppedBy)
  const again = try Experimental.Fuzz.run(Small, under500, { replay: finding.replay })
  try Console.log(again._tag, again.stats.stoppedBy)
  const other = try Experimental.Fuzz.run(Schema.Boolean, (flag: boolean) => flag || !flag, { replay: finding.replay })
  try Console.log(other._tag)
}
// Output: ReturnedFalse 989 500 8 Findings
// Output: Falsified Replay
// Output: ReplayMismatch
```

The first run shrinks `989` to `500` in eight steps. The token reproduces the failure against the same generator. Against another generator it reports `ReplayMismatch`, not a pass.

## Keep failures between runs

`Experimental.Fuzz.target(input, property, { id, revision, codec? })` gives a property a stable identity. `Experimental.Fuzz.runTarget(target, options)` runs it against the `Experimental.Fuzz.Corpus` service: it replays saved failures, then saved inputs, and then searches. With no store provided, the corpus lives in memory for one run.

```vibe
// run: try Console.log(try twice())
// experimental: builtins
const Digit = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))
const pin = Experimental.Fuzz.target(Schema.Array(Digit), (digits) => !(digits[0] === 7 && digits[1] === 9), { id: "pin", revision: "1" })

export effect function twice() {
  provide Layer.succeed(Experimental.Fuzz.Corpus, Experimental.Fuzz.memoryCorpus()) {
    const first = try Experimental.Fuzz.runTarget(pin, { seed: 1, executions: 20_000 })
    const second = try Experimental.Fuzz.runTarget(pin, { seed: 2, executions: 0 })
    return [first._tag, second._tag === "Falsified" ? second.findings[0].execution : second._tag]
  }
}
// Output: [ 'Falsified', 0 ]
```

A failure of a schema-backed target is saved as a JSON value, so it survives a change to the generator. A failure of an `Arbitrary` target with no `codec` is saved as a tape tied to `revision`, as cached inputs are. `executions: 0` replays saved failures only, which is the regression mode. A saved failure that still fails counts toward `maxFindings`, so with the default of `1` it stops the search. A corpus store is any `{ load, save }` value. A store error fails the run with `FuzzError` and `reason: "Corpus"`. This release ships `memoryCorpus()` only: write a file-backed store over `FileSystem` yourself.

## Find races and deadlocks

`Experimental.FuzzSimulation.execution()` runs each evaluation in a closed world with its own scheduler and a virtual clock. When nothing can run, the clock jumps to the next timer. The fuzzer mutates a schedule tape, which sets how many operations a fiber runs before it yields, together with the input. That exposes races that the default scheduler never shows.

```vibe
// run: try Console.log(try lostUpdate())
// experimental: builtins
effect function withdraw(balance: Ref<number>, paid: Ref<number>, amount: number) {
  const current = try Ref.get(balance)
  if (current < amount) return
  try Ref.set(balance, current - amount)
  try Ref.update(paid, (total) => total + amount)
}

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))

effect function conserved(amounts: readonly [number, number]) {
  const balance = try Ref.make(100)
  const paid = try Ref.make(0)
  try Effect.all([withdraw(balance, paid, amounts[0]), withdraw(balance, paid, amounts[1])], { concurrency: 2 })
  return (try Ref.get(balance)) + (try Ref.get(paid)) === 100
}

export effect function lostUpdate() {
  const report = try Experimental.Fuzz.run(Schema.Tuple([Amount, Amount]), conserved, {
    seed: 1,
    executions: 2_000,
    execution: Experimental.FuzzSimulation.execution(),
  })
  return report._tag === "Falsified" ? report.findings[0].input : report._tag
}
// Output: [ 1, 1 ]
```

The same seed reproduces the same schedule, and `finding.replay` replays the interleaving. When no fiber can run, no timer is pending and the property has not finished, the finding is a `Deadlock`. `execution` takes two options: `maxSteps` (default `100,000`) bounds the dispatched tasks and timer wakes of one evaluation, and an evaluation that reaches it is discarded. `maxOpsBeforeYield` (default `2,048`) is the slice length of the ordinary cooperative schedule.

The closed world has edges. Real I/O, Promises from outside Effect, `Date.now`, `Math.random` and shared mutable state break determinism: they cause false deadlocks or make a replay diverge. Provide in-memory services to the property instead. A synchronous loop that never yields cannot be interrupted, so bound it with a process or a worker.

## Rules and diagnostics

`Experimental.Fuzz.run` and `runTarget` fail with `FuzzError` when the run itself cannot proceed. A failure of the property is a finding, not a `FuzzError`. The following table lists the compiler diagnostic and each `reason` of a `FuzzError`.

| Code or reason | Condition |
| --- | --- |
| `EK3013` | A file uses `Experimental.Fuzz` or `Experimental.FuzzSimulation` without the `builtins` switch |
| `Configuration` | An option is invalid, such as `executions: -1`, a replay token is invalid, or a corpus store is used without a target |
| `Corpus` | The store failed or holds an unreadable entry |
| `Generation` | The `Arbitrary` died or is not deterministic |
| `Feedback` | A feedback source died |
| `Execution` | The execution driver died |
| `Codec` | A saved value cannot be decoded or uses another codec |

VIP-70 also specifies `it.effect.fuzz` for test files. It is not in this release.

## Related pages

- [Experimental platform APIs](118-experimental-platform-apis.md) lists every `Experimental` module.
- [Test agentic programs](130-testing-agentic-programs.md) covers the test doubles for models, machines and durable engines.
- [Tracing](../observability/033-tracing.md) covers the spans that guide the search.
