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

// runNative emits src as C, compiles it with clang or cc, runs it, and
// returns its standard output.
func runNative(t *testing.T, src string) string {
	t.Helper()
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/main.vibe", PathKey: "/main.vibe"}, src)
	prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	cc := "clang"
	if _, err := exec.LookPath(cc); err != nil {
		cc = "cc"
		if _, err := exec.LookPath(cc); err != nil {
			t.Skip("neither clang nor cc is available")
		}
	}
	tmp := t.TempDir()
	cPath, binPath := filepath.Join(tmp, "main.c"), filepath.Join(tmp, "main")
	csrc, unsupported := Emit(prog, Options{Threads: 1})
	if len(unsupported) != 0 {
		t.Fatalf("unsupported: %v", unsupportedMessages(unsupported))
	}
	if err := os.WriteFile(cPath, []byte(csrc), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(cc, "-O1", "-std=c17", "-pthread", "-Wno-parentheses-equality", "-fsanitize=address", "-o", binPath, cPath).CombinedOutput(); err != nil {
		t.Fatalf("%s failed: %v\n%s\n%s", cc, err, out, csrc)
	}
	cmd := exec.Command(binPath)
	cmd.Env = append(os.Environ(), "ASAN_OPTIONS=detect_leaks=0")
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("native binary failed: %v\nstdout: %s\nstderr: %s", err, stdout.String(), stderr.String())
	}
	return stdout.String()
}

// TestNativeTemplatesOwnTheirStorage checks that a template longer than any
// fixed buffer is written in full, and that a second template does not
// overwrite the first one's value.
func TestNativeTemplatesOwnTheirStorage(t *testing.T) {
	long := strings.Repeat("x", 300)
	src := "export effect function main(): void {\n  const s = \"" + long + "\"\n  const n = 1\n  const t = `${s}${n}`\n  const a = `a${n}`\n  const b = `b${n}`\n  console.log(a, b, t)\n}\n"
	if got, want := runNative(t, src), "a1 b1 "+long+"1\n"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// TestNativeNumberConversion checks Number on signed, padded and empty
// integer strings against JavaScript's results.
func TestNativeNumberConversion(t *testing.T) {
	src := "export effect function main(): void {\n  const a = Number(\"-2\")\n  const b = Number(\" 42 \")\n  const c = Number(\"\")\n  const d = Number(\"+7\")\n  console.log(a, b, c, d)\n}\n"
	if got, want := runNative(t, src), "-2 42 0 7\n"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// TestNativeNumberRefusesNonIntegers checks that a conversion the native
// preview cannot represent stops the program with a message instead of
// printing a wrong number.
func TestNativeNumberRefusesNonIntegers(t *testing.T) {
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/main.vibe", PathKey: "/main.vibe"}, "export effect function main(): void {\n  const a = Number(\"abc\")\n  console.log(a)\n}\n")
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
	if out, err := exec.Command("cc", "-std=c17", "-pthread", "-Wno-parentheses-equality", "-o", binPath, cPath).CombinedOutput(); err != nil {
		t.Fatalf("cc: %v\n%s", err, out)
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if err == nil || !strings.Contains(string(out), "Number of abc") || strings.Contains(string(out), "-1") {
		t.Fatalf("expected a refusal naming the input, got err=%v output=%q", err, out)
	}
}

// TestNativeConsoleLogFormats checks console.log with no arguments, a
// boolean and a fractional double against JavaScript's output.
func TestNativeConsoleLogFormats(t *testing.T) {
	src := "export effect function main(): void {\n  console.log()\n  const f = performance.now() * 0.0 + 1.5\n  console.log(true, f)\n}\n"
	if got, want := runNative(t, src), "\ntrue 1.5\n"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func unsupportedMessages(us []Unsupported) []string {
	var out []string
	for _, u := range us {
		out = append(out, u.Message+": "+vibelangaot.SourceSlice(u.File, u.Node))
	}
	return out
}

func mustEmit(t *testing.T, prog *vibelangaot.Program) string {
	t.Helper()
	csrc, unsupported := Emit(prog, Options{Threads: 1})
	if len(unsupported) != 0 {
		t.Fatalf("unsupported: %v", unsupportedMessages(unsupported))
	}
	return csrc
}
