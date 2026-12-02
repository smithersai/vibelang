package vibelangmapper

import (
	"context"
	"io"
	"net"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"gotest.tools/v3/assert"
)

func TestBrandNominal(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		source string
		want   string
	}{
		{
			name:   "basic nominal string",
			source: "brand UserId = string\n",
			want:   "type UserId = Brand.Branded<string, \"app/src/main#UserId\">; const UserId = Brand.nominal<UserId>();\n",
		},
		{
			name:   "exported nominal bigint with semicolon",
			source: "export brand Wei = bigint;\n",
			want:   "export type Wei = Brand.Branded<bigint, \"app/src/main#Wei\">; export const Wei = Brand.nominal<Wei>();\n",
		},
		{
			name:   "global nominal brand",
			source: "export global brand Token = string\n",
			want:   "export type Token = Brand.Branded<string, \"app/src/main#Token\">; export const Token = Brand.nominal<Token>();\n",
		},
		{
			name:   "complex base types",
			source: "brand Pair = readonly [number, number]\nbrand Rec = Record<string, unknown>\nbrand Obj = { a: number; b: string }\n",
			want: "type Pair = Brand.Branded<readonly [number, number], \"app/src/main#Pair\">; const Pair = Brand.nominal<Pair>();\n" +
				"type Rec = Brand.Branded<Record<string, unknown>, \"app/src/main#Rec\">; const Rec = Brand.nominal<Rec>();\n" +
				"type Obj = Brand.Branded<{ a: number; b: string }, \"app/src/main#Obj\">; const Obj = Brand.nominal<Obj>();\n",
		},
		{
			name:   "direct parent brand subtype",
			source: "brand Bytes4 = Uint8Array\nbrand Selector = Bytes4\n",
			want: "type Bytes4 = Brand.Branded<Uint8Array, \"app/src/main#Bytes4\">; const Bytes4 = Brand.nominal<Bytes4>();\n" +
				"type Selector = Bytes4 & Brand.Brand<\"app/src/main#Selector\">; const __Selector = Brand.nominal<Selector>(); const Selector: { (value: Bytes4): Selector; readonly brand: Brand.Constructor<Selector> } = Object.assign((value: Bytes4): Selector => value as Selector, { brand: __Selector });\n",
		},
		{
			name:   "non-brand object intersection remains nominal",
			source: "brand Merged = { a: number } & { b: string }\n",
			want:   "type Merged = Brand.Branded<{ a: number } & { b: string }, \"app/src/main#Merged\">; const Merged = Brand.nominal<Merged>();\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			proj := Project(tc.source, testContext)
			assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
			assert.Equal(t, virtualBody(t, proj), tc.want)
			assert.Assert(t, strings.Contains(proj.Text, "Brand"), "prelude must import Brand: %s", proj.Text)
			assertValidMap(t, proj, tc.source)
			assertParses(t, proj.Text)

			exec := Executable(tc.source, testContext)
			assert.Equal(t, len(exec.Diagnostics), 0, "exec diagnostics: %+v", exec.Diagnostics)
			assertValidMap(t, exec, tc.source)
			assertParses(t, exec.Text)

			js, sm, diags := Emit(tc.source, testContext)
			assert.Equal(t, len(diags), 0, "emit diagnostics: %+v\n%s", diags, js)
			assert.Assert(t, sm != "", "expected source map")
		})
	}
}

func TestBrandRefined(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		source string
		want   string
	}{
		{
			name:   "simple arrow predicate",
			source: "brand Positive = number where (n) => n > 0\n",
			want:   "type Positive = Brand.Branded<number, \"app/src/main#Positive\">; const __Positive: Brand.Constructor<Positive> = Brand.make<Positive>((n) => n > 0); const Positive = Object.assign((value: number) => Effect.fromResult(__Positive.result(value)), { is: __Positive.is, option: __Positive.option, result: __Positive.result, unsafe: __Positive, brand: __Positive });\n",
		},
		{
			name:   "exported refined bigint with error message",
			source: "export brand Uint8 = bigint where (n) => n >= 0n && n <= 255n || \"expected 0..255\"\n",
			want:   "export type Uint8 = Brand.Branded<bigint, \"app/src/main#Uint8\">; const __Uint8: Brand.Constructor<Uint8> = Brand.make<Uint8>((n) => n >= 0n && n <= 255n || \"expected 0..255\"); export const Uint8 = Object.assign((value: bigint) => Effect.fromResult(__Uint8.result(value)), { is: __Uint8.is, option: __Uint8.option, result: __Uint8.result, unsafe: __Uint8, brand: __Uint8 });\n",
		},
		{
			name:   "export global refined Uint8Array",
			source: "export global brand Hash = Uint8Array where (b) => b.length === 32 || \"expected 32 bytes\"\n",
			want:   "export type Hash = Brand.Branded<Uint8Array, \"app/src/main#Hash\">; const __Hash: Brand.Constructor<Hash> = Brand.make<Hash>((b) => b.length === 32 || \"expected 32 bytes\"); export const Hash = Object.assign((value: Uint8Array) => Effect.fromResult(__Hash.result(value)), { is: __Hash.is, option: __Hash.option, result: __Hash.result, unsafe: __Hash, brand: __Hash });\n",
		},
		{
			name:   "block predicate body",
			source: "brand NonEmpty = string where (s) => {\n  if (s.length === 0) return \"empty\"\n  return true\n}\n",
			want:   "type NonEmpty = Brand.Branded<string, \"app/src/main#NonEmpty\">; const __NonEmpty: Brand.Constructor<NonEmpty> = Brand.make<NonEmpty>((s) => {\n  if (s.length === 0) return \"empty\"\n  return true\n}); const NonEmpty = Object.assign((value: string) => Effect.fromResult(__NonEmpty.result(value)), { is: __NonEmpty.is, option: __NonEmpty.option, result: __NonEmpty.result, unsafe: __NonEmpty, brand: __NonEmpty });\n",
		},
		{
			name:   "multiline expression predicate",
			source: "brand Port = number\n  where (p) =>\n    p >= 1 &&\n    p <= 65535\nconst x = 1\n",
			want:   "type Port = Brand.Branded<number, \"app/src/main#Port\">; const __Port: Brand.Constructor<Port> = Brand.make<Port>((p) =>\n    p >= 1 &&\n    p <= 65535); const Port = Object.assign((value: number) => Effect.fromResult(__Port.result(value)), { is: __Port.is, option: __Port.option, result: __Port.result, unsafe: __Port, brand: __Port });\nconst x = 1\n",
		},
		{
			name:   "helper name avoids collision with user identifier",
			source: "const __Positive = 42\nbrand Positive = number where (n) => n > 0\n",
			want:   "const __Positive = 42\ntype Positive = Brand.Branded<number, \"app/src/main#Positive\">; const __Positive_1: Brand.Constructor<Positive> = Brand.make<Positive>((n) => n > 0); const Positive = Object.assign((value: number) => Effect.fromResult(__Positive_1.result(value)), { is: __Positive_1.is, option: __Positive_1.option, result: __Positive_1.result, unsafe: __Positive_1, brand: __Positive_1 });\n",
		},
		{
			name:   "refined subtype of brand",
			source: "brand Positive = number where (n) => n > 0\nbrand BigPositive = Positive where (n) => n > 100\n",
			want: "type Positive = Brand.Branded<number, \"app/src/main#Positive\">; const __Positive: Brand.Constructor<Positive> = Brand.make<Positive>((n) => n > 0); const Positive = Object.assign((value: number) => Effect.fromResult(__Positive.result(value)), { is: __Positive.is, option: __Positive.option, result: __Positive.result, unsafe: __Positive, brand: __Positive });\n" +
				"type BigPositive = Positive & Brand.Brand<\"app/src/main#BigPositive\">; const __BigPositive: Brand.Constructor<BigPositive> = Brand.make<BigPositive>((n) => n > 100); const BigPositive = Object.assign((value: Positive) => Effect.fromResult(__BigPositive.result(value)), { is: __BigPositive.is, option: __BigPositive.option, result: __BigPositive.result, unsafe: __BigPositive, brand: __BigPositive });\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			proj := Project(tc.source, testContext)
			assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
			assert.Equal(t, virtualBody(t, proj), tc.want)
			assert.Assert(t, strings.Contains(proj.Text, "Brand"), "prelude must import Brand: %s", proj.Text)
			assert.Assert(t, strings.Contains(proj.Text, "Effect"), "prelude must import Effect: %s", proj.Text)
			assertValidMap(t, proj, tc.source)
			assertParses(t, proj.Text)

			exec := Executable(tc.source, testContext)
			assert.Equal(t, len(exec.Diagnostics), 0, "exec diagnostics: %+v", exec.Diagnostics)
			assertValidMap(t, exec, tc.source)
			assertParses(t, exec.Text)

			js, _, diags := Emit(tc.source, testContext)
			assert.Equal(t, len(diags), 0, "emit diagnostics: %+v\n%s", diags, js)
		})
	}
}

func TestBrandComposed(t *testing.T) {
	t.Parallel()
	t.Run("local refined brands", func(t *testing.T) {
		source := "brand Positive = number where (n) => n > 0\nbrand Int = number where (n) => Number.isInteger(n)\nexport brand PositiveInt = Positive & Int\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		body := virtualBody(t, proj)
		wantLine := "export type PositiveInt = Positive & Int; const __PositiveInt: Brand.Constructor<PositiveInt> = Brand.all(Positive.brand, Int.brand); export const PositiveInt = Object.assign((value: number) => Effect.fromResult(__PositiveInt.result(value)), { is: __PositiveInt.is, option: __PositiveInt.option, result: __PositiveInt.result, unsafe: __PositiveInt, brand: __PositiveInt });"
		assert.Assert(t, strings.Contains(body, wantLine), "got:\n%s", body)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("imported brands use Brand.Unbranded", func(t *testing.T) {
		source := "import { Positive, Int } from \"./brands\"\nexport brand PositiveInt = Positive & Int\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		body := virtualBody(t, proj)
		wantLine := "export type PositiveInt = Positive & Int; const __PositiveInt: Brand.Constructor<PositiveInt> = Brand.all(Positive.brand, Int.brand); export const PositiveInt = Object.assign((value: Brand.Unbranded<PositiveInt>) => Effect.fromResult(__PositiveInt.result(value)), { is: __PositiveInt.is, option: __PositiveInt.option, result: __PositiveInt.result, unsafe: __PositiveInt, brand: __PositiveInt });"
		assert.Assert(t, strings.Contains(body, wantLine), "got:\n%s", body)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("three composed operands", func(t *testing.T) {
		source := "brand A = number where (n) => n > 0\nbrand B = number where (n) => n < 100\nbrand C = number where (n) => n % 2 === 0\nbrand ABC = A & B & C\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.all(A.brand, B.brand, C.brand)"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})
}

func TestBrandIsNarrowing(t *testing.T) {
	t.Parallel()
	header := "brand Positive = number where (n) => n > 0\nbrand Uint8 = bigint where (n) => n >= 0n && n <= 255n\n"
	cases := []struct {
		name    string
		snippet string
		want    string
	}{
		{
			name:    "if statement",
			snippet: "function f(n: bigint) {\n  if (n is Uint8) { return n }\n  return 0n\n}\n",
			want:    "if (Uint8.is(n)) { return n }",
		},
		{
			name:    "array filter lambda",
			snippet: "function f(nums: number[]) {\n  return nums.filter((n) => n is Positive)\n}\n",
			want:    "nums.filter((n) => Positive.is(n))",
		},
		{
			name:    "ternary condition and branches",
			snippet: "function f(a: number, b: number, c: boolean) {\n  const x = a is Positive ? a : 0\n  const y = c ? a is Positive : b is Positive\n  const z = c ? (a) : b is Positive\n  return [x, y, z]\n}\n",
			want:    "const x = Positive.is(a) ? a : 0\n  const y = c ? Positive.is(a) : Positive.is(b)\n  const z = c ? (a) : Positive.is(b)",
		},
		{
			name:    "complex LHS expressions",
			snippet: "function f(obj: { v: number }, arr: number[], get: () => number, n: number) {\n  const a = obj.v is Positive\n  const b = arr[0] is Positive\n  const c = get() is Positive\n  const d = -n is Positive\n  const e = (n + 1) is Positive\n  const g = n + 1 is Positive\n  const h = !(n is Positive)\n  return [a, b, c, d, e, g, h]\n}\n",
			want: "const a = Positive.is(obj.v)\n" +
				"  const b = Positive.is(arr[0])\n" +
				"  const c = Positive.is(get())\n" +
				"  const d = Positive.is(-n)\n" +
				"  const e = Positive.is((n + 1))\n" +
				"  const g = Positive.is(n + 1)\n" +
				"  const h = !(Positive.is(n))",
		},
		{
			name:    "inside template expression",
			snippet: "function f(n: number) { return `${n is Positive}` }\n",
			want:    "`${Positive.is(n)}`",
		},
		{
			name:    "nested is expression",
			snippet: "function wrap(x: boolean): number { return x ? 1 : -1 }\nfunction f(n: number) { return wrap(n is Positive) is Positive }\n",
			want:    "return Positive.is(wrap(Positive.is(n)))",
		},
		{
			name:    "effect function with try and is",
			snippet: "effect function setDecimals(n: bigint): Uint8!Brand.BrandError {\n  if (n is Uint8) { return n }\n  return try Uint8(n)\n}\n",
			want:    "if (Uint8.is(n)) { return n }",
		},
		{
			name:    "object literal property and method arrow",
			snippet: "function f(n: number) { return { ok: n is Positive, check: (x: number) => x is Positive } }\n",
			want:    "{ ok: Positive.is(n), check: (x: number) => Positive.is(x) }",
		},
		{
			name:    "preserves TS return type predicates while rewriting body",
			snippet: "function check(n: unknown): n is Positive { return n is Positive }\nconst arrow = (n: unknown): n is Positive => n is Positive\ntype Guard = (n: unknown) => n is Positive\ninterface Checker { check(n: unknown): n is Positive; fn: (n: unknown) => n is Positive }\nconst typed: (n: unknown) => n is Positive = (n) => n is Positive\ndeclare function assertPos(n: unknown): asserts n is Positive\n",
			want: "function check(n: unknown): n is Positive { return Positive.is(n) }\n" +
				"const arrow = (n: unknown): n is Positive => Positive.is(n)\n" +
				"type Guard = (n: unknown) => n is Positive\n" +
				"interface Checker { check(n: unknown): n is Positive; fn: (n: unknown) => n is Positive }\n" +
				"const typed: (n: unknown) => n is Positive = (n) => Positive.is(n)\n" +
				"declare function assertPos(n: unknown): asserts n is Positive",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			source := header + tc.snippet
			proj := Project(source, testContext)
			assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
			body := virtualBody(t, proj)
			assert.Assert(t, strings.Contains(body, tc.want), "missing %q in:\n%s", tc.want, body)
			assertValidMap(t, proj, source)
			assertParses(t, proj.Text)

			exec := Executable(source, testContext)
			assert.Equal(t, len(exec.Diagnostics), 0, "exec diagnostics: %+v", exec.Diagnostics)
			assertValidMap(t, exec, source)
			assertParses(t, exec.Text)
		})
	}

	t.Run("forward reference to brand declared later", func(t *testing.T) {
		source := "function check(n: number) { if (n is Positive) return n; return 0 }\nbrand Positive = number where (n) => n > 0\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "if (Positive.is(n))"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("is inside where predicate", func(t *testing.T) {
		source := "brand Positive = number where (n) => n > 0\nbrand BigPos = number where (n) => n is Positive && n > 100\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.make<BigPos>((n) => Positive.is(n) && n > 100)"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})
}

func TestBrandContextualKeywordAndScannerSafety(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		source string
	}{
		{
			name:   "const brand variable",
			source: "const brand = 1\nconst y = brand + 2\n",
		},
		{
			name:   "let brand and reassignment",
			source: "let brand = \"acme\"\nbrand = \"beta\"\n",
		},
		{
			name:   "function named brand and property named brand",
			source: "function brand(x: number) { return x }\nconst obj = { brand: 1, is: true }\nconst v = obj.brand + brand(2)\n",
		},
		{
			name:   "newline between brand and identifier is not a brand declaration",
			source: "const brand = 1\nlet foo = 2\nbrand\nfoo = 3\n",
		},
		{
			name:   "newline before is is not narrowing",
			source: "brand Positive = number where (n) => n > 0\nfunction is(y: number) { return y }\nfunction f(x: number, y: number) {\n  x\n  is(y)\n  x\n  is\n  return Positive\n}\n",
		},
		{
			name:   "strings comments templates and regexes are untouched",
			source: "brand Positive = number where (n) => n > 0\nconst s1 = \"brand Fake = string; n is Positive\"\nconst s2 = 'brand Fake2 = number'\nconst t1 = `brand Fake3 = bigint; n is Positive`\n// brand Fake4 = string\n/* brand Fake5 = number; n is Positive */\nconst re1 = /brand Fake6 = string/\nconst re2 = /n is Positive/g\nconst div = 10 / 2 / 5\n",
		},
		{
			name:   "brand as type assertion is not a brand declaration",
			source: "const brand: unknown = \"hi\"\nconst s = brand as string\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			proj := Project(tc.source, testContext)
			assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
			assertValidMap(t, proj, tc.source)
			assertParses(t, proj.Text)
			// None of the fake brands in strings/comments/regexes may be rewritten.
			assert.Assert(t, !strings.Contains(proj.Text, "Fake = Brand.Branded"), proj.Text)
			assert.Assert(t, !strings.Contains(proj.Text, "Fake2 = Brand.Branded"), proj.Text)
			assert.Assert(t, !strings.Contains(proj.Text, "Fake3 = Brand.Branded"), proj.Text)
			assert.Assert(t, !strings.Contains(proj.Text, "Fake4 = Brand.Branded"), proj.Text)
			assert.Assert(t, !strings.Contains(proj.Text, "Fake5 = Brand.Branded"), proj.Text)
			assert.Assert(t, !strings.Contains(proj.Text, "Fake6 = Brand.Branded"), proj.Text)
			if tc.name == "const brand variable" {
				assert.Equal(t, virtualBody(t, proj), tc.source)
			}
			if tc.name == "newline before is is not narrowing" {
				assert.Assert(t, strings.Contains(proj.Text, "is(y)"), proj.Text)
			}
		})
	}
}

func TestBrandDiagnostics(t *testing.T) {
	t.Parallel()
	t.Run("EK8301 nominal brand in is narrowing", func(t *testing.T) {
		source := "brand UserId = string\nfunction f(x: string) { if (x is UserId) return x; return \"\" }\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeBrandNominalIs))
		d := proj.Diagnostics[0]
		assert.Equal(t, source[d.Start:d.Start+d.Length], "x is UserId")
		assertValidMap(t, proj, source)
	})

	t.Run("EK8302 export default brand", func(t *testing.T) {
		source := "export default brand UserId = string\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeBrandExportDefault))
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("EK8303 generic brand declaration", func(t *testing.T) {
		source := "brand NonEmpty<T> = readonly T[] where (xs) => xs.length > 0\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeBrandInvalidDecl))
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("EK8303 incomplete brand declaration", func(t *testing.T) {
		source := "brand Empty =\nconst x = 1\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeBrandInvalidDecl))
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("EK8304 impure where predicate", func(t *testing.T) {
		for _, kw := range []string{"throw", "try", "await"} {
			var body string
			switch kw {
			case "throw":
				body = "{ throw new Error() }"
			case "try":
				body = "try check(n)"
			case "await":
				body = "await check(n)"
			}
			source := "brand Bad = number where (n) => " + body + "\n"
			proj := Project(source, testContext)
			found := false
			for _, d := range proj.Diagnostics {
				if d.Code == CodeBrandImpurePredicate {
					found = true
					assert.Equal(t, source[d.Start:d.Start+d.Length], kw)
				}
			}
			assert.Assert(t, found, "expected EK8304 for %s: %+v", kw, proj.Diagnostics)
			assertValidMap(t, proj, source)
		}
	})

	t.Run("EK8306 incompatible composed base types", func(t *testing.T) {
		source := "brand A = string where (s) => s.length > 0\nbrand B = number where (n) => n > 0\nbrand Bad = A & B\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeBrandIncompatibleComposition))
		d := proj.Diagnostics[0]
		assert.Equal(t, source[d.Start:d.Start+d.Length], "A & B")
		assertValidMap(t, proj, source)
	})

	t.Run("downstream diagnostic maps back to original coordinates", func(t *testing.T) {
		source := "brand Uint8 = bigint where (n) => n >= 0n && n <= 255n\nconst bad = try Uint8(1n)\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 1, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Diagnostics[0].Code, int32(CodeTryPlacement))
		d := proj.Diagnostics[0]
		assert.Equal(t, source[d.Start:d.Start+d.Length], "try Uint8(1n)")
		assertValidMap(t, proj, source)
	})
}

func TestBrandSpanMapExactPositions(t *testing.T) {
	t.Parallel()
	source := "export brand Uint8 = bigint where (n) => n >= 0n && n <= 255n\nexport function ok(val: bigint) {\n  if (val is Uint8) { return val }\n  return 0n\n}\n"

	for mode, fn := range map[string]func(string, FileContext) Projection{"checking": Project, "executable": Executable} {
		t.Run(mode, func(t *testing.T) {
			proj := fn(source, testContext)
			assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
			assertValidMap(t, proj, source)
			assertParses(t, proj.Text)

			sm := spanmap.New(proj.Segments)

			// 1. Original brand declaration name `Uint8` maps to virtual positions with exact fidelity.
			declNameStart := strings.Index(source, "Uint8")
			declSpans := sm.OriginalToVirtualSpans(core.NewTextRange(declNameStart, declNameStart+len("Uint8")), spanmap.FeatureDefinition)
			assert.Assert(t, len(declSpans) >= 1, "expected mapping for brand name")
			for _, sp := range declSpans {
				assert.Assert(t, sp.Fidelity.IsExact(), "expected exact fidelity, got %v", sp.Fidelity)
				assert.Equal(t, proj.Text[sp.Span.Pos():sp.Span.End()], "Uint8")
			}

			// 2. Original base type `bigint` maps exactly.
			baseStart := strings.Index(source, "bigint")
			baseSpans := sm.OriginalToVirtualSpans(core.NewTextRange(baseStart, baseStart+len("bigint")), spanmap.FeatureHover)
			assert.Assert(t, len(baseSpans) == 1 && baseSpans[0].Fidelity.IsExact())
			assert.Equal(t, proj.Text[baseSpans[0].Span.Pos():baseSpans[0].Span.End()], "bigint")

			// 3. Original predicate `(n) => n >= 0n && n <= 255n` maps exactly.
			predText := "(n) => n >= 0n && n <= 255n"
			predStart := strings.Index(source, predText)
			predSpans := sm.OriginalToVirtualSpans(core.NewTextRange(predStart, predStart+len(predText)), spanmap.FeatureHover)
			assert.Assert(t, len(predSpans) == 1 && predSpans[0].Fidelity.IsExact())
			assert.Equal(t, proj.Text[predSpans[0].Span.Pos():predSpans[0].Span.End()], predText)

			// 4. Inside `if (val is Uint8)` -> `if (Uint8.is(val))`, BOTH `Uint8` and `val`
			//    map bidirectionally with exact fidelity back to their original source spans!
			callIdx := strings.Index(proj.Text, "Uint8.is(val)")
			assert.Assert(t, callIdx >= 0, "expected Uint8.is(val) in:\n%s", proj.Text)

			// Virtual `Uint8` in `Uint8.is(val)` -> original `Uint8` in `val is Uint8`
			origUseNameStart := strings.LastIndex(source, "Uint8")
			mappedName, nameFidelity := sm.VirtualToOriginalSpanForFeature(core.NewTextRange(callIdx, callIdx+len("Uint8")), spanmap.FeatureRename)
			assert.Assert(t, nameFidelity.IsExact(), "expected exact fidelity for narrowed brand name")
			assert.Equal(t, mappedName.Pos(), origUseNameStart)
			assert.Equal(t, source[mappedName.Pos():mappedName.End()], "Uint8")

			// Virtual `val` in `Uint8.is(val)` -> original `val` in `val is Uint8`
			origValStart := strings.Index(source, "val is Uint8")
			virtValStart := callIdx + len("Uint8.is(")
			mappedVal, valFidelity := sm.VirtualToOriginalSpanForFeature(core.NewTextRange(virtValStart, virtValStart+len("val")), spanmap.FeatureRename)
			assert.Assert(t, valFidelity.IsExact(), "expected exact fidelity for narrowed subject")
			assert.Equal(t, mappedVal.Pos(), origValStart)
			assert.Equal(t, source[mappedVal.Pos():mappedVal.End()], "val")
		})
	}
}

func TestBrandHostTransformProtocol(t *testing.T) {
	t.Parallel()
	spawner := contentmapper.SpawnerFunc(func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
		client, server := net.Pipe()
		go func() { _ = Serve(context.Background(), server) }()
		return client, nil
	})
	host := contentmapper.NewHost(t.Context(), spawner, locale.Default)
	defer host.Close()
	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{Package: "vibelang-ts-mapper", Extensions: []string{".vibe"}},
		Manifest:   contentmapper.Manifest{Name: "vibelang-ts-mapper", Version: "0.0.1", Exec: []string{"./bin/vibelang-mapper"}, DynamicConfig: true},
	}
	project := host.Project(contentmapper.ProjectSpec{ConfigFileName: "/p/tsconfig.json", Mappers: []*contentmapper.Mapper{mapper}})
	defer project.Close()

	fileName := tspath.RootedFilePathFromAbsolute("/p/brands.vibe")
	content := "export brand Positive = number where (n) => n > 0\nexport function pick(nums: number[]) { return nums.filter((n) => n is Positive) }\n"
	files, err := contentmapper.TransformAndParse(ast.SourceFileParseOptions{FileName: fileName}, content, mapper, project)
	assert.NilError(t, err)

	file := files.Canonical
	assert.Equal(t, file.OriginalText(), content)
	assert.Assert(t, strings.Contains(file.Text(), "Positive.is(n)"), file.Text())
	assert.Assert(t, strings.Contains(file.Text(), "Brand.make<Positive>"), file.Text())
	for _, d := range file.Diagnostics() {
		if d.Source() == DiagnosticSource {
			t.Errorf("unexpected mapper diagnostic: %v", d)
		}
	}
}

func TestBrandExtraFormsAndIntegration(t *testing.T) {
	t.Parallel()
	t.Run("bare arrow and function predicates plus inline comments", func(t *testing.T) {
		source := "brand /* c1 */ Pos = /* c2 */ number where n => n > 0\nbrand Even = number where function(n) { return n % 2 === 0 }\nfunction f(x: number) { return x /* c3 */ is /* c4 */ Pos && x is Even }\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.make<Pos>(n => n > 0)"), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.make<Even>(function(n) { return n % 2 === 0 })"), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "Pos.is(x) && Even.is(x)"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("brand inside function and namespace", func(t *testing.T) {
		source := "function f(x: number) {\n  brand Local = number where (n) => n > 0\n  return x is Local\n}\nnamespace N {\n  export brand Scoped = string\n}\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "Local.is(x)"), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.nominal<Scoped>()"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)
	})

	t.Run("mixed brand with error service and effect function", func(t *testing.T) {
		source := "brand UserId = string\nexport brand Uint8 = bigint where (n) => n >= 0n && n <= 255n || \"expected 0..255\"\nerror BadValue { raw: bigint }\nexport effect function parse(raw: bigint): Uint8!Brand.BrandError {\n  if (raw is Uint8) {\n    return raw\n  }\n  return try Uint8(raw)\n}\n"
		proj := Project(source, testContext)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Assert(t, strings.Contains(proj.Text, "Brand.Branded<string, \"app/src/main#UserId\">"), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "if (Uint8.is(raw))"), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "$try(Uint8(raw))"), proj.Text)
		assertValidMap(t, proj, source)
		assertParses(t, proj.Text)

		exec := Executable(source, testContext)
		assert.Equal(t, len(exec.Diagnostics), 0, "exec diagnostics: %+v", exec.Diagnostics)
		assertValidMap(t, exec, source)
		assertParses(t, exec.Text)

		js, sm, diags := Emit(source, testContext)
		assert.Equal(t, len(diags), 0, "emit diagnostics: %+v\n%s", diags, js)
		assert.Assert(t, sm != "")
	})

	t.Run("vibex JSX expression narrowing preserves JSX text", func(t *testing.T) {
		source := "brand Positive = number where (n) => n > 0\nexport function Badge(props: { n: number }) {\n  return <span title=\"n is Positive\">{props.n is Positive ? props.n : 0}</span>\n}\n"
		ctx := FileContext{FileName: "/app/src/badge.vibex", ModuleKey: "app/src/badge"}
		proj := Project(source, ctx)
		assert.Equal(t, len(proj.Diagnostics), 0, "diagnostics: %+v", proj.Diagnostics)
		assert.Equal(t, proj.Extension, ".tsx")
		assert.Assert(t, strings.Contains(proj.Text, `title="n is Positive"`), proj.Text)
		assert.Assert(t, strings.Contains(proj.Text, "{Positive.is(props.n) ? props.n : 0}"), proj.Text)
		assertValidMap(t, proj, source)
	})
}
