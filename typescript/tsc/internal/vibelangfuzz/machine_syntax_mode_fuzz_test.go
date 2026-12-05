package vibelangfuzz

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

// syntaxModeForms are effect forms by whether the machine form has a
// spelling for them. A long-only form keeps effect in the machine form, and
// vibe.syntax "machine" must accept it there.
var syntaxModeForms = []struct {
	source   string
	longOnly bool
}{
	{"effect function plain%d(n: number) { return n }", false},
	{"effect function* producer%d(n: number) { yield n }", false},
	{"class Box%d { effect method(n: number) { return n } }", false},
	{"effect function masked%d() { uninterruptible { interruptible { return 1 } } }", false},
	{"effect function* regex%d(re = /[)]/) { yield re }", false},
	{"effect function* template%d<T>(s = `a${1})b`, t = \")\") { yield s }", false},
	{"const arrow%d = effect (n: number) => n", true},
	{"const block%d = effect { return 1 }", true},
	{"const expression%d = effect function named(n: number) { return n }", true},
	{"effect function\nbroken%d(n: number) { return n }", true},
	{"effect function*\nstar%d(n: number) { yield n }", true},
	{"effect function* late%d(n: number)\n{ yield n }", true},
	{"effect function /* a\nb */ commented%d() { return 1 }", true},
}

func syntaxModeConfig(mode string) string {
	return strings.Replace(DefaultConfig, "{", "{\n  \"vibe\": { \"syntax\": \""+mode+"\" },", 1)
}

func countEK3014(t *testing.T, w *Workspace, mode, source string) (int, string) {
	t.Helper()
	result, err := w.Compile(t.Context(), Project{Config: syntaxModeConfig(mode), Files: map[string]string{"main.vibe": source}})
	if err != nil {
		t.Fatal(err)
	}
	count, all := 0, []string{}
	for _, d := range result.Diagnostics {
		all = append(all, d.String())
		if d.Code() == 3014 {
			count++
		}
	}
	return count, strings.Join(all, "\n")
}

// FuzzMachineSyntaxModeAcceptsConverted generates files of effect forms, some
// with a machine spelling and some long-only (an arrow, a block, a function
// expression, a head that breaks before its name or its body), converts each
// to the machine and to the human form, and compiles the result under that
// vibe.syntax mode: EK3014 may never ask for a spelling the converter could
// not write, so a converted file has none. The human source of a form with a
// machine spelling must still be rejected under "machine".
func FuzzMachineSyntaxModeAcceptsConverted(f *testing.F) {
	startShortBudget(f)
	for i := range uint16(24) {
		f.Add(uint16(1)<<(i%13) | i*37)
	}
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, mask uint16) {
		var parts []string
		convertible := 0
		for i, form := range syntaxModeForms {
			if mask&(1<<i) == 0 {
				continue
			}
			parts = append(parts, strings.Replace(form.source, "%d", string(rune('A'+i)), 1))
			if !form.longOnly {
				convertible++
			}
		}
		if len(parts) == 0 {
			return
		}
		source := strings.Join(parts, "\n") + "\n"
		for _, mode := range []vibelangfmt.Mode{vibelangfmt.ModeMachine, vibelangfmt.ModeHuman} {
			converted, err := vibelangfmt.Convert("main.vibe", source, vibelangfmt.ConvertOptions{To: mode, Indent: 1})
			if err != nil {
				t.Fatalf("convert to %s: %v\n%s", mode, err, source)
			}
			if count, all := countEK3014(t, w, string(mode), converted); count != 0 {
				t.Fatalf("vibe.syntax %q rejects what convert --to=%s wrote:\n%s\nconverted:\n%s", mode, mode, all, converted)
			}
		}
		if count, all := countEK3014(t, w, "machine", source); (count != 0) != (convertible != 0) {
			t.Fatalf("vibe.syntax \"machine\" reported %d EK3014 for %d convertible forms:\n%s\nsource:\n%s", count, convertible, all, source)
		}
	})
}
