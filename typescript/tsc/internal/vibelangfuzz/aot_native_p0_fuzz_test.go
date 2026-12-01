package vibelangfuzz

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
)

// aotNativeCase is a generated program and the lines its native binary prints.
type aotNativeCase struct {
	source string
	want   string
}

// FuzzAOTNativeP0 generates programs around three P0 review findings in the
// native AOT preview and compares what the compiled C prints with what the
// source means: an interpolated string of any length is written inside its
// own storage, an earlier template string keeps its value after a later one
// is built, and Number(text) converts as JavaScript does. The C compiles
// with AddressSanitizer where the host compiler has it, so a write outside a
// buffer fails the run even when the output looks right.
func FuzzAOTNativeP0(f *testing.F) {
	startShortBudget(f)
	cc, err := exec.LookPath("cc")
	if err != nil {
		f.Skip("no C compiler: the native AOT preview cannot be executed")
	}
	p0Seeds(f.Add, 2, []byte{2, 6, 1, 0, 3, 1, 5, 2, 0, 4}, []byte{1, 3, 4, 2, 6, 0, 2, 5, 1, 1, 9}, []byte{3, 0, 5, 1, 2, 4, 6, 3, 2, 7, 8, 4}, []byte{0, 21, 13, 34, 5, 8, 2, 55, 3, 1})
	f.Fuzz(func(t *testing.T, seed []byte) {
		c := generateAOTNativeCase(seed)
		got, err := runAOTNative(t.TempDir(), cc, c.source)
		if err != nil {
			t.Fatalf("seed %x: %v\nVibeLang:\n%s", seed, err, c.source)
		}
		if got = strings.ReplaceAll(got, "-nan", "nan"); got != c.want {
			t.Fatalf("seed %x: native binary printed\n%s\nsource evaluation prints\n%s\nVibeLang:\n%s", seed, got, c.want, c.source)
		}
	})
}

var aotNativeSanitizer = sync.OnceValue(func() []string {
	dir, err := os.MkdirTemp("", "vibelang-asan-*")
	if err != nil {
		return nil
	}
	defer os.RemoveAll(dir)
	probe := filepath.Join(dir, "probe.c")
	if os.WriteFile(probe, []byte("int main(void) { return 0; }\n"), 0o600) != nil {
		return nil
	}
	flags := []string{"-fsanitize=address", "-fno-omit-frame-pointer"}
	if exec.Command("cc", append(flags, "-o", filepath.Join(dir, "probe"), probe)...).Run() != nil {
		return nil
	}
	return flags
})

// runAOTNative emits source with the native preview target, compiles the C
// and returns what the binary prints.
func runAOTNative(dir, cc, source string) (string, error) {
	entry, cPath, binary := filepath.Join(dir, "main.vibe"), filepath.Join(dir, "main.aot.c"), filepath.Join(dir, "main")
	if err := os.WriteFile(entry, []byte(source), 0o600); err != nil {
		return "", err
	}
	sys := &aotEmitSystem{}
	if status := cli.Command(context.Background(), sys, []string{entry, "--target=native", "--preview-native", "--emit-only", "-o", cPath}); status != 0 {
		return "", fmt.Errorf("vibelang aot exited %d: %s", status, sys.output.String())
	}
	args := append([]string{"-O1", "-std=c17", "-pthread", "-w"}, aotNativeSanitizer()...)
	if out, err := exec.Command(cc, append(args, "-o", binary, cPath)...).CombinedOutput(); err != nil {
		return "", fmt.Errorf("%s: %w\n%s", cc, err, out)
	}
	run := exec.Command(binary)
	run.Env = append(os.Environ(), "ASAN_OPTIONS=detect_leaks=0")
	out, err := run.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("native binary: %w\n%s", err, out[:min(len(out), 1500)])
	}
	return string(out), nil
}

func generateAOTNativeCase(seed []byte) aotNativeCase {
	b := &p0Bytes{data: seed}
	if b.pick(2) == 0 {
		return aotNativeTemplates(b)
	}
	return aotNativeNumbers(b)
}

var aotNativeLengths = [...]int{0, 1, 17, 255, 256, 257, 300, 900}

// aotNativeTemplates builds two to four template strings from numbers,
// string constants of generated lengths and earlier templates, passes one
// through an effect function that builds another, and prints them all.
func aotNativeTemplates(b *p0Bytes) aotNativeCase {
	n := b.pick(200) - 100
	var decls strings.Builder
	fmt.Fprintf(&decls, "  const n = %d\n", n)
	var values, names []string
	for i := range 2 + b.pick(3) {
		text := strings.Repeat(string(rune('a'+i)), aotNativeLengths[b.pick(len(aotNativeLengths))])
		fmt.Fprintf(&decls, "  const s%d = %q\n", i, text)
		template, value := "", ""
		for part := range 1 + b.pick(3) {
			literal := strings.Repeat(string(rune('A'+part)), b.pick(3))
			template, value = template+literal, value+literal
			switch choice, k := b.pick(4), b.pick(90); {
			case choice == 0:
				template, value = template+"${n}", value+strconv.Itoa(n)
			case choice == 1:
				template, value = template+fmt.Sprintf("${n - %d}", k), value+strconv.Itoa(n-k)
			case choice == 2 || len(values) == 0:
				template, value = template+fmt.Sprintf("${s%d}", i), value+text
			default:
				earlier := b.pick(len(values))
				template, value = template+fmt.Sprintf("${t%d}", earlier), value+values[earlier]
			}
		}
		fmt.Fprintf(&decls, "  const t%d = `%s.`\n", i, template)
		values, names = append(values, value+"."), append(names, fmt.Sprintf("t%d", i))
	}
	wrapped := b.pick(len(values))
	fmt.Fprintf(&decls, "  const w = try wrap(%d, t%d)\n", n, wrapped)
	values, names = append(values, fmt.Sprintf("<%s|%d>", values[wrapped], n)), append(names, "w")
	source := "effect function wrap(k: number, s: string): string { return `<${s}|${k}>` }\n" +
		"export effect function main(): void {\n" + decls.String() + "  console.log(" + strings.Join(names, ", ") + ")\n}\n"
	return aotNativeCase{source: source, want: strings.Join(values, " ") + "\n"}
}

var aotNativeNumberBodies = [...]string{"0", "7", "42", "007", "123456789", "1.5", ".5", "5.", "1e3", "2E-2", "0x1f", "0X10", "0b101", "0o17",
	"Infinity", "abc", "1_000", "12px", "", "-", ".", "1e", "0x", "1 2", "9007199254740993", "0.1e+2", "e5", "0x1g", "infinity", "NaN"}

var aotNativeDecimal = regexp.MustCompile(`^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$`)

// jsNumber is JavaScript's Number(text) for ASCII text.
func jsNumber(text string) float64 {
	text = strings.Trim(text, " \t\n\v\f\r")
	if text == "" {
		return 0
	}
	if len(text) > 1 && text[0] == '0' && strings.ContainsRune("xXoObB", rune(text[1])) {
		base := map[byte]int{'x': 16, 'o': 8, 'b': 2}[text[1]|32]
		v, err := strconv.ParseUint(text[2:], base, 64)
		if err != nil {
			return math.NaN()
		}
		return float64(v)
	}
	switch text {
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if !aotNativeDecimal.MatchString(text) {
		return math.NaN()
	}
	v, _ := strconv.ParseFloat(text, 64)
	return v
}

// aotNativeNumbers prints Number(text) for one to five generated texts, as
// literals and through a string constant, and Number of a number.
func aotNativeNumbers(b *p0Bytes) aotNativeCase {
	var body, want strings.Builder
	for i := range 1 + b.pick(5) {
		text := [...]string{"", "-", "+"}[b.pick(3)] + aotNativeNumberBodies[b.pick(len(aotNativeNumberBodies))]
		text = [...]string{"", " ", "  "}[b.pick(3)] + text + [...]string{"", " "}[b.pick(2)]
		value := jsNumber(text)
		switch b.pick(3) {
		case 0:
			fmt.Fprintf(&body, "  console.log(Number(%q))\n", text)
		case 1:
			fmt.Fprintf(&body, "  const s%d = %q\n  console.log(Number(s%d))\n", i, text, i)
		default:
			k := b.pick(1000) - 500
			fmt.Fprintf(&body, "  const k%d = %d\n  console.log(Number(k%d))\n", i, k, i)
			value = float64(k)
		}
		switch {
		case math.IsNaN(value):
			want.WriteString("nan\n")
		case math.IsInf(value, 1):
			want.WriteString("inf\n")
		case math.IsInf(value, -1):
			want.WriteString("-inf\n")
		default:
			fmt.Fprintf(&want, "%.2f\n", value)
		}
	}
	return aotNativeCase{source: "export effect function main(): void {\n" + body.String() + "}\n", want: want.String()}
}
