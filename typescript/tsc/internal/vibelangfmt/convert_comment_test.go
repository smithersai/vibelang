package vibelangfmt

import (
	"strings"
	"testing"
)

// A comment between `effect` and `function` keeps the long spelling (VIP-82
// section 2): ef has no place for it, so the human form could not get it
// back byte for byte. The machine mode accepts that head, the comment stays
// where it was, and the round trip holds.
func TestConvertMachineKeepsEffectBeforeComment(t *testing.T) {
	for _, source := range []string{
		"effect /* keep */ function f() { return 1 }\n",
		"export effect /* keep */ function* g() { return 1 }\n",
		"effect/* keep */function f() { return 1 }\n",
	} {
		out, err := Convert("a.vibe", source, ConvertOptions{To: ModeMachine})
		if err != nil {
			t.Fatalf("%q: %v", source, err)
		}
		if !strings.Contains(out, "effect") || !strings.Contains(out, "/* keep */") || !strings.Contains(out, "function") {
			t.Fatalf("%q: want the long head and its comment kept: %q", source, out)
		}
		if err := checkTargetSpelling("a.vibe", out, ModeMachine); err != nil {
			t.Fatalf("%q: %v", source, err)
		}
		if _, err := CheckConvertRoundTrip("a.vibe", source, 1); err != nil {
			t.Fatalf("%q: %v", source, err)
		}
	}
	// After function, the comment has a place in both forms.
	out, err := Convert("a.vibe", "effect function /* keep */ f() { return 1 }\n", ConvertOptions{To: ModeMachine})
	if err != nil || !strings.HasPrefix(out, "ef /* keep */ f()") {
		t.Fatalf("got %q, %v", out, err)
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

// A producer's machine spelling ef* is told from the multiplication ef * f(x)
// by what follows its parameters. A parenthesis inside a regular expression,
// a template or a string of a default value ends no parameter list.
func TestConvertMachineProducerWithLiteralParenthesisInParameters(t *testing.T) {
	for _, source := range []string{
		"effect function* f(re = /[)]/) { yield re }\n",
		"effect function* g<T>(s = `a${1})b`, t = \")\"): T { yield s }\n",
	} {
		machine, err := Convert("main.vibe", source, ConvertOptions{To: ModeMachine, Indent: 1})
		if err != nil {
			t.Fatalf("machine: %v\n%s", err, source)
		}
		if !strings.HasPrefix(machine, "ef*") {
			t.Errorf("want the ef* spelling, got:\n%s", machine)
		}
		if _, err := CheckConvertRoundTrip("main.vibe", source, 1); err != nil {
			t.Errorf("round trip: %v\n%s", err, source)
		}
	}
}
