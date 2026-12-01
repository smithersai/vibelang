package vibelangfuzz

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"unicode/utf16"
)

const aotNumberAlphabet = "0123456789xXoObBeE+-. aAfF\tIn_9"

// aotSafeInteger matches strings JavaScript converts to an integer of at most
// 2^53 in magnitude that the native preview must convert, not refuse.
var aotSafeInteger = regexp.MustCompile(`^[ \t]*[+]?[0-9]{1,15}[ \t]*$`)

// FuzzAOTNativeNumber converts generated strings with Number in the native
// preview and in Bun: signs, radix prefixes (doubled and malformed),
// exponents, fractions, padding and out-of-range values. The native result
// must equal JavaScript's, or the program must stop with exit status 70 and
// a refusal; a plain small integer must never be refused.
func FuzzAOTNativeNumber(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	for _, s := range []string{"0x0x10", "1e100", "-2", " 42 ", "+7", "0b101", "0o17", "1.0", "1.5", "", "-0", "9007199254740993",
		"0x1fffffffffffff", "0x20000000000001", ".5", "5.", "e5", "1e", "1_000", "Infinity", "0x", "0b2", "-0x10", "1e3", "12e-1",
		"00012", "0xFF", "0Xff", "+", "-", ".", "1.2.3", "\t5\t", "0b", "0o8", "1e-5", "100e-2", "  ", "9007199254740992"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		var b strings.Builder
		for i := 0; i < len(raw) && i < 24; i++ {
			c := raw[i]
			if !strings.ContainsRune(aotNumberAlphabet, rune(c)) {
				c = aotNumberAlphabet[int(c)%len(aotNumberAlphabet)]
			}
			b.WriteByte(c)
		}
		s := b.String()
		body := "  console.log(Number(" + aotJSString(s) + "))"
		out, stderr, code := aotNativeRun(t, body, false)
		want := aotBunEval(t, oracle, body)
		switch {
		case code == 0 && out == want:
		case code == 70 && strings.Contains(stderr, "native preview represents") && !aotSafeInteger.MatchString(s):
		default:
			t.Fatalf("Number(%q): native exit %d printed %q (stderr %q); JavaScript prints %q", s, code, out, stderr, want)
		}
	})
}

var aotStringPool = []string{"", "abc", "é", "😀", "a😀b", "xé😀y", "hello world", strings.Repeat("z", 300), "/users/42", "ab", "a\x00b"}

// aotSliceSplitsPair reports whether JavaScript's s.slice(start, end) has a
// non-empty result whose start, or whose end short of the string's end,
// falls between the two units of a surrogate pair: the one slice the
// native preview refuses, since UTF-8 cannot hold half a pair.
func aotSliceSplitsPair(s string, start int, hasEnd bool, end int) bool {
	units := utf16.Encode([]rune(s))
	n := len(units)
	rel := func(i int) int {
		if i < 0 {
			return max(i+n, 0)
		}
		return min(i, n)
	}
	from, to := rel(start), n
	if hasEnd {
		to = rel(end)
	}
	inside := func(k int) bool { return k > 0 && k < n && utf16.IsSurrogate(rune(units[k])) && units[k] >= 0xDC00 }
	return to > from && (inside(from) || to != n && inside(to))
}

// aotRefusedLine returns the index of the first printed line of the string
// operations body whose slice the native preview refuses, or -1.
func aotRefusedLine(a, b string, i, j int) int {
	switch {
	case aotSliceSplitsPair(a, i, false, 0):
		return 2
	case aotSliceSplitsPair(a, i, true, j):
		return 3
	case aotSliceSplitsPair(b, j, false, 0) || aotSliceSplitsPair(a, -1, false, 0):
		return 4
	}
	return -1
}

// FuzzAOTNativeStringOps runs concatenation with strings, numbers and
// booleans, UTF-16 length, slice with generated indexes, comparisons and
// startsWith in the native preview and in Bun. Every line must match; the
// one permitted refusal is a slice that would split a surrogate pair, and
// it may only end the output.
func FuzzAOTNativeStringOps(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	for a := range aotStringPool {
		f.Add(byte(a), byte(a+3), int8(a-5), int8(2-a))
	}
	f.Add(byte(3), byte(4), int8(1), int8(-1))
	f.Add(byte(10), byte(1), int8(0), int8(1))
	f.Fuzz(func(t *testing.T, ai, bi byte, i, j int8) {
		a, b := aotStringPool[int(ai)%len(aotStringPool)], aotStringPool[int(bi)%len(aotStringPool)]
		body := fmt.Sprintf(`  const a = %s
  const b = %s
  const i = %d
  const j = %d
  console.log(a + b, a + i, i + a, a + (i < j), a.length + b.length)
  console.log(a === b, a !== b, i === j, i < j, !(i >= j), a.startsWith(b))
  console.log(a.slice(i))
  console.log(a.slice(i, j))
  console.log(b.slice(j) + a.slice(-1))`, aotJSString(a), aotJSString(b), i%8, j%8)
		if strings.Contains(a+b, "\x00") {
			if _, unsupported := aotNativeEmit(t, "", body); len(unsupported) == 0 {
				t.Fatalf("a string holding NUL was not refused:\n%s", body)
			}
			return
		}
		out, stderr, code := aotNativeRun(t, body, false)
		want := aotBunEval(t, oracle, body)
		refused := aotRefusedLine(a, b, int(i%8), int(j%8))
		lines := strings.SplitAfter(want, "\n")
		switch {
		case refused < 0 && code == 0 && out == want:
		case refused >= 0 && code == 70 && strings.Contains(stderr, "surrogate pair") && out == strings.Join(lines[:refused], ""):
		default:
			t.Fatalf("native exit %d (refusal expected at line %d)\nnative %q\nbun    %q\nstderr %q\n%s", code, refused, out, want, stderr, body)
		}
	})
}

// FuzzAOTNativeDoubles formats generated doubles, and results of arithmetic
// on them, with console.log and template strings in the native preview and
// in Bun. The output must be identical: JavaScript's shortest round-trip
// digits with its fixed and exponential notation thresholds.
func FuzzAOTNativeDoubles(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	for _, v := range []float64{100, 0.1, 0.3, 1e21, 1e20, 123e-9, 1e-7, 1e-6, -1.5, 5e-324, math.MaxFloat64, 1 << 53, 0.000001234, 123456789012345680000, 2.5e-7, 1.7976931348623157e+300} {
		f.Add(math.Float64bits(v))
	}
	f.Add(uint64(0))
	f.Add(math.Float64bits(math.Copysign(0, -1)))
	f.Add(uint64(0x3ff0000000000001))
	f.Add(uint64(0x4340000000000001))
	f.Fuzz(func(t *testing.T, bits uint64) {
		v := math.Float64frombits(bits)
		if math.IsNaN(v) || math.IsInf(v, 0) {
			v = float64(bits % 1000003)
		}
		lit := strconv.FormatFloat(v, 'g', -1, 64)
		body := fmt.Sprintf(`  const z = performance.now() * 0
  const x = z + %s
  console.log(x, x * 3, x / 7, x - 1, -x)
  console.log(`+"`${x}|${x / 3}`"+`)`, lit)
		out, stderr, code := aotNativeRun(t, body, false)
		want := aotBunEval(t, oracle, body)
		if code != 0 || out != want {
			t.Fatalf("x = %s: native exit %d\nnative %q\nbun    %q\nstderr %q", lit, code, out, want, stderr)
		}
	})
}
