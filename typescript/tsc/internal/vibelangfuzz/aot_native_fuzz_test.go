package vibelangfuzz

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/nativeemit"
)

// aotNativeRun compiles body, the statements of an exported effect main, with
// the native preview and runs it. asan builds with AddressSanitizer. It
// returns standard output, standard error and the exit status.
func aotNativeRun(t *testing.T, body string, asan bool) (string, string, int) {
	t.Helper()
	return aotNativeRunWith(t, "", body, asan)
}

// aotNativeEmit compiles prelude, then body as the statements of an exported
// effect main, to C with the native preview. It returns the C source and
// the forms the preview refused.
func aotNativeEmit(t *testing.T, prelude, body string) (string, []nativeemit.Unsupported) {
	t.Helper()
	src := prelude + "export effect function main(): void {\n" + body + "\n}\n"
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/main.vibe", PathKey: "/main.vibe"}, src)
	if diags := sf.Diagnostics(); len(diags) != 0 {
		t.Fatalf("generated VibeLang does not parse: %s\n%s", diags[0].MessageText(), src)
	}
	prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatal(err)
	}
	return nativeemit.Emit(prog, nativeemit.Options{Threads: 1})
}

// aotNativeRunWith is aotNativeRun with VibeLang declarations before main.
func aotNativeRunWith(t *testing.T, prelude, body string, asan bool) (string, string, int) {
	t.Helper()
	cc, err := exec.LookPath("cc")
	if err != nil {
		t.Skip("cc is unavailable")
	}
	csrc, unsupported := aotNativeEmit(t, prelude, body)
	if len(unsupported) != 0 {
		t.Fatalf("native preview refused %q: %s\n%s%s", vibelangaot.SourceSlice(unsupported[0].File, unsupported[0].Node), unsupported[0].Message, prelude, body)
	}
	dir := t.TempDir()
	cPath, bin := filepath.Join(dir, "main.c"), filepath.Join(dir, "main")
	if err := os.WriteFile(cPath, []byte(csrc), 0o600); err != nil {
		t.Fatal(err)
	}
	args := []string{"-O0", "-std=c17", "-pthread", "-o", bin, cPath}
	if asan {
		args = append([]string{"-fsanitize=address", "-fno-omit-frame-pointer"}, args...)
	}
	if out, err := exec.Command(cc, args...).CombinedOutput(); err != nil {
		t.Fatalf("cc: %v\n%s\n%s%s", err, out, prelude, body)
	}
	cmd := exec.Command(bin)
	cmd.Env = append(os.Environ(), "ASAN_OPTIONS=detect_leaks=0:abort_on_error=0")
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	code := 0
	if err := cmd.Run(); err != nil {
		exit, ok := err.(*exec.ExitError)
		if !ok {
			t.Fatal(err)
		}
		code = exit.ExitCode()
	}
	return stdout.String(), stderr.String(), code
}

// aotBunEval runs body as plain TypeScript under Bun, the reference for the
// native preview, and returns its standard output.
func aotBunEval(t *testing.T, oracle aotOracle, body string) string {
	t.Helper()
	return aotBunEvalWith(t, oracle, "", body)
}

// aotBunEvalWith is aotBunEval with TypeScript declarations before main.
func aotBunEvalWith(t *testing.T, oracle aotOracle, prelude, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "reference.ts")
	if err := os.WriteFile(path, []byte(prelude+"function main(): void {\n"+body+"\n}\nmain()\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(oracle.bun, "--no-install", "run", path).CombinedOutput()
	if err != nil {
		t.Fatalf("bun: %v\n%s\n%s", err, out, body)
	}
	return string(out)
}

// aotJSString renders s as a JavaScript string literal: every rune outside
// printable ASCII is a \u escape, astral runes as surrogate pairs.
func aotJSString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"' || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r >= 0x20 && r < 0x7f:
			b.WriteRune(r)
		default:
			for _, u := range utf16.Encode([]rune{r}) {
				fmt.Fprintf(&b, "\\u%04x", u)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

var aotNativeAlphabet = []string{"x", "y", "é", "😀", "z", " ", "7"}

// aotNativeText returns a string of n units drawn from the alphabet by seed.
func aotNativeText(seed []byte, at, n int) string {
	var b strings.Builder
	for i := range n {
		k := 0
		if len(seed) > 0 {
			k = int(seed[(at+i)%len(seed)])
		}
		b.WriteString(aotNativeAlphabet[(k+i)%len(aotNativeAlphabet)])
	}
	return b.String()
}

// FuzzAOTNativeTemplates builds up to six template strings whose literal and
// interpolated parts total around and past 256 bytes, keeps every one live
// until the last is built, and prints them all under AddressSanitizer. Each
// printed value and its UTF-16 length must equal the Go-computed string:
// no template may write past a buffer or overwrite an earlier one.
func FuzzAOTNativeTemplates(f *testing.F) {
	startShortBudget(f)
	for _, n := range []int{0, 1, 100, 254, 255, 256, 257, 300, 511, 600} {
		f.Add(byte(n%7), byte(n), byte(n>>8), []byte("seed"))
		f.Add(byte(5), byte(n), byte(n>>8), []byte{byte(n), 3, 1})
	}
	f.Fuzz(func(t *testing.T, count, lenLo, lenHi byte, text []byte) {
		total := (int(lenHi)%3)*256 + int(lenLo)
		var body, want strings.Builder
		var names []string
		for i := range 1 + int(count)%6 {
			head := aotNativeText(text, i, (total+i*37)%331)
			mid := aotNativeText(text, i+1, (total*3+i)%97)
			fmt.Fprintf(&body, "  const s%d = %s\n  const n%d = %d\n", i, aotJSString(mid), i, total-i*13)
			fmt.Fprintf(&body, "  const t%d = `%s${s%d}-${n%d}`\n", i, strings.ReplaceAll(head, "`", ""), i, i)
			value := fmt.Sprintf("%s%s-%d", head, mid, total-i*13)
			fmt.Fprintf(&want, "%s %d\n", value, len(utf16.Encode([]rune(value))))
			names = append(names, fmt.Sprintf("t%d", i))
		}
		for _, n := range names {
			fmt.Fprintf(&body, "  console.log(%s, %s.length)\n", n, n)
		}
		out, stderr, code := aotNativeRun(t, body.String(), true)
		if code != 0 || out != want.String() {
			t.Fatalf("exit %d\nstdout %q\nwant   %q\nstderr %s\n%s", code, out, want.String(), stderr, body.String())
		}
	})
}
