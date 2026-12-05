package vibelangfuzz

import (
	"regexp"
	"strings"
	"testing"
)

// taggedCatchSeparators are what may sit between catch and a tagged
// handler's brace: the parameter the parser synthesizes for the caught error
// must be declared whatever is there.
var taggedCatchSeparators = []string{" ", "", "  ", "\n", " /* c */ ", "\t", " // c\n"}

// taggedCatchArms are handler bodies over error E; each reads the caught
// error through the synthesized parameter.
var taggedCatchArms = []string{
	`default: "x"`,
	`when E: "e"; default: "x"`,
	`when E(let error): error.message; default: "x"`,
	"\n    when E(let error): `seen ${error.message}`;\n    default: \"x\";\n  ",
	`when E: "e";`,
}

var (
	catchParamRead = regexp.MustCompile(`\$catch\d+`)
	catchParamDecl = regexp.MustCompile(`\((\$catch\d+)\)\s*=>|(\$catch\d+)\s*=>`)
)

// FuzzTaggedCatchHandlerBindsItsError compiles tagged catch handlers
// (`x catch { when E: ...; default: ... }`, VIP-75) with any trivia before
// the brace and fails when the JavaScript reads a $catchN that no handler
// parameter declares, the ReferenceError every tagged catch raised when the
// synthesized parameter had an empty range.
func FuzzTaggedCatchHandlerBindsItsError(f *testing.F) {
	startShortBudget(f)
	for s := range taggedCatchSeparators {
		for a := range taggedCatchArms {
			f.Add(uint8(s), uint8(a), uint8((s+a)%3))
		}
	}
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, sep, arm, shape uint8) {
		source := taggedCatchSource(taggedCatchSeparators[int(sep)%len(taggedCatchSeparators)], taggedCatchArms[int(arm)%len(taggedCatchArms)], int(shape)%3)
		outputs, ok := emitOutputs(t, w, source)
		if !ok {
			t.Fatalf("tagged catch does not parse:\n%s", source)
		}
		js := ""
		for name, text := range outputs {
			if strings.HasSuffix(name, "main.js") {
				js = text
			}
		}
		if js == "" {
			t.Fatalf("no main.js among %d outputs for:\n%s", len(outputs), source)
		}
		declared := map[string]bool{}
		for _, m := range catchParamDecl.FindAllStringSubmatch(js, -1) {
			declared[m[1]+m[2]] = true
		}
		for _, name := range catchParamRead.FindAllString(js, -1) {
			if !declared[name] {
				t.Fatalf("%s is read but no handler declares it\nsource:\n%s\njs:\n%s", name, source, js)
			}
		}
		if !strings.Contains(js, "$catch") {
			t.Fatalf("no tagged catch was lowered\nsource:\n%s\njs:\n%s", source, js)
		}
	})
}

// taggedCatchSource writes one handler in one of three positions: a const
// initializer, an effect block's tail, and a return operand.
func taggedCatchSource(sep, arms string, shape int) string {
	head := "error E { message: string }\n"
	handler := "catch" + sep + "{ " + arms + " }"
	switch shape {
	case 0:
		return head + "export effect function f(g: () => string!E) {\n  const a = g() " + handler + "\n  return a\n}\n"
	case 1:
		return head + "export effect function f(g: () => string!E) {\n  return effect {\n    return try g()\n  } " + handler + "\n}\n"
	default:
		return head + "export effect function f(g: () => string!E) {\n  return g() " + handler + "\n}\n"
	}
}
