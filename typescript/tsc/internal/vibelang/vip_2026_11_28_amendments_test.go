package vibelang

import (
	"fmt"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

func errorDiagnosticCodes(t *testing.T, source string) []string {
	t.Helper()
	program, file, _, _ := editorProgram(t, source)
	all := append(program.GetSyntacticDiagnostics(t.Context(), file), program.GetSemanticDiagnostics(t.Context(), file)...)
	var codes []string
	for _, d := range all {
		if d.Category() != diagnostics.CategoryError {
			continue
		}
		prefix := "TS"
		if d.Source() == diagnosticSource {
			prefix = "EK"
			codes = append(codes, fmt.Sprintf("%s%04d", prefix, d.Code()))
			continue
		}
		codes = append(codes, fmt.Sprintf("%s%d", prefix, d.Code()))
	}
	return codes
}

// VIP-5 (2026-11-28): idempotent `try` before `catch` and over `(e catch h)`
// compiles cleanly with the same types and runtime lowering as `e catch h`.
func TestVIP5IdempotentTryOverCatchValid(t *testing.T) {
	source := `
error NotFound { readonly id: string }
type Result = { readonly _tag: "ok"; readonly v: number } | { readonly _tag: "err" }
effect function fetchNum(ok: boolean): number!NotFound {
  if (!ok) throw new NotFound({ id: "a" })
  return 42
}
declare const eff: number!NotFound
declare const maybeEff: (number!NotFound) | undefined
declare const genericEff: (<T>() => T) & (number!NotFound)

export effect function main(raw: string) {
  const a: number = try eff catch () => 0
  const b: number = try fetchNum(false) catch () => 1
  const c: number = try (fetchNum(false)) catch () => 2
  const d: number = try fetchNum(false) catch effect (e) => { return e.id.length }
  const e: number = try fetchNum(false) catch { when NotFound: 3 }
  const f: number = try (eff catch () => 4)
  const g: number = try (fetchNum(false) catch effect (err) => err.id.length)
  const h: number = try (fetchNum(false) catch { when NotFound: 5 })
  const i: number = try ((eff catch () => 6))
  const j: number = try eff as (number!NotFound) catch () => 7
  const k: number = <number!NotFound>try eff catch () => 8
  const l: number = try eff satisfies (number!NotFound) catch () => 9
  const m: number = try maybeEff! catch () => 10
  const n: number = try genericEff<number> catch () => 11
  const r: Result = try (Effect.fail(new NotFound({ id: "x" })) catch () => ({ _tag: "err" }))
  const parsed: any = try (Effect.try(() => JSON.parse(raw)) catch () => null)
  return [a, b, c, d, e, f, g, h, i, j, k, l, m, n, r, parsed]
}
`
	program, file, _, _ := editorProgram(t, source)
	for _, d := range append(program.GetSyntacticDiagnostics(t.Context(), file), program.GetSemanticDiagnostics(t.Context(), file)...) {
		if d.Category() == diagnostics.CategoryError {
			t.Errorf("unexpected error %s%d: %s", d.Source(), d.Code(), d.String())
		}
	}
}

// VIP-5 (2026-11-28): `try (e catch h)` with a non-Effect catch result lowers
// without an extra outer yield*, while nested Effects retain both yields.
func TestVIP5IdempotentTryOverCatchLowering(t *testing.T) {
	source := `
error OuterErr
error InnerErr
effect function plainFail(): number!OuterErr { throw new OuterErr() }
effect function nestedFail(): (number!InnerErr)!OuterErr { return Effect.succeed(7) }

export effect function idempotentDirect() {
  return try plainFail() catch () => 1
}
export effect function idempotentGrouped() {
  return try (plainFail() catch () => 2)
}
export effect function idempotentAny(raw: string) {
  return try (Effect.try(() => JSON.parse(raw)) catch () => null)
}
export effect function nestedParenthesized(): number!OuterErr {
  return (try nestedFail()) catch () => 3
}
export effect function nestedTryOverCatch(): number!InnerErr {
  return try (nestedFail() catch () => Effect.succeed(4))
}
`
	program, file, _, _ := editorProgram(t, source)
	for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("unexpected error: %s", d.String())
		}
	}
	js := emittedJS(t, program)
	var out string
	for name, content := range js {
		if strings.HasSuffix(name, ".js") {
			out = content
		}
	}
	if out == "" {
		t.Fatalf("no JS output emitted: %v", js)
	}
	if strings.Contains(out, "$try(") {
		t.Fatalf("emitted JS must not call $try:\n%s", out)
	}
	// idempotentGrouped and idempotentAny must not double-yield around $catch.
	for _, fnName := range []string{"function idempotentDirect", "function idempotentGrouped", "function idempotentAny"} {
		idx := strings.Index(out, fnName)
		if idx < 0 {
			t.Fatalf("missing %s in emitted JS:\n%s", fnName, out)
		}
		end := strings.Index(out[idx+len(fnName):], "export function ")
		body := out[idx:]
		if end > 0 {
			body = out[idx : idx+len(fnName)+end]
		}
		if strings.Count(body, "yield* (yield*") > 0 || strings.Count(body, "yield* runtime.$catch") != 1 {
			t.Fatalf("%s should yield* runtime.$catch exactly once:\n%s", fnName, body)
		}
	}
	// nestedTryOverCatch MUST run the inner Effect returned by catch with an outer yield*.
	idx := strings.Index(out, "function nestedTryOverCatch")
	if idx < 0 {
		t.Fatalf("missing nestedTryOverCatch:\n%s", out)
	}
	body := out[idx:]
	if strings.Count(body, "yield*") < 2 {
		t.Fatalf("nestedTryOverCatch must retain outer yield* for nested Effect:\n%s", body)
	}
}

// vip5PreservedDiagnosticCases lists the try and catch forms whose earlier
// diagnostics the VIP-5 amendment of 2026-11-28 keeps.
var vip5PreservedDiagnosticCases = []struct {
	name   string
	source string
	want   []string
}{
	{
		name:   "fork head keeps EK0505",
		source: `declare const e: number!string; export effect function f() { return fork e catch () => 0 }`,
		want:   []string{"EK0505"},
	},
	{
		name:   "join head keeps EK0505",
		source: `declare const f: Fiber.Fiber<number, string>; export effect function g() { return join f catch () => 0 }`,
		want:   []string{"EK0505"},
	},
	{
		name:   "compound binary try head keeps EK0505",
		source: `declare const a: number!string; export effect function f() { return try a + 1 catch () => 0 }`,
		want:   []string{"EK0505"},
	},
	{
		name:   "unary minus try head keeps EK0505",
		source: `declare const a: number!string; export effect function f() { return -try a catch () => 0 }`,
		want:   []string{"EK0505"},
	},
	{
		name:   "try nonEffect catch keeps EK0506 without EK0502",
		source: `export effect function f() { return try 42 catch () => 0 }`,
		want:   []string{"EK0506"},
	},
	{
		name:   "try plainCall catch keeps EK0506 without EK0502",
		source: `function plain(): number { return 42 }; export effect function f() { return try plain() catch () => 0 }`,
		want:   []string{"EK0506"},
	},
	{
		name:   "malformed catch block keeps EK0509 without EK0505",
		source: `export effect function f() { return try Effect.fail("x") catch (e) { return 0 } }`,
		want:   []string{"EK0509"},
	},
	{
		name:   "outside effect try e catch keeps EK0501 and EK0504",
		source: `declare const e: number!string; export function f() { return try e catch () => 0 }`,
		want:   []string{"EK0501", "EK0504"},
	},
	{
		name:   "outside effect try (e catch) keeps EK0501 and EK0504",
		source: `declare const e: number!string; export function f() { return try (e catch () => 0) }`,
		want:   []string{"EK0501", "EK0504"},
	},
	{
		name:   "non-catch non-Effect try keeps EK0502",
		source: `export effect function f() { return try 42 }`,
		want:   []string{"EK0502"},
	},
	{
		name:   "double try over catch keeps EK0502",
		source: `declare const e: number!string; export effect function f() { return try (try (e catch () => 0)) }`,
		want:   []string{"EK0502"},
	},
	{
		name:   "parenthesized try on scalar keeps EK0506",
		source: `declare const e: number!string; export effect function f() { return (try e) catch () => 0 }`,
		want:   []string{"EK0506"},
	},
}

// VIP-5 (2026-11-28): preserved diagnostics for non-idempotent heads,
// non-Effect operands, malformed handlers, and outside-effect placement.
func TestVIP5PreservedDiagnostics(t *testing.T) {
	for _, tc := range vip5PreservedDiagnosticCases {
		t.Run(tc.name, func(t *testing.T) {
			got := errorDiagnosticCodes(t, tc.source)
			if len(got) != len(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			for i := range tc.want {
				if got[i] != tc.want[i] {
					t.Fatalf("got %v, want %v", got, tc.want)
				}
			}
		})
	}
}

// VIP-1 (2026-11-28): bare return type annotations on effect functions wrap to
// Effect.Effect<T, never, never> across callers, bodies, overloads, generics,
// and emitted .d.ts declarations.
func TestVIP1BareEffectReturnTypesSemantics(t *testing.T) {
	valid := `
export effect function double(n: number): number { return n * 2 }
export effect function greet(name: string): string { return "hi " + name }
export effect function isEven(n: number): boolean { return n % 2 === 0 }
export effect function noop(): void { try Effect.void }
export effect function makeObj(): { readonly a: number } { return { a: 1 } }
export effect function makeArr(): number[] { return [1, 2] }
export effect function makeRec(): Record<string, number> { return { a: 1 } }
export effect function either(flag: boolean): string | number { return flag ? "a" : 1 }
export effect function anyVal(): any { return 1 }
export effect function unkVal(): unknown { return 1 }
export effect function neverVal(): never { for (;;) {} }
export effect function id<T>(x: T): T { return x }
export effect function fact(n: number): number {
  if (n <= 1) return 1
  return n * try fact(n - 1)
}
export effect function parse(x: string): number
export effect function parse(x: number): string
export effect function parse(x: string | number): number | string {
  return typeof x === "string" ? x.length : String(x)
}
export const arrow = effect (n: number): number => n + 1
export const fnExpr = effect function (s: string): number { return s.length }
export const obj = { effect m(n: number): number { return n * 3 } }
export class Box {
  effect get(): number { return 7 }
  effect pick(x: string): number
  effect pick(x: number): string
  effect pick(x: string | number): number | string {
    return typeof x === "string" ? x.length : String(x)
  }
}
export service ClockSvc {
  static readonly key = "test/ClockSvc"
  now(): number
}
export effect function caller() {
  const e1: Effect.Effect<number, never, never> = double(2)
  const e2: Effect.Effect<void, never, never> = noop()
  const e3: Effect.Effect<number, never, never> = parse("abc")
  const e4: Effect.Effect<string, never, never> = parse(123)
  const e5: Effect.Effect<number, never, never> = id(9)
  const e6: Effect.Effect<never, never, never> = neverVal()
  const v1: number = try e1
  const v2: number = try arrow(4)
  const v3: number = try fnExpr("ok")
  const v4: number = try obj.m(2)
  const v5: number = try new Box().get()
  const v6: number = try new Box().pick("ab")
  const v7: number = try fact(5)
  return [v1, v2, v3, v4, v5, v6, v7, e2, e3, e4, e5, e6]
}
`
	if codes := errorDiagnosticCodes(t, valid); len(codes) != 0 {
		t.Fatalf("expected no errors, got %v", codes)
	}
}

// VIP-1 (2026-11-28): body return-type mismatch, channel escapes (E=never,
// R=never), and Effect-union rejections remain enforced.
func TestVIP1BareEffectReturnTypesErrors(t *testing.T) {
	cases := []struct {
		name   string
		source string
		want   []string
	}{
		{
			name:   "wrong return value triggers TS2322",
			source: `export effect function f(): number { return "wrong" }`,
			want:   []string{"TS2322"},
		},
		{
			name:   "throw violates E=never (EK9201)",
			source: `error Bad; export effect function f(): number { throw new Bad() }`,
			want:   []string{"EK9201"},
		},
		{
			name:   "service requirement violates R=never (EK9202)",
			source: `service Repo { static readonly key = "t/Repo"; get(): number!! }; export effect function f(): number { return try (try Repo).get() }`,
			want:   []string{"EK9202"},
		},
		{
			name:   "union of Effects still reports EK0106",
			source: `error A; error B; export effect function f(): (number!A) | (string!B) { return 1 }`,
			want:   []string{"EK0106"},
		},
		{
			name:   "union of Effect and scalar still reports EK0106",
			source: `error A; export effect function f(): (number!A) | string { return "ok" }`,
			want:   []string{"EK0106"},
		},
		{
			name:   "caller sees Effect not raw number",
			source: `export effect function f(): number { return 1 }; export function g(): number { return f() }`,
			want:   []string{"TS2322"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := errorDiagnosticCodes(t, tc.source)
			if len(got) != len(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			for i := range tc.want {
				if got[i] != tc.want[i] {
					t.Fatalf("got %v, want %v", got, tc.want)
				}
			}
		})
	}
}

// VIP-1 (2026-11-28): emitted .d.ts and .d.vibe.ts declarations wrap bare
// effect return annotations as Effect.Effect<T, never, never>.
func TestVIP1BareEffectReturnTypesDeclarations(t *testing.T) {
	source := `
export effect function double(n: number): number { return n * 2 }
export effect function log(msg: string): void { try Console.log(msg) }
export effect function id<T>(x: T): T { return x }
export effect function either(flag: boolean): string | number { return flag ? "a" : 1 }
export effect function parse(x: string): number
export effect function parse(x: number): string
export effect function parse(x: string | number): number | string {
  return typeof x === "string" ? x.length : String(x)
}
export const arrow = effect (n: number): number => n + 1
export const fnExpr = effect function (s: string): boolean { return s.length > 0 }
export class Svc {
  effect get(): number { return 1 }
}
export default effect (n: number): number => n * 2
`
	tsconfig := `{"compilerOptions":{"target":"ES2022","module":"NodeNext","strict":true,"skipLibCheck":true,"declaration":true},"files":["main.vibe"]}`
	program, file, _, _ := editorProgramConfig(t, source, editorPackageJSON, editorPackages, tsconfig)
	for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("unexpected error: %s", d.String())
		}
	}
	outputs := emitProgramOutputs(t, program)
	var dts, sidecar string
	for name, content := range outputs {
		switch {
		case strings.HasSuffix(name, "/main.d.vibe.ts"):
			sidecar = content
		case strings.HasSuffix(name, "/main.d.ts"):
			dts = content
		}
	}
	if dts == "" && sidecar == "" {
		t.Fatalf("no declaration files emitted: %v", outputs)
	}
	for _, decl := range []struct{ label, text string }{{"main.d.ts", dts}, {"main.d.vibe.ts", sidecar}} {
		if decl.text == "" {
			continue
		}
		// A re-exporting .d.ts delegates to ./main.vibe; check full declarations where emitted.
		if strings.Contains(decl.text, `export * from "./main.vibe"`) {
			continue
		}
		for _, want := range []string{
			`import { Effect } from "effect";`,
			`export declare function double(n: number): Effect.Effect<number, never, never>;`,
			`export declare function log(msg: string): Effect.Effect<void, never, never>;`,
			`export declare function id<T>(x: T): Effect.Effect<T, never, never>;`,
			`export declare function either(flag: boolean): Effect.Effect<string | number, never, never>;`,
			`export declare function parse(x: string): Effect.Effect<number, never, never>;`,
			`export declare function parse(x: number): Effect.Effect<string, never, never>;`,
			`export declare const arrow: (n: number) => Effect.Effect<number, never, never>;`,
			`export declare const fnExpr: (s: string) => Effect.Effect<boolean, never, never>;`,
			`get(): Effect.Effect<number, never, never>;`,
			`declare function _default(n: number): Effect.Effect<number, never, never>;`,
		} {
			if !strings.Contains(decl.text, want) {
				t.Errorf("%s missing %q:\n%s", decl.label, want, decl.text)
			}
		}
	}
}
