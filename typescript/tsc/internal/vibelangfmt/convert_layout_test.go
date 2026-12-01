package vibelangfmt

import (
	"strings"
	"testing"
)

// A VIP-77 where /regex/ literal sits under a node the parser synthesizes;
// it is source all the same, and no layout may space inside it.
func TestConvertKeepsWhereRegexLiterals(t *testing.T) {
	for _, source := range []string{
		"export schema Code = string where /^(?:a|b){2,4}$/\n",
		"export schema Pair = string where /^a, b$/\n",
		"schema User {\n  code: string where /^[a-z]{2}: \\d+$/\n}\n",
	} {
		regex := source[strings.Index(source, "/") : strings.LastIndex(source, "/")+1]
		for _, to := range []Mode{ModeHuman, ModeMachine} {
			opts := ConvertOptions{To: to, Indent: 1}
			out, err := Convert("main.vibe", source, opts)
			if err != nil {
				t.Fatalf("%s: %v", to, err)
			}
			if !strings.Contains(out, regex) {
				t.Errorf("%s changed the regex %s:\n%s", to, regex, out)
			}
			if rank := layoutRank(t, "main.vibe", source, opts); rank != 0 {
				t.Errorf("%s fell back to layout %d for:\n%s", to, rank, source)
			}
		}
	}
}

// Conversion keeps the line ending convention of its input: a CRLF file
// stays CRLF in both modes, so --check does not report it and --write does
// not touch every line.
func TestConvertKeepsCRLF(t *testing.T) {
	lf := "effect function f(n: number) {\n  uninterruptible {\n    return n\n  }\n}\n\nconst a = `x\ny`\n"
	crlf := strings.ReplaceAll(lf, "\n", "\r\n")
	for _, name := range []string{"main.vibe", "main.vibex"} {
		for _, to := range []Mode{ModeHuman, ModeMachine} {
			opts := ConvertOptions{To: to, Indent: 1}
			want, err := Convert(name, lf, opts)
			if err != nil {
				t.Fatal(err)
			}
			got, err := Convert(name, crlf, opts)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") || strings.ReplaceAll(got, "\r\n", "\n") != want {
				t.Errorf("%s %s: CRLF input gave %q, want the CRLF of %q", name, to, got, want)
			}
		}
		if got, _ := Convert(name, crlf, ConvertOptions{To: ModeHuman}); got != crlf {
			t.Errorf("%s: canonical CRLF human file changed: %q", name, got)
		}
	}
}

// The machine form carries every line of the human form, so the formatted
// human file comes back byte for byte (VIP-82 section 4).
func TestConvertHumanMachineHumanKeepsLines(t *testing.T) {
	for _, source := range []string{
		"const a = 1\n\nconst b = 2\n",
		"effect function f(n: number) {\n  return n\n}\n",
		"effect function f(n: number) {\n  if (n > 0) {\n    return n\n  }\n\n\n  return 0\n}\n",
	} {
		human, err := Convert("main.vibe", source, ConvertOptions{To: ModeHuman})
		if err != nil {
			t.Fatal(err)
		}
		machine, err := Convert("main.vibe", human, ConvertOptions{To: ModeMachine, Indent: 1})
		if err != nil {
			t.Fatal(err)
		}
		back, err := Convert("main.vibe", machine, ConvertOptions{To: ModeHuman})
		if err != nil {
			t.Fatal(err)
		}
		if back != human {
			t.Errorf("human to machine to human lost layout:\nhuman:\n%s\nmachine:\n%s\nback:\n%s", human, machine, back)
		}
		if _, err := CheckConvertRoundTrip("main.vibe", source, 1); err != nil {
			t.Error(err)
		}
	}
}

// A valid declaration whose head breaks after function keeps the long
// spelling, the only one that parses there.
func TestConvertMachineKeepsMultilineEffectHead(t *testing.T) {
	for _, source := range []string{
		"effect function\nf() { return 1 }\n",
		"effect function*\nf() { yield 1 }\n",
		"effect function* /* a\nb */ f() { yield 1 }\n",
		"effect function* f()\n{ yield 1 }\n",
	} {
		machine, err := Convert("main.vibe", source, ConvertOptions{To: ModeMachine, Indent: 1})
		if err != nil {
			t.Fatalf("%v\n%s", err, source)
		}
		if !strings.HasPrefix(machine, "effect function") {
			t.Errorf("want the long spelling kept:\n%s", machine)
		}
	}
}
