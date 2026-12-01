package vibelangfmt

import (
	"fmt"
	"strings"
)

// CheckConvertRoundTrip holds source, the text of the .vibe or .vibex file
// name, to the round trip of VIP-82 section 4, with indent the machine form's
// indentation. It returns checked=false when Convert refuses source for a
// syntax error, which breaks no rule, and otherwise the first rule broken:
//
//   - The machine form and the human form are each a fixed point of their
//     own conversion.
//   - Machine to human to machine returns the machine form byte for byte, and
//     human to machine to human returns the human form byte for byte.
//   - The machine form of a file is the machine form of its human form.
//   - Both forms are the same program as source (SameProgram).
//
// The human form of a file keeps its blank lines and the lines of its short
// blocks; the machine form does not carry them, so the human form the second
// rule returns to is the one converted from the machine form.
func CheckConvertRoundTrip(name, source string, indent int) (checked bool, err error) {
	toMachine := ConvertOptions{To: ModeMachine, Indent: indent}
	toHuman := ConvertOptions{To: ModeHuman}
	machine, err := Convert(name, source, toMachine)
	if err != nil {
		if strings.Contains(err.Error(), "internal error") {
			return true, fmt.Errorf("machine(s): %w", err)
		}
		return false, nil
	}
	human, err := Convert(name, machine, toHuman)
	if err != nil {
		return true, fmt.Errorf("human(machine(s)): %w", err)
	}
	direct, err := Convert(name, source, toHuman)
	if err != nil {
		return true, fmt.Errorf("human(s): %w", err)
	}
	steps := []struct {
		rule, input, want string
		opts              ConvertOptions
	}{
		{"machine(machine(s)) == machine(s)", machine, machine, toMachine},
		{"machine(human(machine(s))) == machine(s)", human, machine, toMachine},
		{"human(human(machine(s))) == human(machine(s))", human, human, toHuman},
		{"human(human(s)) == human(s)", direct, direct, toHuman},
		{"machine(human(s)) == machine(s)", direct, machine, toMachine},
	}
	for _, step := range steps {
		got, err := Convert(name, step.input, step.opts)
		if err != nil {
			return true, fmt.Errorf("%s: %w", step.rule, err)
		}
		if got != step.want {
			return true, fmt.Errorf("%s: %s", step.rule, firstDifference(step.want, got))
		}
	}
	for _, form := range []struct{ rule, text string }{
		{"SameProgram(s, machine(s))", machine},
		{"SameProgram(s, human(machine(s)))", human},
		{"SameProgram(s, human(s))", direct},
	} {
		if err := sameProgram(name, source, form.text); err != nil {
			return true, fmt.Errorf("%s: %w", form.rule, err)
		}
	}
	return true, nil
}

// firstDifference describes the first line at which got differs from want.
func firstDifference(want, got string) string {
	wantLines, gotLines := strings.Split(want, "\n"), strings.Split(got, "\n")
	for i := 0; i < len(wantLines) || i < len(gotLines); i++ {
		w, g := "<end>", "<end>"
		if i < len(wantLines) {
			w = wantLines[i]
		}
		if i < len(gotLines) {
			g = gotLines[i]
		}
		if w != g {
			return fmt.Sprintf("line %d\n  want %q\n  got  %q", i+1, w, g)
		}
	}
	return "no difference"
}
