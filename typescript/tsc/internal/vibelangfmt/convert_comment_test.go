package vibelangfmt

import (
	"strings"
	"testing"
)

// A comment between `effect` and `function` must not stop the machine rewrite:
// the result has to be free of the human spelling that EK3014 rejects.
func TestConvertMachineRewritesEffectAcrossComment(t *testing.T) {
	for _, source := range []string{
		"effect /* keep */ function f() { return 1 }\n",
		"export effect /* keep */ function* g() { return 1 }\n",
		"effect/* keep */function f() { return 1 }\n",
	} {
		out, err := Convert("a.vibe", source, ConvertOptions{To: ModeMachine})
		if err != nil {
			t.Fatalf("%q: %v", source, err)
		}
		if strings.Contains(out, "effect") || strings.Contains(out, "function") {
			t.Fatalf("%q: human spelling survived: %q", source, out)
		}
		if !strings.Contains(out, "/* keep */") {
			t.Fatalf("%q: comment lost: %q", source, out)
		}
		if err := checkTargetSpelling("a.vibe", out, ModeMachine); err != nil {
			t.Fatalf("%q: %v", source, err)
		}
		back, err := Convert("a.vibe", out, ConvertOptions{To: ModeHuman})
		if err != nil || !strings.Contains(back, "effect") || !strings.Contains(back, "/* keep */") {
			t.Fatalf("%q: human round trip failed: %q %v", source, back, err)
		}
	}
}

// Convert never reports success for output the requested mode rejects.
func TestConvertRefusesOutputThatViolatesTargetMode(t *testing.T) {
	if err := checkTargetSpelling("a.vibe", "effect function f() { return 1 }\n", ModeMachine); err == nil {
		t.Fatal("machine mode must reject `effect function`")
	}
	if err := checkTargetSpelling("a.vibe", "ef f() { unint { return 1 } }\n", ModeHuman); err == nil {
		t.Fatal("human mode must reject `ef` and `unint`")
	}
	if err := checkTargetSpelling("a.vibe", "const g = effect () => 1\nconst h = effect { 1 }\n", ModeMachine); err != nil {
		t.Fatalf("effect arrows and blocks are legal in machine mode: %v", err)
	}
}

// A line break after `effect` ends the statement: `effect` is then an
// identifier expression and the function below it is an ordinary function, so
// there is no effect declaration to respell. Convert must succeed, keep the
// text, and produce source the machine mode accepts.
func TestConvertEffectIdentifierBeforeLineBreakIsNotADeclaration(t *testing.T) {
	for _, source := range []string{
		"effect // why\nfunction f() { return 1 }\n",
		"effect /* a\n b */ function* g() { return 1 }\n",
	} {
		out, err := Convert("a.vibe", source, ConvertOptions{To: ModeMachine})
		if err != nil {
			t.Fatalf("%q: %v", source, err)
		}
		if cerr := checkTargetSpelling("a.vibe", out, ModeMachine); cerr != nil {
			t.Fatalf("%q: forbidden output %q: %v", source, out, cerr)
		}
		if !strings.HasPrefix(out, "effect /") || strings.Contains(out, "ef ") {
			t.Fatalf("%q: an identifier statement was respelled: %q", source, out)
		}
	}
}
