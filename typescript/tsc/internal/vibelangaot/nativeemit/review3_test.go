package nativeemit

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// review3Prelude declares the helpers the third review's programs call.
const review3Prelude = `error Odd { n: number }
function id(n: number): number { return n }
effect function chunk(i: number, n: number): number { return i + n }
effect function pair(): number {
  const xs = try.all [chunk(0, 1), chunk(1, 1)]
  xs[1] = 7
  return xs[0] * 10 + xs[1]
}
effect function bad(x: number): number!Odd { throw new Odd({ n: x }) }
effect function badField(): number!Odd { throw new Odd({ n: performance.now() * 0 + 0.5 }) }
`

// TestNativeReview3MatchesJavaScript checks each program the third review
// found printing differently from JavaScript; every expected output is
// what Bun prints for the same statements.
func TestNativeReview3MatchesJavaScript(t *testing.T) {
	cases := []struct{ name, prelude, body, want string }{
		{"int-literal-product", "", `console.log(50000 * 50000, 3000000 * 3000000 - 1)`, "2500000000 8999999999999\n"},
		{"conditional-promotes", "", `const f = false
  console.log(f ? 1 : 1.5, !f ? 2 : 0.5)`, "1.5 2\n"},
		{"empty-string-is-false", "", `while ("") { console.log("entered"); break }
  const s = ""
  if (s) { console.log("s") } else { console.log("not s") }
  const n = 0
  if (n) { console.log("n") }
  console.log(s ? "yes" : "no", "x" ? 1 : 2)`, "not s\nno 1\n"},
		{"user-number", "function Number(n: number): number { return n + 1 }\n", `console.log(Number(4))`, "5\n"},
		{"double-argument", "function half(x: number): number { return x }\n", `console.log(id(2.0), half(4 / 2))`, "2 2\n"},
		{"negative-zero", "", `const z = performance.now() * 0
  console.log(-z, ` + "`${-z}`" + `, z, -0, 1 / -0)`, "-0 0 0 -0 -Infinity\n"},
		{"constant-index", "", `console.log(try pair())`, "17\n"},
		{"index-in-main", "", `const xs = try.all [chunk(0, 1), chunk(1, 1)]
  let t = 0
  for (let i = 0; i < 2; i++) { t = t * 10 + xs[i] }
  console.log(xs[0], xs[1], t)`, "1 2 12\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := runNative(t, review3Prelude+tc.prelude+nativeMain(tc.body)); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// TestNativeReview3Stops checks that a value the native representation
// cannot hold exactly stops the program instead of printing a wrong one.
func TestNativeReview3Stops(t *testing.T) {
	for name, body := range map[string]string{
		"double-argument":         "console.log(id(1.5))",
		"variable-index-past-end": "const xs = try.all [chunk(0, 1), chunk(1, 1)]\n  let i = 1\n  i++\n  console.log(xs[i])",
		"product-past-2^53":       "const a = 94906267\n  console.log(a * a)",
		"sum-past-2^53":           "const a = 9007199254740992\n  console.log(a + 1)",
		"double-effect-arg":       "console.log(try bad(performance.now() * 0 + 0.5))",
		"double-error-field":      "console.log(try badField())",
		"negative-zero-int":       "const a = 0\n  console.log(-a)",
		"zero-times-negative":     "const a = 0\n  console.log(a * -3)",
	} {
		t.Run(name, func(t *testing.T) {
			src := review3Prelude + nativeMain(body)
			out, code := runNativeStatus(t, src)
			if code != 70 || !strings.Contains(out, "native preview represents") {
				t.Fatalf("exit %d, output %q; want a refusal with exit 70", code, out)
			}
		})
	}
}

// TestNativeReview3Refuses checks forms the native preview must report
// with AOT005 instead of lowering them to a wrong program.
func TestNativeReview3Refuses(t *testing.T) {
	for name, body := range map[string]string{
		"index-past-end":     "console.log(try pair())\n}\neffect function two(): number {\n  const xs = try.all [chunk(0, 1), chunk(1, 1)]\n  return xs[2]",
		"index-fraction":     "console.log(try pair())\n}\neffect function two(): number {\n  const xs = try.all [chunk(0, 1), chunk(1, 1)]\n  return xs[0.5]",
		"write-past-end":     "console.log(try pair())\n}\neffect function two(): number {\n  const xs = try.all [chunk(0, 1), chunk(1, 1)]\n  xs[2] = 1\n  return 0",
		"nul-literal":        "const s = \"a\\0b\"\n  console.log(s.length)",
		"nul-template":       "const n = 1\n  console.log(`a\\0${n}`)",
		"mixed-conditional":  "const f = false\n  console.log(f ? 1 : \"x\")",
		"spread-error-field": "const base = { n: 1 }\n  throw new Odd({ ...base })",
		"error-not-literal":  "const base = { n: 1 }\n  throw new Odd(base)",
		"error-missing-key":  "throw new Odd({})",
		"struct-condition":   "const o = new Odd({ n: 1 })\n  if (o) { console.log(1) }",
	} {
		t.Run(name, func(t *testing.T) {
			src := review3Prelude + nativeMain(body)
			sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/main.vibe", PathKey: "/main.vibe"}, src)
			prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
			if err != nil {
				t.Fatal(err)
			}
			if _, unsupported := Emit(prog, Options{Threads: 1}); len(unsupported) == 0 {
				t.Fatalf("expected the native preview to refuse:\n%s", body)
			}
		})
	}
}
