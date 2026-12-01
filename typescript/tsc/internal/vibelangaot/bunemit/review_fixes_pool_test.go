package bunemit

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReviewFiberSupervisionAndFailFast(t *testing.T) {
	ts, out := runVibe(t, reviewFiberSrc)
	expectOutput(t, out, "all=1 | race=-1 | winner=5 | any=-4 | scope body done | child cleanup done | after scope | tick 0 | main done | child cleanup done | supervised done")
	compileTyped(t, Output{MainTS: ts})
}

// reviewLimitSrc: for concurrent(1) pulls its iterator one item at a time on
// the calling fiber, limits follow Effect.forEach, and an invalid limit is a
// defect instead of a silent no-op.
const reviewLimitSrc = `
error Boom { code: number }
const events: string[] = []
function record(e: string): void { events.push(e) }
function* pulls(): Generator<number> { for (let i = 1; i <= 3; i++) { record("pull " + i); yield i } }
effect function work(x: number): void { try sleep(2); record("item " + x) }
let active = 0
let peak = 0
effect function tracked(x: number): void { active++; if (active > peak) { peak = active }; try sleep(3); active-- }
effect function limited(limit: number | string | undefined): number {
  active = 0; peak = 0
  for concurrent(limit) (const x of [1, 2, 3, 4]) { try tracked(x) }
  return peak
}
effect function main(): void {
  for concurrent(1) (const x of pulls()) { try work(x) }
  const seq = events.splice(0).join(",")
  const peaks = [try limited(1), try limited(0), try limited(0.5), try limited(2), try limited("unbounded"), try limited(NaN)]
  let order = ""
  for concurrent(1) (const x of [1, 2, 3]) { order = order + x }
  console.log(seq)
  console.log(peaks.join(","), order)
  const invalid = try limited("many")
  console.log("unreachable", invalid)
}
try { await runPromise(main()) } catch (err) { console.log(String(err)) }
`

func TestReviewForConcurrentLimits(t *testing.T) {
	_, out := runVibe(t, reviewLimitSrc)
	expectOutput(t, out,
		"pull 1,item 1,pull 2,item 2,pull 3,item 3",
		"1,1,1,2,4,1 123",
		`TypeError: for concurrent takes a number or "unbounded", not many`)
}

// reviewPoolSrc: the Worker pool takes a for concurrent loop only when moving
// its kernel calls ahead of the body changes nothing. A kernel argument that
// reads outer mutable state, a guarded kernel call and a body with a return
// stay on fibers.
const reviewPoolSrc = `
const LIMIT = 1000
effect function sq(n: number, bias: number): number { return n * n + bias }
effect function collatz(n: number): number {
  let steps = 0
  let v = n
  while (v !== 1 && steps < LIMIT * 1000000) { v = v % 2 === 0 ? v / 2 : 3 * v + 1; steps++ }
  return steps
}
effect function biased(): string {
  const state = { bias: 0 }
  const seen: number[] = []
  for concurrent(1) (const x of [1, 2, 3, 4]) {
    const r = try sq(x, state.bias)
    state.bias = state.bias + 100
    seen.push(r)
  }
  return seen.join(",")
}
effect function guarded(): string {
  const seen: number[] = []
  for concurrent (const x of [6, 0, 7]) {
    if (x > 0) { seen.push(try collatz(x)) }
  }
  return seen.join(",")
}
effect function returns(): string {
  const seen: number[] = []
  for concurrent (const x of [1, 2, 3]) {
    const r = try sq(x, 1)
    if (x === 2) return
    seen.push(r)
  }
  return seen.join(",")
}
effect function promoted(): string {
  const seen: number[] = []
  for concurrent (const x of [1, 2, 3]) {
    const r = try sq(x, 1)
    seen.push(r)
  }
  const pair = try.all [sq(4, 0), sq(5, 0)]
  return seen.join(",") + ";" + pair.join(",")
}
console.log(await runPromise(biased()), await runPromise(guarded()), await runPromise(returns()), await runPromise(promoted()))
`

func TestReviewPoolPromotionKeepsProgramResults(t *testing.T) {
	out := emitPool(t, reviewPoolSrc)
	if n := strings.Count(out.MainTS, "$POOL.runBatch($rt, "); n != 2 {
		t.Fatalf("only the unconditional loop and the try.all may reach the pool, got %d sites", n)
	}
	pooled := runPool(t, out, "")
	single, _ := runVibe(t, reviewPoolSrc)
	want := "1,104,209,316 8,16 2,10 2,5,10;16,25"
	expectOutput(t, pooled, want)
	expectOutput(t, runTS(t, single, nil), want)
}

// TestReviewMatchKernelRunsOnWorker covers a kernel whose body is a `match`:
// the Worker module carries the match helpers, so the pool returns what the
// single-thread build returns instead of a ReferenceError defect.
func TestReviewMatchKernelRunsOnWorker(t *testing.T) {
	src := `
data Shape {
  Circle { radius: number }
  Rect { w: number; h: number }
}
effect function area(s: Shape): number {
  return match (s) {
    when { _tag: "Circle", let radius }: radius * radius * 3;
    when { _tag: "Rect", let w, let h }: w * h;
  }
}
effect function main(): number[] {
  const r = try.all [area(Shape.Circle({ radius: 2 })), area(Shape.Rect({ w: 2, h: 3 }))]
  return [r[0], r[1]]
}
console.log(JSON.stringify(await runPromise(main())))
`
	out := emitPool(t, src)
	if !strings.Contains(out.MainTS, "$POOL.runBatch($rt, ") {
		t.Fatalf("the match kernel must reach the pool:\n%s", out.MainTS)
	}
	expectOutput(t, runPool(t, out, ""), "[12,6]")
	_, single := runVibe(t, src)
	expectOutput(t, single, "[12,6]")
}

// TestReviewPoolLiveness covers the owner's exits: a batch size that is not an
// integer is a defect, and a Worker that never becomes ready ends the pool
// with a defect instead of blocking the owner forever.
func TestReviewPoolLiveness(t *testing.T) {
	out := emitPool(t, reviewPoolSrc)
	got := runPool(t, out, "\nconst $probe = new $EffectRT();\n$POOL.runBatch($probe, 1, 1.5);\nconsole.log($probe.failed, $probe.errTag, String($squash($probe)));\n")
	if !strings.HasSuffix(got, "\n1 -1 RangeError: a Worker pool batch holds 0 to 256 tasks, not 1.5") {
		t.Fatalf("fractional batch size: %s", got)
	}
	for _, want := range []string{"w.onerror = (ev: ErrorEvent): void => { $fault(c, ev.message, 2);", "$fault(ctrl, defect, 1);", "if ((seen & 1) !== 0) continue;"} {
		if !strings.Contains(out.MainTS+out.WorkerTS, want) {
			t.Errorf("pool runtime missing %q", want)
		}
	}
	// The generation moves before the cancel flag is cleared (Theorem 3B.4).
	batch := out.MainTS[strings.Index(out.MainTS, "runBatch(rt: $EffectRT"):]
	if gen, cancel := strings.Index(batch, "Atomics.store(c, $SAB_GEN,"), strings.Index(batch, "Atomics.store(c, $SAB_CANCEL, 0)"); gen < 0 || cancel < gen {
		t.Errorf("runBatch must store the generation before it clears the cancel flag")
	}
	main := strings.Replace(out.MainTS, "$POOL_PARK_MS = 30000", "$POOL_PARK_MS = 300", 1)
	// Run only the promoted loop, and report its rejection.
	at := strings.Index(main, "console.log(await runPromise(biased$cold())")
	rest := main[at:]
	main = main[:at] + "try { await runPromise(promoted$cold()) } catch (err) { console.log(\"pool fault:\", String(err)) }" + rest[strings.Index(rest, "\n"):]
	dead := runTS(t, main, func(dir string) {
		if err := os.WriteFile(filepath.Join(dir, concWorker), []byte("throw new Error(\"boom at load\");\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	})
	if !strings.HasPrefix(dead, "pool fault: Error: ") {
		t.Fatalf("a Worker that never starts must fail the batch, got: %s", dead)
	}
}

// reviewProvideSrc: a service method runs under the caller's environment, so a
// helper it calls sees an overridden service, and expression-form provide of
// a scoped layer closes the layer's resources when the provided effect ends.
const reviewProvideSrc = `
const log: string[] = []
service Greeter { greet(name: string): string!! }
service Clock { now(): number!! }
service Conn { query(q: string): string!! }
effect function stamp(): string!!Clock { const c = try Clock; return "@" + (try c.now()) }
const English = Layer.succeed(Greeter, { greet: (name: string) => effect { return "hello " + name + (try stamp()) } })
const ClockLive = Layer.succeed(Clock, { now: () => succeed(1) })
const ClockLate = Layer.succeed(Clock, { now: () => succeed(2) })
const ConnLive = Layer.scoped(Conn, effect {
  const handle = try acquireRelease(sync(() => { log.push("open"); return { id: 1 } }), (h) => sync(() => { log.push("close " + h.id) }))
  return { query: (q: string) => succeed(q + "#" + handle.id) }
})
effect function hi(): string!!(Greeter | Clock) { const g = try Greeter; return try g.greet("ada") }
effect function ask(): string!!Conn { const c = try Conn; return try c.query("q") }
effect function main(): string {
  provide Layer.merge(English, ClockLive) {
    const a = try hi()
    let b = ""
    provide ClockLate { b = try hi() }
    const c = try provide(ask(), ConnLive)
    log.push("after provide")
    return a + "|" + b + "|" + c + "|" + log.join(",")
  }
}
console.log(runSync(main()))
`
