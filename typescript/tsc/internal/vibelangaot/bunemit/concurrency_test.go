package bunemit

import (
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/aotcheck"
)

const concWorker = "main.worker.ts"

// emitPool emits src for a 4-thread Worker pool.
func emitPool(t *testing.T, src string) Output {
	t.Helper()
	prog, err := vibelangaot.AnalyzeFiles(map[string]string{"/app/main.vibe": src}, "/app/main.vibe", vibelangaot.AnalyzeOptions{})
	if err != nil {
		t.Fatalf("AnalyzeFiles: %v", err)
	}
	return Emit(prog, Options{Threads: 4, WorkerBaseName: concWorker})
}

// runPool runs out under Bun with its Worker module beside the main module.
// postlude is TypeScript appended to the main module.
func runPool(t *testing.T, out Output, postlude string) string {
	t.Helper()
	return runTS(t, out.MainTS+postlude, func(dir string) {
		if err := os.WriteFile(filepath.Join(dir, concWorker), []byte(out.WorkerTS), 0o600); err != nil {
			t.Fatal(err)
		}
	})
}

// hasAOTCanary reports whether bun is a Bun AOT canary with `bun compile`.
func hasAOTCanary(bun string) bool {
	rev, err := exec.Command(bun, "--revision").Output()
	return err == nil && strings.Contains(string(rev), "canary")
}

// compileTyped type-checks and compiles out with the Bun AOT canary using the
// perf gate's flags, and returns the typed share of property accesses. Without
// the canary it runs the AOT generated-code check instead and returns NaN,
// which no floor comparison rejects.
func compileTyped(t *testing.T, out Output) float64 {
	t.Helper()
	bun := bunForTest(t)
	if !hasAOTCanary(bun) {
		// A released Bun cannot report typed accesses; check instead that
		// the program has no unlowered form.
		if diags := aotcheck.CheckGenerated(nil, out.MainTS, out.WorkerTS); len(diags) > 0 {
			t.Fatalf("generated program has unlowered forms: %v", diags)
		}
		t.Log("typed-access check not run: bun compile --explain needs the Bun AOT canary; set BUN_AOT_BIN")
		return math.NaN()
	}
	tmpDir, err := os.MkdirTemp("", "vibelang-bunemit-conc-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)
	for name, text := range map[string]string{"main.aot.ts": out.MainTS, concWorker: out.WorkerTS} {
		if err := os.WriteFile(filepath.Join(tmpDir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command(bun, "compile", "--trim", "--explain=json", "--disallow-code-generation-from-strings=strict", "main.aot.ts", "--outfile", filepath.Join(tmpDir, "app"))
	cmd.Dir = tmpDir
	raw, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("bun compile: %v\n%s", err, raw)
	}
	var summary struct {
		Accesses struct{ ByName, Tested, Free float64 }
	}
	_, rest, _ := strings.Cut(string(raw), `{"accesses"`)
	line, _, _ := strings.Cut(`{"accesses"`+rest, "\n")
	if err := json.Unmarshal([]byte(line), &summary); err != nil {
		t.Fatalf("explain summary: %v\n%s", err, raw)
	}
	a := summary.Accesses
	typed := 100 * (a.Free + a.Tested) / (a.Free + a.Tested + a.ByName)
	t.Logf("typed accesses %.2f%% (free=%v tested=%v byName=%v)", typed, a.Free, a.Tested, a.ByName)
	return typed
}

const fiberPrelude = `
error Boom { code: number }
const events: string[] = []
function record(e: string): void { events.push(e) }
effect function slow(ms: number, v: number): number { try sleep(ms); return v }
effect function bad(ms: number, code: number): number!Boom { try sleep(ms); throw new Boom({ code }) }
`

func TestForkJoinSuccessAndTypedError(t *testing.T) {
	ts, out := runVibe(t, fiberPrelude+`
effect function main(): void {
  const f = fork slow(5, 41)
  const a = try join(f)
  const g = fork bad(1, 7)
  const b = join(g) catch (e) => match (e) { when Boom: e.code + 100; }
  const h = fork slow(1, 5)
  const c = try h.join()
  console.log(a, b, c)
}
effect function failing(): number!Boom {
  const g = fork bad(1, 9)
  return try join(g)
}
effect function outer(): void {
  const v = failing() catch (e) => match (e) { when Boom: -e.code; }
  console.log("propagated", v)
}
await runPromise(main())
await runPromise(outer())
`)
	expectOutput(t, out, "41 107 5", "propagated -9")
	compileTyped(t, Output{MainTS: ts})
	if !strings.Contains(ts, "class $Fiber<A>") || !strings.Contains(ts, "class $CancelToken") {
		t.Errorf("fiber runtime missing from a program that forks")
	}
}

func TestForkScopedCancelsOnScopeExitAndDetachedSurvives(t *testing.T) {
	ts, out := runVibe(t, fiberPrelude+`
effect function job(name: string, ms: number): void { try sleep(ms); record(name + ":done") }
effect function main(): void {
  try scoped(effect {
    fork.scoped job("scoped", 60)
    fork.detached job("detached", 20)
    try sleep(5)
    record("scope:exit")
  })
  try sleep(100)
  console.log(events.join(","))
}
await runPromise(main())
`)
	expectOutput(t, out, "scope:exit,detached:done")
	compileTyped(t, Output{MainTS: ts})
	for _, want := range []string{"new $Fiber(null, ", ".close($rt.fiberId));", "$rt.scopes.closeTo($rt, "} {
		if !strings.Contains(ts, want) {
			t.Errorf("emitted TS missing %q", want)
		}
	}
}

func TestTryRaceCancelsLoser(t *testing.T) {
	ts, out := runVibe(t, fiberPrelude+`
effect function racer(name: string, ms: number): string {
  return try scoped(effect {
    const held = try acquireRelease(sync(() => ({ name })), (r) => sync(() => { record(r.name + ":released") }))
    try sleep(ms)
    record(held.name + ":finished")
    return held.name
  })
}
effect function main(): void {
  const t0 = performance.now()
  const winner = try.race [racer("slow", 400), racer("fast", 5)]
  const cleanedUp = events.join(",")
  const quick = performance.now() - t0 < 300
  try sleep(450)
  console.log(winner, cleanedUp, quick, events.join(","))
}
await runPromise(main())
`)
	// The loser is cancelled and released before try.race returns, and never finishes.
	want := "fast:finished,fast:released,slow:released"
	expectOutput(t, out, "fast "+want+" true "+want)
	compileTyped(t, Output{MainTS: ts})
}

func TestTryAnyAndAllSettled(t *testing.T) {
	ts, out := runVibe(t, fiberPrelude+`
effect function main(): void {
  const first = try.any [bad(1, 7), slow(10, 9), slow(400, 1)]
  const none = try.any [bad(30, 3), bad(1, 4)] catch (e) => match (e) { when Boom: -e.code; }
  const settled = try.allSettled [bad(1, 7), slow(5, 9)]
  const all = try.all [slow(5, 1), slow(1, 2)]
  const failFast = try.all [slow(400, 1), bad(1, 8)] catch (e) => match (e) { when Boom: [e.code]; }
  console.log(first, none, JSON.stringify(settled), all.join("+"), failFast.join("+"))
}
await runPromise(main())
`)
	// try.any with no success fails with every failure in the order it occurred: catch
	// receives bad(1, 4), the first to fail, not the first operand.
	expectOutput(t, out, `9 -4 [{"_tag":"Failure","error":{"_tag":"Boom","$tag":1,"code":7},"cause":[{"_tag":"Fail","error":{"_tag":"Boom","$tag":1,"code":7}}]},{"_tag":"Success","value":9}] 1+2 8`)
	compileTyped(t, Output{MainTS: ts})
}

func TestForConcurrentBoundsActiveTasks(t *testing.T) {
	ts, out := runVibe(t, fiberPrelude+`
let active = 0
let peak = 0
let total = 0
effect function sweep(limited: boolean): void {
  active = 0
  peak = 0
  total = 0
  const items = [1, 2, 3, 4, 5, 6]
  if (limited) {
    for concurrent(2) (const x of items) {
      active = active + 1
      if (active > peak) { peak = active }
      try sleep(5)
      total = total + x
      active = active - 1
    }
  } else {
    for concurrent (const x of items) {
      active = active + 1
      if (active > peak) { peak = active }
      try sleep(5)
      total = total + x
      active = active - 1
    }
  }
  console.log(peak, total)
}
effect function failing(): void {
  for concurrent(2) (const x of [1, 2, 3, 4]) {
    if (x === 2) { try bad(1, x) }
    try sleep(20)
    record("item:" + x)
  }
}
effect function main(): void {
  try sweep(true)
  try sweep(false)
  const code = (effect { try failing(); return 0 }) catch (e) => match (e) { when Boom: e.code; }
  console.log(code, events.join(","))
}
await runPromise(main())
`)
	expectOutput(t, out, "2 21", "6 21", "2")
	compileTyped(t, Output{MainTS: ts})
	if !strings.Contains(ts, "await $forEach($rt, ") {
		t.Errorf("for concurrent must lower to $forEach:\n%s", ts)
	}
}

const structKernelSrc = `
data Shape {
  Circle { radius: number }
  Rect { w: number; h: number; solid: boolean }
}
schema Stat { area: number; edges: int32; solid: boolean }
function grind(seed: number): number {
  let acc = seed
  for (let i = 0; i < 2000; i++) { acc = Math.sin(acc) * 1.0000001 + 0.1 }
  return acc
}
effect function measure(s: Shape, scale: number): Stat {
  if (s._tag === "Circle") {
    return { area: Math.PI * s.radius * s.radius * scale + grind(s.radius), edges: 0, solid: true }
  }
  return { area: s.w * s.h * scale + grind(s.w), edges: 4, solid: s.solid }
}
function show(m: Stat): string { return m.area + "/" + m.edges + "/" + m.solid }
effect function main(): void {
  const shapes: Shape[] = []
  for (let i = 0; i < 300; i++) {
    shapes.push((i & 1) === 0 ? Shape.Circle({ radius: i * 0.1 + 0.3 }) : Shape.Rect({ w: i / 7, h: 1 / (i + 1), solid: (i & 2) === 0 }))
  }
  const pooled: string[] = []
  for concurrent (const s of shapes) {
    const m = try measure(s, 0.1 + 0.2)
    pooled.push(show(m))
  }
  const pair = try.all [measure(Shape.Circle({ radius: 1e-7 }), -0.5), measure(Shape.Rect({ w: 3, h: 1 / 3, solid: false }), 2)]
  let same = pooled.length === 300
  for (let i = 0; i < 300; i++) {
    if (pooled[i] !== show(try measure(shapes[i], 0.1 + 0.2))) { same = false }
  }
  const local = show(try measure(Shape.Circle({ radius: 1e-7 }), -0.5)) + " " + show(try measure(Shape.Rect({ w: 3, h: 1 / 3, solid: false }), 2))
  console.log(same, show(pair[0]) + " " + show(pair[1]) === local, pooled[1], pooled[298])
}
await runPromise(main())
`

func TestSendableStructKernelRunsOnWorkerPool(t *testing.T) {
	out := emitPool(t, structKernelSrc)
	for _, want := range []string{"function $dec_Shape(at: number): Shape", "function $enc_Stat(at: number, v: Stat): void", "onmessage = (ev: MessageEvent<SharedArrayBuffer>) => {", "$f64[(at + 8) >> 3]!"} {
		if !strings.Contains(out.WorkerTS, want) {
			t.Fatalf("WorkerTS missing %q:\n%s", want, out.WorkerTS)
		}
	}
	if strings.Contains(out.MainTS+out.WorkerTS, "JSON.stringify") || strings.Contains(out.WorkerTS, "ev.data as") {
		t.Fatalf("struct kernels must cross the SAB by field offset, with a typed message listener")
	}
	if n := strings.Count(out.MainTS, "$POOL.runBatch($rt, "); n != 2 {
		t.Fatalf("expected the for concurrent and try.all sites on the pool, got %d runBatch call sites", n)
	}
	// The postlude proves real Workers ran: only a Worker advances the completion
	// counter, and the last batch (the 2-task try.all) completed on the shared header.
	// $SAB_READY counts parked Workers, which is in motion once the pool shuts down.
	got := runPool(t, out, "\nconsole.log($POOL_THREADS, Atomics.load($POOL.ctrl, $SAB_DONE), Atomics.load($POOL.ctrl, $SAB_PAYLOAD));\n")
	single, _ := runVibe(t, structKernelSrc)
	if strings.Contains(single, "$POOL") {
		t.Fatalf("Threads=1 must not emit the pool")
	}
	lines := strings.Split(got, "\n")
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "true true ") || lines[1] != "4 2 40" {
		t.Fatalf("pool output = %q", got)
	}
	if want := runTS(t, single, nil); lines[0] != want {
		t.Fatalf("pool output differs from single-thread output\n got: %s\nwant: %s", lines[0], want)
	}
	compileTyped(t, out)
}

func TestWorkerDefectCancelsBatch(t *testing.T) {
	out := emitPool(t, `
function risky(n: number): number {
  let acc = 0
  for (let i = 0; i < 200000; i++) { acc = (acc + i * n) | 0 }
  const table: number[][] = []
  return n === 3 ? table[n][0] : acc
}
effect function task(n: number): number { return risky(n) }
effect function main(): void {
  const items: number[] = []
  for (let i = 0; i < 200; i++) { items.push(i) }
  const seen: number[] = []
  for concurrent (const x of items) { const v = try task(x); seen.push(v) }
  console.log("unreachable", seen.length)
}
try { await runPromise(main()) } catch (err) { console.log("defect:", String(err).slice(0, 44), $causeOf(err)[0]._tag) }
`)
	got := runPool(t, out, "\nconsole.log(Atomics.load($POOL.ctrl, $SAB_CANCEL), Atomics.load($POOL.ctrl, $SAB_ERR_FLAG), Atomics.load($POOL.ctrl, $SAB_ERR_TAG), Atomics.load($POOL.ctrl, $SAB_DONE));\n")
	// The root run rejects with the Worker's own defect message, and the batch drained after the cancel.
	expectOutput(t, got, "defect: Error: TypeError: undefined is not an object Die", "1 1 -1 200")
}

func TestNonSendableClosureFallsBackToSingleThread(t *testing.T) {
	out := emitPool(t, `
effect function heavy(n: number): number {
  let acc = 0
  for (let i = 0; i < 1000; i++) { acc = (acc + i * n) | 0 }
  return acc
}
effect function main(): void {
  let sum = 0
  for concurrent (const x of [1, 2, 3, 4]) {
    const before = sum
    try sleep(1)
    sum = before + (try heavy(x))
  }
  let order = ""
  for concurrent(1) (const x of [1, 2, 3]) { order = order + x }
  console.log(sum, order)
}
await runPromise(main())
`)
	if out.WorkerTS != "" || strings.Contains(out.MainTS, "$POOL") || strings.Contains(out.MainTS, "new Worker") {
		t.Fatalf("a body capturing a mutable outer variable must not reach OS threads:\n%s", out.MainTS)
	}
	// Every body read sum before any wrote it: one thread interleaves at the
	// sleep, so the last write wins and no update tears.
	expectOutput(t, runTS(t, out.MainTS, nil), "1998000 123")
}

func TestSimpleProgramsOmitFiberRuntime(t *testing.T) {
	ts := emitFiles(t, map[string]string{"/app/main.vibe": `
effect function greet(name: string): string { return "Hello, " + name }
console.log(runSync(greet("VibeLang")))
`})
	for _, banned := range []string{"$Fiber", "$CancelToken", "$forEach", "$ThreadPool", "$sleep("} {
		if strings.Contains(ts, banned) {
			t.Errorf("a program without concurrency must not emit %s", banned)
		}
	}
}

var benchRow = regexp.MustCompile(`(?m)^(B\S+) .*?(sample= \S+ chk= -?\d+(?: released= \d+)?)$`)

// TestBenchSuitePoolChecksumsAndTypedAccesses runs bench_suite.vibe on the
// Worker pool, compares every checksum pinned from effect-baseline.ts, and
// requires at least 95% typed property accesses from `bun compile`. The
// committed emitter before the typed Worker pool scored 93.15%.
func TestBenchSuitePoolChecksumsAndTypedAccesses(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "..", "experiments", "bench", "aot", "bench_suite.vibe"))
	if err != nil {
		t.Skipf("bench_suite.vibe not found: %v", err)
	}
	out := emitPool(t, string(src))
	if strings.Contains(out.MainTS, "$Fiber") || !strings.Contains(out.MainTS, "$POOL.runBatch($rt, 1, 8);") {
		t.Fatalf("bench_suite must dispatch try.all to the pool without the fiber runtime")
	}
	var got []string
	for _, m := range benchRow.FindAllStringSubmatch(runPool(t, out, ""), -1) {
		got = append(got, m[1]+" "+m[2])
	}
	expectOutput(t, strings.Join(got, "\n"),
		"B1b sample= 43:ada:200200 chk= 2489603", "B1c sample= 404 chk= 600000", "B1d sample= 401 chk= 600000",
		"B2 sample= 231 chk= 39000145", "B3 sample= 13262 chk= 627148710", "B4 sample= 2809 chk= 350600594 released= 200000",
		"B5a sample= -1685570416 chk= 648330048", "B5b sample= 162082512 chk= 810412560")
	if typed := compileTyped(t, out); typed < 95 {
		t.Errorf("typed accesses %.1f%%, want >= 95%%", typed)
	}
}
