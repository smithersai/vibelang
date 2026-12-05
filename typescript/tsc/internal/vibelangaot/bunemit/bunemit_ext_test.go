package bunemit

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// bunForTest returns the Bun binary named by BUN_AOT_BIN or BUN_AOT, or skips.
func bunForTest(t *testing.T) string {
	t.Helper()
	for _, name := range []string{os.Getenv("BUN_AOT_BIN"), os.Getenv("BUN_AOT"), "bun"} {
		if name == "" {
			continue
		}
		if bin, err := exec.LookPath(name); err == nil {
			return bin
		}
	}
	t.Skip("Bun is required; set BUN_AOT_BIN or BUN_AOT")
	return ""
}

// emitFiles analyzes an in-memory module graph rooted at /app/main.vibe.
func emitFiles(t *testing.T, files map[string]string) string {
	t.Helper()
	prog, err := vibelangaot.AnalyzeFiles(files, "/app/main.vibe", vibelangaot.AnalyzeOptions{})
	if err != nil {
		t.Fatalf("AnalyzeFiles: %v", err)
	}
	return Emit(prog, Options{Threads: 1}).MainTS
}

// runTS writes ts into a fresh temp dir, removes the dir afterwards, and
// returns the trimmed stdout of `bun run`. setup may add files to the dir.
func runTS(t *testing.T, ts string, setup func(dir string)) string {
	t.Helper()
	bun := bunForTest(t)
	tmpDir, err := os.MkdirTemp("", "vibelang-bunemit-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)
	if setup != nil {
		setup(tmpDir)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "main.aot.ts"), []byte(ts), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bun, "--no-install", "run", "main.aot.ts")
	cmd.Dir = tmpDir
	out, err := cmd.CombinedOutput()
	if err != nil {
		kept := filepath.Join(os.TempDir(), "vibelang-bunemit-failed.ts")
		_ = os.WriteFile(kept, []byte(ts), 0o600)
		t.Fatalf("bun run: %v\n%s\nemitted program kept at %s", err, out, kept)
	}
	return strings.TrimSpace(string(out))
}

// runVibe emits one pure .vibe program, asserts it is free of the Effect
// runtime, and returns the emitted TypeScript and its output.
func runVibe(t *testing.T, src string) (string, string) {
	t.Helper()
	ts := emitFiles(t, map[string]string{"/app/main.vibe": src})
	if strings.Contains(ts, `"effect"`) || strings.Contains(ts, "$FX") {
		t.Fatalf("pure .vibe program must not reference the effect package:\n%s", ts)
	}
	return ts, runTS(t, ts, nil)
}

// exitOfSrc is a .vibe helper that renders a root run's exit: its value, or
// the thrown error with the complete cause the runner recorded for it.
const exitOfSrc = `
function exitOf(run: () => unknown): string {
  try { return JSON.stringify({ ok: run() }) } catch (err) { return JSON.stringify({ err, cause: $causeOf(err) }) }
}
`

func expectOutput(t *testing.T, got string, want ...string) {
	t.Helper()
	if got != strings.Join(want, "\n") {
		t.Fatalf("output mismatch\n got: %s\nwant: %s", got, strings.Join(want, "\n"))
	}
}

const dataMatchSrc = `
data Shape {
  Circle { radius: number }
  Rect { w: number; h: number }
  Dot
}
schema Point { x: number; y: number }
function area(s: Shape): number {
  return match (s) {
    when { _tag: "Circle", let radius }: radius * 2;
    when { _tag: "Rect", let w, let h }: w * h;
    when { _tag: "Dot" }: 0;
  }
}
function lit(n: number): string {
  return match (n) {
    when 1: "one";
    when 2: "two";
    default: "many";
  }
}
effect function describe(s: Shape, flag: boolean): string {
  const kind = match (s) {
    when { _tag: "Circle" }: "circle";
    when { _tag: "Rect", let w }: "rect" + w;
    default: "dot";
  }
  const yes = match (flag) { when true: "y"; when false: "n"; }
  return kind + ":" + yes + ":" + match ("a") { when "a": "A"; default: "?"; }
}
const c = Shape.Circle({ radius: 2 })
console.log(c._tag, area(c), area(Shape.Rect({ w: 2, h: 3 })), area(Shape.Dot()), lit(2), lit(9))
console.log(runSync(describe(Shape.Rect({ w: 4, h: 1 }), true)), Point.is({ x: 1, y: 2 }), Point.is({ x: 1 }))
`

func TestDataRecordAndVariantMatch(t *testing.T) {
	ts, out := runVibe(t, dataMatchSrc)
	expectOutput(t, out, "Circle 4 6 0 two many", "rect4:y:A true false")
	for _, want := range []string{"class Shape_Circle {", `readonly _tag = "Rect" as const;`, "type Shape = Shape_Circle | Shape_Rect | Shape_Dot", "u is Point"} {
		if !strings.Contains(ts, want) {
			t.Errorf("emitted TS missing %q", want)
		}
	}
	if strings.Contains(ts, "Data.taggedEnum") || strings.Contains(ts, "Schema.") || strings.Contains(ts, ": any") {
		t.Errorf("data/schema must lower to monomorphic classes without Effect Data, Schema or any:\n%s", ts)
	}
}

const provideSrc = `
service Greeter { greet(name: string): string!! }
service Clock { now(): number!! }
const English = Layer.succeed(Greeter, { greet: (name: string) => succeed("hello " + name) })
const French = Layer.succeed(Greeter, { greet: (name: string) => succeed("bonjour " + name) })
const ClockLive = Layer.succeed(Clock, { now: () => succeed(42) })
effect function hi(): string!!(Greeter | Clock) {
  const g = try Greeter
  const c = try Clock
  return (try g.greet("ada")) + "@" + (try c.now())
}
export effect function main(): string {
  provide Layer.merge(English, ClockLive) {
    const a = try hi()
    let b = ""
    provide French {
      b = try hi()
    }
    const inline = try provide(hi(), Layer.succeed(Greeter, { greet: (name: string) => succeed("hola " + name) }))
    const c = try hi()
    return a + "|" + b + "|" + inline + "|" + c
  }
}
console.log(runSync(main()))
`

func TestNestedProvideOverride(t *testing.T) {
	_, out := runVibe(t, provideSrc)
	// The inner overrides replace Greeter only inside their region; the outer
	// environment still answers "hello" afterwards.
	expectOutput(t, out, "hello ada@42|bonjour ada@42|hola ada@42|hello ada@42")
}

const errorSlotSrc = `
error Invalid { code: number; detail: string }
error Missing { id: number }
const events: string[] = []
function record(e: string): void { events.push(e) }
effect function boom(code: number): number!Invalid {
  throw new Invalid({ code, detail: "bad" })
}
effect function inner(): number!Missing {
  throw new Missing({ id: 9 })
}
effect function nested(): number {
  return boom(7) catch effect (e) => {
    const v = try boom(100) catch (e2) => match (e2) { when Invalid: e2.code; }
    const w = try inner() catch (e3) => 1
    return match (e) { when Invalid: e.code * 1000 + v + w; }
  }
}
effect function finalizerFails(): number!(Invalid | Missing) {
  return try scoped(effect {
    const a = try acquireRelease(sync(() => 1), (r) => fail(new Missing({ id: r })))
    const b = try acquireRelease(sync(() => 2), (r) => sync(() => record("release:" + r)))
    record("body")
    if (a + b === 3) throw new Invalid({ code: 5, detail: "body" })
    return a + b
  })
}
effect function slotRoundTrip(): string {
  $rt.fail(new Invalid({ code: 7, detail: "bad" }))
  const saved = $rt.saveError()
  $rt.clear()
  $rt.fail(new Missing({ id: 9 }))
  $rt.clear()
  $rt.restoreError(saved)
  const seen = [$rt.failed, $rt.errTag, $rt.err_Invalid_code, $rt.err_Invalid_detail].join(" ")
  $rt.clear()
  return seen
}
console.log(runSync(nested()))
console.log(runSync(slotRoundTrip()))
console.log(exitOf(() => runSync(finalizerFails())), JSON.stringify(events))
` + exitOfSrc

func TestNestedCatchAndFinalizerFailureMerge(t *testing.T) {
	_, out := runVibe(t, errorSlotSrc)
	expectOutput(t, out,
		// Theorem 1A: nested catches of the same error type leave the outer e.code at 7.
		"7101",
		// Theorem 1A: restoreError returns the exact outer failure after an inner one was caught.
		"1 1 7 bad",
		// Theorem 1B: the root run throws the body failure, and its cause holds the body
		// failure, then the finalizer failure, in order.
		`{"err":{"_tag":"Invalid","$tag":1,"code":5,"detail":"body"},"cause":[{"_tag":"Fail","error":{"_tag":"Invalid","$tag":1,"code":5,"detail":"body"}},{"_tag":"Fail","error":{"_tag":"Missing","$tag":2,"id":1}}]} ["body","release:2"]`)
}

const scopeMaskSrc = `
error Invalid { code: number; detail: string }
const events: string[] = []
function record(e: string): void { events.push(e) }
function open(id: number) { record("acquire:" + id); return { id } }
effect function masked(): number {
  uninterruptible {
    record("in:" + $rt.uninterruptible)
    $rt.interrupt(7)
    record("pending:" + $rt.pendingInterrupt + ":" + $rt.failed)
    restore {
      record("unreachable-restore")
    }
    record("unreachable")
  }
  return 1
}
effect function resources(stop: boolean): number!Invalid {
  const total = try scoped(effect {
    const a = try acquireRelease(sync(() => open(1)), (r) => effect { record("release:" + r.id + ":mask=" + $rt.uninterruptible) })
    record("between")
    const b = try acquireRelease(sync(() => open(2)), (r) => sync(() => record("release:" + r.id)))
    const c = try acquireRelease(sync(() => open(3)), (r) => sync(() => record("release:" + r.id)))
    if (stop) throw new Invalid({ code: 1, detail: "stop" })
    return a.id + b.id + c.id
  })
  record("after-scope:" + $rt.uninterruptible + ":" + $rt.scopes.mark())
  const u = try uninterruptible(sync(() => $rt.uninterruptible))
  return total + u
}
console.log(runSync(resources(false)))
console.log(exitOf(() => runSync(resources(true))))
console.log(JSON.stringify(events.splice(0)))
console.log(exitOf(() => runSync(masked())))
console.log(JSON.stringify(events))
` + exitOfSrc

func TestScopedLIFOCleanupAndMasks(t *testing.T) {
	_, out := runVibe(t, scopeMaskSrc)
	run := `"acquire:1","between","acquire:2","acquire:3","release:3","release:2","release:1:mask=1"`
	expectOutput(t, out,
		"7",
		`{"err":{"_tag":"Invalid","$tag":1,"code":1,"detail":"stop"},"cause":[{"_tag":"Fail","error":{"_tag":"Invalid","$tag":1,"code":1,"detail":"stop"}}]}`,
		// Theorem 2A and 2B: strict LIFO on success and on failure, finalizers
		// masked, and the mask and scope stack back at 0 after the scope.
		"["+run+`,"after-scope:0:0",`+run+"]",
		// Theorem 2C: the interrupt stays pending inside the mask and is
		// delivered when restore drops the mask to 0. The root run then throws.
		`{"err":{},"cause":[{"_tag":"Interrupt","fiberId":7}]}`,
		`["in:1","pending:true:0"]`)
}

const recursionSrc = `
error Missing { id: number }
effect function descend(n: number, stop: number): number!Missing {
  if (n === stop) throw new Missing({ id: n })
  if (n === 0) return 0
  const previous = try descend(n - 1, stop)
  return previous + 1
}
effect function isEven(n: number): boolean { if (n === 0) return true; return try isOdd(n - 1) }
effect function isOdd(n: number): boolean { if (n === 0) return false; return try isEven(n - 1) }
effect function sum(n: number): number {
  if (n === 0) return 0
  return n + (try sum(n - 1))
}
effect function depths(): string {
  const deep = try descend(30000, -1)
  const caught = descend(30000, 5) catch (e) => match (e) { when Missing: -e.id; }
  return deep + " " + caught + " " + $rt.syncDepth
}
console.log(runSync(depths()))
console.log(exitOf(() => runSync(descend(30000, 5))))
console.log(runSync(isEven(30001)), runSync(sum(30000)), runSync(descend(100, -1)), runSync(sum(60000)))
` + exitOfSrc

func TestDeepRecursionTrampoline(t *testing.T) {
	ts, out := runVibe(t, recursionSrc)
	// Theorem 4: depth 30000 succeeds and fails cleanly, with the same result
	// as direct recursion and no RangeError.
	expectOutput(t, out, "30000 -5 0", `{"err":{"_tag":"Missing","$tag":1,"id":5},"cause":[{"_tag":"Fail","error":{"_tag":"Missing","$tag":1,"id":5}}]}`, "false 450015000 100 1800030000")
	for _, want := range []string{"const $MAX_SYNC_DEPTH = 256 as const;", "function* descend$t(", "$TrampolineNum($rt, descend$t($rt, n - 1, stop))"} {
		if !strings.Contains(ts, want) {
			t.Errorf("emitted TS missing %q", want)
		}
	}
}

const coldSrc = `
let count = 0
effect function bump(by: number): number { count += by; return count }
effect function main(): string {
  const e = effect { count++; return count }
  const a = try e
  const b = try e
  const lazy = bump(10)
  const before = count
  const c = try lazy
  const d = try lazy
  return [a, b, before, c, d].join(",")
}
console.log(runSync(main()))
`

func TestColdEffectEscapeRunsFreshEachTry(t *testing.T) {
	ts, out := runVibe(t, coldSrc)
	// a=1 and b=2: each try re-executes the block. The untried bump(10) does
	// not run until it is tried, then runs once per try.
	expectOutput(t, out, "1,2,2,12,22")
	// The effect block is one thunk. The untried call goes through bump's cold
	// factory, which captures the evaluated argument and defers only the body.
	for _, want := range []string{"const lazy = bump$cold(10);", "function bump$cold($0: number): $ColdEffect<number> {"} {
		if !strings.Contains(ts, want) {
			t.Errorf("emitted TS missing %q", want)
		}
	}
	if strings.Count(ts, "new $ColdEffect(") != 1 {
		t.Errorf("expected one inline $ColdEffect thunk")
	}
}

const bridgeSrc = `
import { Effect } from "effect"
error Invalid { code: number; detail: string }
effect function viaBridge(n: number): number!Invalid {
  const a = try Effect.succeed(n + 1)
  const b = try Effect.flatMap(Effect.succeed(a), (x) => Effect.fail(new Invalid({ code: x, detail: "foreign" })))
  return a + b
}
effect function ok(n: number): number {
  return try Effect.map(Effect.succeed(n), (x) => x * 2)
}
console.log(await runPromise(ok(21)))
try { await runPromise(viaBridge(1)) } catch (err) { console.log(JSON.stringify({ err, cause: $causeOf(err) })) }
`

func TestForeignEffectBridgeGlue(t *testing.T) {
	ts := emitFiles(t, map[string]string{"/app/main.vibe": bridgeSrc})
	// A foreign effect may suspend, so the analyzer's tier picks the sync or the async bridge.
	for _, want := range []string{`import * as $FX from "effect";`, "$FX.Effect.runSyncExit(eff)", "$FX.Effect.runPromiseExit(", "{ signal: ctl.signal }", "($rt, Effect.map(Effect.succeed(n), (x) => x * 2))"} {
		if !strings.Contains(ts, want) {
			t.Errorf("bridge output missing %q", want)
		}
	}
	modules := effectModules()
	if modules == "" {
		t.Skip("Effect 4 is unavailable at experiments/node_modules/effect; bridge glue checked statically only")
	}
	out := runTS(t, ts, func(dir string) {
		if err := os.Symlink(modules, filepath.Join(dir, "node_modules")); err != nil {
			t.Fatal(err)
		}
	})
	// Exit.Failure comes back as a typed failure, which the root run throws.
	expectOutput(t, out, "42", `{"err":{"_tag":"Invalid","$tag":1,"code":2,"detail":"foreign"},"cause":[{"_tag":"Fail","error":{"_tag":"Invalid","$tag":1,"code":2,"detail":"foreign"}}]}`)
}

func TestMultiModuleProgram(t *testing.T) {
	ts := emitFiles(t, map[string]string{
		"/app/main.vibe": `import { half } from "./lib/math.vibe"
import { label } from "./util.ts"
effect function main(): string { return label(half(8) catch (e) => match (e) { when Odd: -e.n; }) + label(half(3) catch (e) => match (e) { when Odd: -e.n; }) }
console.log(runSync(main()))
`,
		"/app/lib/math.vibe": `export error Odd { n: number }
export effect function half(n: number): number!Odd { if (n % 2 !== 0) throw new Odd({ n }); return n / 2 }
`,
		"/app/util.ts": "export function label(n: number): string { return \"<\" + n + \">\" }\n",
	})
	if strings.Contains(ts, `"./`) || strings.Contains(ts, `"effect"`) {
		t.Fatalf("local imports must merge into one module with no effect import:\n%s", ts)
	}
	expectOutput(t, runTS(t, ts, nil), "<4><-3>")
}

// TestEmittedProgramsCompileTyped runs the Bun AOT type checker over the
// lowered forms and requires at least 95% typed property accesses.
func TestEmittedProgramsCompileTyped(t *testing.T) {
	for name, src := range map[string]string{"data": dataMatchSrc, "provide": provideSrc, "errors": errorSlotSrc, "scopes": scopeMaskSrc, "recursion": recursionSrc, "cold": coldSrc} {
		t.Run(name, func(t *testing.T) {
			// Typed means not looked up by name, the perf gate's definition. A root runner
			// reads the boxed failure, so shape-tested accesses on that cold path are expected.
			if typed := compileTyped(t, Output{MainTS: emitFiles(t, map[string]string{"/app/main.vibe": src})}); typed < 95 {
				t.Errorf("typed accesses %.1f%%, want >= 95%%", typed)
			}
		})
	}
}
