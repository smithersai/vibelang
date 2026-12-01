package vibelangfuzz

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

func aotOracleForTest(t testing.TB) aotOracle {
	t.Helper()
	bun := os.Getenv("BUN_AOT_BIN")
	if bun == "" {
		bun = os.Getenv("BUN_AOT")
	}
	configured := bun != ""
	if !configured {
		bun = "bun"
	}
	bin, err := exec.LookPath(bun)
	if err != nil {
		if configured {
			t.Fatalf("configured Bun %q: %v", bun, err)
		}
		t.Skipf("Bun is unavailable: %v", err)
	}
	bin, err = filepath.Abs(bin)
	if err != nil {
		t.Fatal(err)
	}
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for dir := root; ; dir = filepath.Dir(dir) {
		modules := filepath.Join(dir, "experiments", "node_modules")
		pkg := filepath.Join(modules, "effect")
		if _, err := os.Stat(filepath.Join(pkg, "dist", "index.js")); err == nil {
			var manifest struct{ Version string }
			data, err := os.ReadFile(filepath.Join(pkg, "package.json"))
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(data, &manifest); err != nil {
				t.Fatal(err)
			}
			if manifest.Version != "4.1.6" {
				t.Fatalf("Effect baseline version = %q, want 4.1.6", manifest.Version)
			}
			return aotOracle{bun: bin, nodeModules: modules}
		}
		if filepath.Dir(dir) == dir {
			t.Skip("Effect 4 baseline unavailable at experiments/node_modules/effect/dist/index.js")
		}
	}
}

func aotCompareBinary(o aotOracle, dir string, want vibelangaot.DiffOracleResult) error {
	binary := filepath.Join(dir, "aot-oracle")
	_, err := aotCommand(dir, o.bun, "compile", "main.aot.ts", "--trim", "--outfile", binary,
		"--disallow-code-generation-from-strings=strict")
	if err != nil {
		return fmt.Errorf("bun compile: %w", err)
	}
	got, err := runAOTDiffJSON(dir, binary, "Bun AOT binary")
	if err != nil {
		return err
	}
	if err := CompareDiffOracleResults(want, got); err != nil {
		return fmt.Errorf("Bun AOT binary: %w", err)
	}
	return nil
}

func aotMatrixFailure(tag, fields string) string {
	return fmt.Sprintf(`{"_tag":"Failure","reasons":[{"_tag":"Fail","error":{"_tag":%q,"fields":%s}}]}`, tag, fields)
}

// TestAOTDifferentialMatrix checks generated pairs and their expected outcomes.
func TestAOTDifferentialMatrix(t *testing.T) {
	oracle := aotOracleForTest(t)
	revision, err := aotCommand("", oracle.bun, "--revision")
	if err != nil {
		t.Fatal(err)
	}
	canary := strings.HasPrefix(string(revision), "1.4.6-canary")
	finalizers := []string{"acquire:4", "acquire:5", "acquire:6", "body", "release:6", "release:5", "release:4"}
	tests := []struct {
		name    string
		seed    []byte
		value   any
		failure string
		trace   []string
	}{
		{name: "nested-catches", seed: []byte{0, 0, 4}, value: 18, trace: []string{"outer-recovery", "leaf:4"}},
		{name: "nested-success", seed: []byte{0, 1, 5}, value: 10, trace: []string{"leaf:5"}},
		{name: "merged-services", seed: []byte{1, 2, 5}, value: 32, trace: []string{"read:8"}},
		{name: "scoped-success", seed: []byte{2, 1, 4}, value: 15, trace: finalizers},
		{name: "scoped-failure", seed: []byte{2, 0, 4}, failure: aotMatrixFailure("Invalid", `{"code":5,"detail":"scope"}`), trace: finalizers},
		{name: "recursion-unwind", seed: []byte{3, 0, 3}, value: 9, trace: []string{"down:3", "down:2", "down:1", "down:0", "up:1", "up:2", "up:3"}},
		{name: "recursion-failure", seed: []byte{3, 2, 3}, failure: aotMatrixFailure("Missing", `{"id":1}`), trace: []string{"down:3", "down:2", "down:1"}},
		{name: "match-invalid", seed: []byte{4, 0, 5}, value: "bad:5", trace: []string{"dispatch:0"}},
		{name: "match-missing", seed: []byte{4, 1, 5}, value: "missing:6", trace: []string{"dispatch:1"}},
		{name: "match-denied", seed: []byte{4, 2, 5}, value: "role-5", trace: []string{"dispatch:2"}},
		{name: "match-success", seed: []byte{4, 3, 5}, value: "ok", trace: []string{"dispatch:3"}},
		{name: "sendable-parallel", seed: []byte{5, 1, 1}, value: []int{1090, 71909, 1158}, trace: []string{"parallel:start", "parallel:end"}},
		{name: "catch-preserves-defect", seed: []byte{6, 0, 4}, failure: `{"_tag":"Failure","reasons":[{"_tag":"Die","defect":"defect:4"}]}`, trace: []string{"before"}},
		{name: "catch-preserves-interrupt", seed: []byte{6, 1, 4}, failure: `{"_tag":"Failure","reasons":[{"_tag":"Interrupt","fiberId":73}]}`, trace: []string{"before"}},
		{name: "short-circuit-skips-failure", seed: []byte{7, 0, 4}, value: 5, trace: []string{"success"}},
		{name: "short-circuit-forces-and", seed: []byte{7, 1, 4}, failure: aotMatrixFailure("Invalid", `{"code":4,"detail":"branch"}`), trace: []string{"fail"}},
		{name: "conditional-forces-branch", seed: []byte{7, 2, 4}, failure: aotMatrixFailure("Invalid", `{"code":4,"detail":"branch"}`), trace: []string{"fail"}},
		{name: "second-acquire-failure", seed: []byte{8, 0, 4}, failure: aotMatrixFailure("Invalid", `{"code":5,"detail":"acquire"}`), trace: []string{"open:4", "open:5", "close:4"}},
		{name: "sync-scope-success", seed: []byte{8, 3, 4}, value: 9, trace: []string{"open:4", "open:5", "close:5", "close:4"}},
		{name: "sync-recursion-failure", seed: []byte{3, 3, 3}, failure: aotMatrixFailure("Missing", `{"id":2}`), trace: []string{"down:3", "down:2"}},
		{name: "catch-preserves-compound-cause", seed: []byte{6, 2, 4}, failure: `{"_tag":"Failure","reasons":[{"_tag":"Die","defect":{"name":"Error","message":"defect:4"}},{"_tag":"Interrupt","fiberId":73}]}`, trace: []string{"before"}},
		{name: "catch-recovers-typed-failure", seed: []byte{6, 0, 33, 0}, value: 99, trace: []string{"before", "caught"}},
		{name: "async-cold-reuse", seed: []byte{9, 0, 4}, value: 20, trace: []string{"created:5", "body:5", "body:5", "forced:5"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pair := generateAOTDiffPair(tt.seed)
			err := oracle.run(pair, func(dir string, baseline vibelangaot.DiffOracleResult) error {
				var exit any = map[string]any{"_tag": "Success", "value": tt.value}
				if tt.failure != "" {
					exit = json.RawMessage(tt.failure)
				}
				want := vibelangaot.DiffOracleResult{Kind: "effect", Exit: exit, Called: []string{}, Events: tt.trace}
				if err := CompareDiffOracleResults(want, baseline); err != nil {
					return fmt.Errorf("Effect 4 baseline expectation: %w", err)
				}
				if canary {
					t.Run("compiled-binary", func(t *testing.T) {
						if err := aotCompareBinary(oracle, dir, baseline); err != nil {
							t.Fatal(err)
						}
					})
				}
				return nil
			})
			if err != nil {
				t.Fatalf("seed %x: %v\nVibeLang:%s", tt.seed, err, pair.VibeSource)
			}
		})
	}
}

// FuzzAOTDifferential compares Bun AOT execution with Effect 4 for bounded programs.
func FuzzAOTDifferential(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	f.Add([]byte{})
	for scenario := range aotPairs {
		for mode, input := range []byte{4, 129, 255, 0} {
			f.Add([]byte{byte(scenario), byte(mode), input})
		}
	}
	f.Fuzz(func(t *testing.T, seed []byte) {
		pair := generateAOTDiffPair(seed)
		if err := oracle.run(pair, nil); err != nil {
			t.Fatalf("seed %x: %v\nVibeLang:%s\nEffect 4:\n%s", seed, err, pair.VibeSource, pair.Effect4Source)
		}
	})
}

// generateAOTDiffPair uses the first byte to select a scenario and the rest to
// vary its inputs. The loop and recursion bounds keep each run short.
func generateAOTDiffPair(seed []byte) AOTDiffCase {
	var prefix [2]byte
	copy(prefix[:], seed)
	scenario, mode := prefix[0]%byte(len(aotPairs)), prefix[1]%4
	var input uint32
	for i := 2; i < len(seed); i++ {
		input = input*31 + uint32(seed[i])
	}
	common := fmt.Sprintf(`const input: number = %d
const mode: number = %d
const events: string[] = []
function record(event: string): void { events.push(event) }
`, input%1024, mode)
	pair := aotPairs[scenario]
	entry := aotPromiseSettlement
	if mode == 3 && !pair.async {
		entry = aotSyncSettlement
	}
	return AOTDiffCase{
		VibeSource:    common + aotVibeErrors + pair.vibe + entry,
		Effect4Source: aotEffectErrors + common + pair.effect + aotEffectExit,
		parallel:      pair.parallel,
	}
}

const (
	aotVibeErrors = `
error Invalid { code: number; detail: string }
error Missing { id: number }
error Denied { role: string }
`
	aotEffectErrors = `import { Cause, Context, Data, Effect, Exit, Layer } from "effect"
class Invalid extends Data.TaggedError("Invalid")<{ code: number; detail: string }> {}
class Missing extends Data.TaggedError("Missing")<{ id: number }> {}
class Denied extends Data.TaggedError("Denied")<{ role: string }> {}
`
)

var aotPairs = [...]struct {
	vibe, effect    string
	async, parallel bool
}{
	{vibe: `
effect function leaf(n: number): number!Invalid {
  record("leaf:" + n)
  if (n % 2 === 0) throw new Invalid({ code: n, detail: "even" })
  return n * 2
}
effect function recover(n: number): number {
  return leaf(n) catch (e) => match (e) {
    when Invalid: e.code + e.detail.length;
  }
}
effect function outer(n: number): number!Missing {
  if (mode === 0) throw new Missing({ id: n })
  return try recover(n)
}
export effect function main(): number {
  return outer(input) catch effect (e) => {
    record("outer-recovery")
    const value = try recover(input)
    return value + 10
  }
}
`, effect: `
const leaf = Effect.fnUntraced(function* (n: number) {
  record("leaf:" + n)
  if (n % 2 === 0) return yield* Effect.fail(new Invalid({ code: n, detail: "even" }))
  return n * 2
})
const recover = (n: number) => Effect.catchTag(leaf(n), "Invalid", (e) =>
  Effect.succeed(e.code + e.detail.length))
const outer = (n: number) => mode === 0 ? Effect.fail(new Missing({ id: n })) : recover(n)
const main = () => Effect.catchTag(outer(input), "Missing", () => Effect.gen(function* () {
  record("outer-recovery")
  return (yield* recover(input)) + 10
}))
`},
	{vibe: `
service Source { read(n: number): number!! }
service Scale { scale(n: number): number!! }
const SourceLive = Layer.succeed(Source, { read: (n: number) => succeed(n + 3) })
const ScaleLive = Layer.succeed(Scale, { scale: (n: number) => succeed(n * (mode + 2)) })
const AppLive = Layer.merge(SourceLive, ScaleLive)
effect function readBoth(n: number): number!!(Source | Scale) {
  const source = try Source
  const value = try source.read(n)
  record("read:" + value)
  const scaler = try Scale
  return try scaler.scale(value)
}
export effect function main(): number {
  provide AppLive { return try readBoth(input) }
}
`, effect: `
class Source extends Context.Service<Source, { read(n: number): Effect.Effect<number> }>()("Source") {}
class Scale extends Context.Service<Scale, { scale(n: number): Effect.Effect<number> }>()("Scale") {}
const SourceLive = Layer.succeed(Source, { read: (n: number) => Effect.succeed(n + 3) })
const ScaleLive = Layer.succeed(Scale, { scale: (n: number) => Effect.succeed(n * (mode + 2)) })
const AppLive = Layer.merge(SourceLive, ScaleLive)
const main = () => Effect.provide(Effect.gen(function* () {
  const source = yield* Source
  const value = yield* source.read(input)
  record("read:" + value)
  const scaler = yield* Scale
  return yield* scaler.scale(value)
}), AppLive)
`},
	{vibe: `
function open(id: number) { record("acquire:" + id); return { id } }
export effect function main(): number!Invalid {
  return try scoped(effect {
    const a = try acquireRelease(sync(() => open(input)), r => sync(() => record("release:" + r.id)))
    const b = try acquireRelease(sync(() => open(a.id + 1)), r => sync(() => record("release:" + r.id)))
    const c = try acquireRelease(sync(() => open(b.id + 1)), r => sync(() => record("release:" + r.id)))
    record("body")
    if (mode === 0) throw new Invalid({ code: b.id, detail: "scope" })
    return a.id + b.id + c.id
  })
}
`, effect: `
const open = (id: number) => Effect.acquireRelease(
  Effect.sync(() => { record("acquire:" + id); return { id } }),
  resource => Effect.sync(() => record("release:" + resource.id)))
const main = () => Effect.scoped(Effect.gen(function* () {
  const a = yield* open(input)
  const b = yield* open(a.id + 1)
  const c = yield* open(b.id + 1)
  record("body")
  if (mode === 0) return yield* Effect.fail(new Invalid({ code: b.id, detail: "scope" }))
  return a.id + b.id + c.id
}))
`},
	{vibe: `
effect function descend(n: number, stop: number): number!Missing {
  record("down:" + n)
  if (n === stop) throw new Missing({ id: n })
  if (n === 0) return input
  const previous = try descend(n - 1, stop)
  record("up:" + n)
  return previous + n
}
export effect function main(): number!Missing {
  return try descend(input % 32, mode - 1)
}
`, effect: `
function descend(n: number, stop: number): Effect.Effect<number, Missing> {
  return Effect.gen(function* () {
    record("down:" + n)
    if (n === stop) return yield* Effect.fail(new Missing({ id: n }))
    if (n === 0) return input
    const previous = yield* descend(n - 1, stop)
    record("up:" + n)
    return previous + n
  })
}
const main = () => descend(input % 32, mode - 1)
`},
	{vibe: `
effect function dispatch(): string!(Invalid | Missing | Denied) {
  record("dispatch:" + mode)
  if (mode === 0) throw new Invalid({ code: input, detail: "bad" })
  if (mode === 1) throw new Missing({ id: input + 1 })
  if (mode === 2) throw new Denied({ role: "role-" + input })
  return "ok"
}
export effect function main(): string {
  return dispatch() catch (e) => match (e) {
    when Invalid: e.detail + ":" + e.code;
    when Missing: "missing:" + e.id;
    when Denied: e.role;
  }
}
`, effect: `
const dispatch = Effect.fnUntraced(function* () {
  record("dispatch:" + mode)
  if (mode === 0) return yield* Effect.fail(new Invalid({ code: input, detail: "bad" }))
  if (mode === 1) return yield* Effect.fail(new Missing({ id: input + 1 }))
  if (mode === 2) return yield* Effect.fail(new Denied({ role: "role-" + input }))
  return "ok"
})
const main = () => Effect.catchTags(dispatch(), {
  Invalid: e => Effect.succeed(e.detail + ":" + e.code),
  Missing: e => Effect.succeed("missing:" + e.id),
  Denied: e => Effect.succeed(e.role),
})
`},
	{async: true, parallel: true, vibe: `
effect function chunk(n: number, work: number): number {
  let acc = n
  for (let i = 0; i < work; i++) { acc = (acc * 33 + i) | 0 }
  return acc
}
export effect function main(): number[] {
  const work = 1 + input % 128
  record("parallel:start")
  const r = try.all [chunk(input, work), chunk(input + 1, work + mode), chunk(input - 1, work + 2)]
  record("parallel:end")
  return [r[0], r[1], r[2]]
}
`, effect: `
const chunk = (n: number, work: number) => Effect.sync(() => {
  let acc = n
  for (let i = 0; i < work; i++) { acc = (acc * 33 + i) | 0 }
  return acc
})
const main = Effect.fnUntraced(function* () {
  const work = 1 + input % 128
  record("parallel:start")
  const r = yield* Effect.all([
    chunk(input, work), chunk(input + 1, work + mode), chunk(input - 1, work + 2),
  ], { concurrency: "unbounded" })
  record("parallel:end")
  return r
})
`},
	{async: true, vibe: `
import { Cause, Effect } from "effect"
effect function suspect(): number!Invalid {
  record("before")
  if (input === 1023) throw new Invalid({ code: input, detail: "typed" })
  if (mode === 0) return try Effect.die("defect:" + input)
  if (mode === 2) return try Effect.failCause(Cause.combine(
    Cause.die(new Error("defect:" + input)),
    Cause.interrupt(73),
  ))
  return try Effect.failCause(Cause.interrupt(73))
}
export effect function main(): number {
  return suspect() catch () => { record("caught"); return 99 }
}
`, effect: `
const main = () => Effect.catch(Effect.suspend(() => {
  record("before")
  if (input === 1023) return Effect.fail(new Invalid({ code: input, detail: "typed" }))
  if (mode === 0) return Effect.die("defect:" + input)
  if (mode === 2) return Effect.failCause(Cause.combine(
    Cause.die(new Error("defect:" + input)),
    Cause.interrupt(73),
  ))
  return Effect.failCause(Cause.interrupt(73))
}), () => Effect.sync(() => { record("caught"); return 99 }))
`},
	{vibe: `
effect function failBoolean(): boolean!Invalid {
  record("fail")
  throw new Invalid({ code: input, detail: "branch" })
}
effect function success(): number {
  record("success")
  return input + 1
}
export effect function main(): number!Invalid {
  const and = (mode === 1) && (try failBoolean())
  return mode === 2 ? (try failBoolean()) ? 1 : 0 : (try success()) + Number(and)
}
`, effect: `
const failBoolean = () => Effect.suspend(() => {
  record("fail")
  return Effect.fail(new Invalid({ code: input, detail: "branch" }))
})
const success = () => Effect.sync(() => { record("success"); return input + 1 })
const main = () => Effect.gen(function* () {
  const and = mode === 1 && (yield* failBoolean())
  return mode === 2 ? (yield* failBoolean()) ? 1 : 0 : (yield* success()) + Number(and)
})
`},
	{vibe: `
effect function open(id: number, failOpen: boolean): number!Invalid {
  record("open:" + id)
  if (failOpen) throw new Invalid({ code: id, detail: "acquire" })
  return id
}
export effect function main(): number!Invalid {
  return try scoped(effect {
    const a = try acquireRelease(open(input, false), id => sync(() => record("close:" + id)))
    const b = try acquireRelease(open(input + 1, mode % 2 === 0), id => sync(() => record("close:" + id)))
    return a + b
  })
}
`, effect: `
const open = (id: number, failOpen: boolean) => Effect.acquireRelease(
  Effect.suspend(() => {
    record("open:" + id)
    return failOpen ? Effect.fail(new Invalid({ code: id, detail: "acquire" })) : Effect.succeed(id)
  }),
  id => Effect.sync(() => record("close:" + id)),
)
const main = () => Effect.scoped(Effect.gen(function* () {
  const a = yield* open(input, false)
  const b = yield* open(input + 1, mode % 2 === 0)
  return a + b
}))
`},
	{async: true, vibe: `
effect function delayed(n: number): number {
  try sleep(1)
  record("body:" + n)
  return n * 2
}
export effect function main(): number {
  let n = input
  const cold = delayed(++n)
  record("created:" + n)
  const first = try cold
  const second = try cold
  record("forced:" + n)
  return first + second
}
`, effect: `
const delayed = (n: number) => Effect.gen(function* () {
  yield* Effect.sleep(1)
  record("body:" + n)
  return n * 2
})
const main = () => Effect.gen(function* () {
  let n = input
  const cold = delayed(++n)
  record("created:" + n)
  const first = yield* cold
  const second = yield* cold
  record("forced:" + n)
  return first + second
})
`},
}
