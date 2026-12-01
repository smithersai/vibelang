package vibelangfuzz

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
)

// FuzzAOTNativeIndex reads and writes a try.all result of a generated
// length at a generated index, as a literal or a variable. The native
// preview must run a literal index inside the result exactly as Bun runs
// the same array, and must refuse every other index when it emits the C.
// Before the fix, xs[2] on a two-element result read past the allocation.
func FuzzAOTNativeIndex(f *testing.F) {
	oracle := aotOracleForTest(f)
	for _, s := range [][3]byte{{2, 2, 0}, {2, 1, 1}, {4, 3, 2}, {1, 0, 0}, {3, 255, 0}, {2, 0, 1}} {
		f.Add(s[0], s[1], s[2])
	}
	f.Fuzz(func(t *testing.T, nRaw, kRaw, form byte) {
		n, k := 1+int(nRaw)%4, int(int8(kRaw))%6
		calls := make([]string, n)
		for i := range calls {
			calls[i] = fmt.Sprintf("chunk(%d, %d)", i, n)
		}
		access := fmt.Sprintf("xs[%d]", k)
		if int(form)%3 == 1 {
			access = "xs[k]"
		}
		use := fmt.Sprintf("  console.log(%s)", access)
		if int(form)%3 == 2 {
			use = fmt.Sprintf("  %s = 9\n  console.log(xs[0])", access)
		}
		decl := fmt.Sprintf("  const k = %d\n", k)
		native := decl + "  const xs = try.all [" + strings.Join(calls, ", ") + "]\n" + use
		reference := decl + "  const xs = [" + strings.Join(calls, ", ") + "]\n" + use
		_, unsupported := aotNativeEmit(t, "effect function chunk(i: number, n: number): number { return i * 10 + n }\n", native)
		inside := int(form)%3 != 1 && k >= 0 && k < n
		if !inside {
			if len(unsupported) == 0 {
				t.Fatalf("index %d of %d elements was not refused:\n%s", k, n, native)
			}
			return
		}
		out, stderr, code := aotNativeRunWith(t, "effect function chunk(i: number, n: number): number { return i * 10 + n }\n", native, true)
		want := aotBunEvalWith(t, oracle, "function chunk(i: number, n: number): number { return i * 10 + n }\n", reference)
		if code != 0 || out != want {
			t.Fatalf("native exit %d\nnative %q\nbun    %q\nstderr %q\n%s", code, out, want, stderr, native)
		}
	})
}

// FuzzAOTNativeHostShadow declares a program function with a host call's
// spelling (Number) and calls it with generated arguments, directly, inside
// console.log arguments and inside a template. Every call must run the
// program's function, as Bun does. Before the fix the native preview
// replaced Number(4) with the host conversion and printed 4.
func FuzzAOTNativeHostShadow(f *testing.F) {
	oracle := aotOracleForTest(f)
	f.Add(int8(1), int8(4), byte(0))
	f.Add(int8(-3), int8(0), byte(1))
	f.Add(int8(0), int8(7), byte(2))
	f.Fuzz(func(t *testing.T, k, arg int8, form byte) {
		decl := fmt.Sprintf("function Number(n: number): number { return n * 2 + %d }\n", k)
		var body string
		switch int(form) % 3 {
		case 0:
			body = fmt.Sprintf("  console.log(Number(%d))", arg)
		case 1:
			body = fmt.Sprintf("  const v = Number(%d) + 1\n  console.log(v, Number(v))", arg)
		default:
			body = fmt.Sprintf("  console.log(`n=${Number(%d)}`)", arg)
		}
		out, stderr, code := aotNativeRunWith(t, decl, body, false)
		want := aotBunEvalWith(t, oracle, decl, body)
		if code != 0 || out != want {
			t.Fatalf("native exit %d\nnative %q\nbun    %q\nstderr %q\n%s%s", code, out, want, stderr, decl, body)
		}
	})
}

// aotCoercionVibe and aotCoercionTS declare, in VibeLang and TypeScript,
// the functions whose number parameters, returns and error fields
// FuzzAOTNativeArgCoercion passes generated values through.
const aotCoercionVibe = `error Bad { n: number }
function id(n: number): number { return n }
function half(n: number): number { return n / 2 }
effect function eid(n: number): number { return n }
effect function fail(v: number): number!Bad { throw new Bad({ n: v + 0 }) }
`

const aotCoercionTS = `function id(n: number): number { return n }
function half(n: number): number { return n / 2 }
function eid(n: number): number { return n }
`

// FuzzAOTNativeArgCoercion passes generated doubles to number parameters of
// plain and effect functions, returns them through number results, and
// stores them in a number error field. A value JavaScript holds as an
// integer of at most 2^53 must print as Bun prints it; any other must stop
// the program with the runtime refusal before that line prints. Before the
// fix, id(1.5) printed 1.
func FuzzAOTNativeArgCoercion(f *testing.F) {
	oracle := aotOracleForTest(f)
	for _, v := range []float64{1.5, 2, 0.5, -3, 1e300, 9007199254740992, 4.000000000000001} {
		f.Add(math.Float64bits(v), byte(0))
		f.Add(math.Float64bits(v), byte(2))
	}
	f.Fuzz(func(t *testing.T, bits uint64, form byte) {
		v := math.Float64frombits(bits)
		if math.IsNaN(v) || math.IsInf(v, 0) || v == 0 {
			v = float64(bits%1000003) / 4
		}
		lit := strconv.FormatFloat(v, 'g', -1, 64)
		call := []string{"id(x)", "half(x)", "try eid(x)", "id(id(x) + 0)"}[int(form)%4]
		body := fmt.Sprintf("  const z = performance.now() * 0\n  const x = z + %s\n  console.log(\"start\")\n  console.log(%s)", lit, call)
		out, stderr, code := aotNativeRunWith(t, aotCoercionVibe, body, false)
		want := aotBunEvalWith(t, oracle, aotCoercionTS, strings.ReplaceAll(body, "try ", ""))
		exact := v == math.Trunc(v) && math.Abs(v) <= 1<<53
		if call == "half(x)" {
			exact = exact && math.Mod(v, 2) == 0
		}
		switch {
		case exact && code == 0 && out == want:
		case !exact && aotRefusal(stderr, code) && out == "start\n":
		default:
			t.Fatalf("x = %s: native exit %d printed %q (stderr %q); Bun prints %q\n%s", lit, code, out, stderr, want, body)
		}
		if int(form)%3 == 0 {
			_, stderr, code := aotNativeRunWith(t, aotCoercionVibe, "  const z = performance.now() * 0\n  try fail(z + "+lit+")", false)
			if refused := aotRefusal(stderr, code); refused == exact {
				t.Fatalf("error field n = %s: exit %d, stderr %q", lit, code, stderr)
			}
		}
	})
}
