package vibelangfmt

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// CheckConvertRoundTrip holds source, the text of the .vibe or .vibex file
// name, to the round trip of VIP-82 section 4, with indent the machine form's
// indentation. It returns checked=false when source has a syntax error, which
// it establishes by parsing source itself, and otherwise the first rule
// broken:
//
//   - Convert accepts source in both directions.
//   - The machine form and the human form are each a fixed point of their
//     own conversion.
//   - Human to machine to human returns the formatted human form byte for
//     byte, blank lines and short blocks included, and machine to human to
//     machine returns the machine form byte for byte.
//   - The machine form of a file is the machine form of its human form.
//   - Both forms are the same program as source (SameProgram).
func CheckConvertRoundTrip(name, source string, indent int) (checked bool, err error) {
	if !parses(name, source) {
		return false, nil
	}
	toMachine := ConvertOptions{To: ModeMachine, Indent: indent}
	toHuman := ConvertOptions{To: ModeHuman}
	machine, err := Convert(name, source, toMachine)
	if err != nil {
		return true, fmt.Errorf("machine(s): %w", err)
	}
	human, err := Convert(name, machine, toHuman)
	if err != nil {
		return true, fmt.Errorf("human(machine(s)): %w", err)
	}
	direct, err := Convert(name, source, toHuman)
	if err != nil {
		return true, fmt.Errorf("human(s): %w", err)
	}
	if human != direct {
		return true, fmt.Errorf("human(machine(s)) == human(s): %s", firstDifference(direct, human))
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

// parses reports whether source, the text of the file name, has no syntax
// error and no module declaration Convert cannot check (checkModules), which
// are the files Convert must accept.
func parses(name, source string) bool {
	source = strings.TrimPrefix(source, byteOrderMark)
	file, _ := parser.ParseVibeLangSyntax(sourceOptions(name), source)
	return len(file.Diagnostics()) == 0 && checkModules(file, source) == nil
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
