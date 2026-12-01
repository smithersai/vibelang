package nativeemit

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// nativeMain wraps body in an exported effect main.
func nativeMain(body string) string {
	return "export effect function main(): void {\n" + body + "\n}\n"
}

// TestNativeValuesMatchJavaScript checks each value form the second review
// found printing differently from JavaScript; every expected line is what
// Bun prints for the same statements.
func TestNativeValuesMatchJavaScript(t *testing.T) {
	cases := []struct{ name, body, want string }{
		{"string-plus-number", `const s = "abc"
  const t: string = s + 1
  console.log(t, 2 + s, s + true)`, "abc1 2abc abctrue\n"},
		{"utf16-length", `const s = "é"
  const e = "a😀"
  console.log(s.length, e.length, "".length)`, "1 3 0\n"},
		{"slice-normalizes", `const s = "abc"
  console.log(s.slice(-1), s.slice(5), s.slice(-9), s.slice(1, 2), s.slice(2, 1), "é😀x".slice(1))`, "c  abc b  😀x\n"},
		{"comparisons-are-booleans", `const a = 1
  console.log(1 === 1, a !== 1, a < 2, !(a >= 0), "x".startsWith("x"))`, "true false true false true\n"},
		{"doubles-print-like-javascript", `const z = performance.now() * 0
  console.log(z + 100, z + 0.1 + 0.2, z + 1e21, z + 123e-9, z - 1.5, z + 1e-7, z + 2 ** 0)`, ""},
		{"integer-division", `const a = 7
  console.log((a / 2) | 0, a % 3, (-a / 2) | 0, a / 7)`, "3 1 -3 1\n"},
		{"bitwise-is-int32", `const a = 1
  console.log(a << 31, (a << 31) >>> 0, ~a, 5 ^ 3)`, "-2147483648 2147483648 -2 6\n"},
		{"number-of-number", `const n = 5
  console.log(Number(n), Number(true), Number(" 0x1f "), Number("-12"))`, "5 1 31 -12\n"},
		{"template-loop-condition", `for (let i = 0; ` + "`${i}`" + ` !== "3"; i++) {
    console.log(i)
  }`, "0\n1\n2\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.want == "" {
				t.Skip("covered by FuzzAOTNativeDoubles")
			}
			if got := runNative(t, nativeMain(tc.body)); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// TestNativeDoubleFormatting checks JavaScript's fixed and exponential
// thresholds for doubles.
func TestNativeDoubleFormatting(t *testing.T) {
	body := `const z = performance.now() * 0
  console.log(z + 100, z + 0.1 + 0.2, z + 1e21, z + 123e-9, z - 1.5, z + 1e-7, z + 0.000001, z + 1e20 * 1.5)`
	if got, want := runNative(t, nativeMain(body)), "100 0.30000000000000004 1e+21 1.23e-7 -1.5 1e-7 0.000001 150000000000000000000\n"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// TestNativeNumberRefusesMalformedAndOutOfRange checks that Number stops the
// program on a second radix prefix and on a value beyond the int64 range,
// instead of returning 16 or invoking an undefined conversion.
func TestNativeNumberRefusesMalformedAndOutOfRange(t *testing.T) {
	for _, s := range []string{"0x0x10", "1e100", "0x", "-0x10", "1.5", "Infinity", "0b102"} {
		t.Run(s, func(t *testing.T) {
			out, code := runNativeStatus(t, nativeMain("console.log(Number(\""+s+"\"))"))
			if code != 70 || !strings.Contains(out, "native preview represents") {
				t.Fatalf("Number(%q): exit %d, output %q; want a refusal with exit 70", s, code, out)
			}
		})
	}
}

// TestNativeRefusesUnloweredForms checks that statements and expressions
// the native preview has no lowering for are reported instead of dropped.
func TestNativeRefusesUnloweredForms(t *testing.T) {
	for name, body := range map[string]string{
		"do-while":      "let i = 0\n  do { i++ } while (i < 3)\n  console.log(i)",
		"for-of":        "for (const c of \"ab\") { console.log(c) }",
		"switch":        "const n = 1\n  switch (n) { case 1: console.log(n) }",
		"string-order":  "console.log(\"a\" < \"b\")",
		"loose-mixed":   "console.log(1 === true)",
		"ternary-try":   "const n = 1\n  const m = n > 0 ? (try half(n)) : 0",
		"array-literal": "const a = [1, 2]",
		"math":          "console.log(Math.floor(1))",
	} {
		t.Run(name, func(t *testing.T) {
			src := "error Odd { n: number }\neffect function half(n: number): number!Odd {\n  if (n % 2 === 1) throw new Odd({ n })\n  return n / 2\n}\n" + nativeMain(body)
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

// TestNativeWhileLoopRuns checks the while loop the second review found
// dropped: it now runs every iteration.
func TestNativeWhileLoopRuns(t *testing.T) {
	body := "let i = 0\n  while (i < 3) {\n    console.log(i)\n    i = i + 1\n  }\n  console.log(\"done\")"
	if got, want := runNative(t, nativeMain(body)), "0\n1\n2\ndone\n"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// runNativeStatus is runNative for programs expected to stop: it returns the
// combined output and exit status.
func runNativeStatus(t *testing.T, src string) (string, int) {
	t.Helper()
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/main.vibe", PathKey: "/main.vibe"}, src)
	prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := exec.LookPath("cc"); err != nil {
		t.Skip("cc is not available")
	}
	tmp := t.TempDir()
	cPath, binPath := filepath.Join(tmp, "main.c"), filepath.Join(tmp, "main")
	if err := os.WriteFile(cPath, []byte(mustEmit(t, prog)), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("cc", "-std=c17", "-pthread", "-o", binPath, cPath).CombinedOutput(); err != nil {
		t.Fatalf("cc: %v\n%s", err, out)
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if exit, ok := err.(*exec.ExitError); ok {
		return string(out), exit.ExitCode()
	}
	return string(out), 0
}
