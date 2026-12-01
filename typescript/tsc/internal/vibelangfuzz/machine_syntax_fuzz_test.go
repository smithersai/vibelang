package vibelangfuzz

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

// FuzzMachineSyntaxRoundTrip converts any text between the human and the
// machine form (VIP-82 section 4) and holds every text that parses to the
// round trip vibelangfmt.CheckConvertRoundTrip states: Convert accepts it,
// each form is a fixed point, each converts to the other byte for byte
// (human to machine to human keeps every line), and both are the program the
// text is. A text that reads as JSX is checked as a .vibex file too. The
// seeds are every source file of the acceptance cases and every
// documentation snippet, so the seed run alone holds the whole corpus.
func FuzzMachineSyntaxRoundTrip(f *testing.F) {
	startShortBudget(f)
	for _, seed := range ParseSeeds() {
		f.Add(seed)
	}
	for _, seed := range machineSyntaxSeeds {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, source string) {
		if len(source) > 64<<10 {
			t.Skip("too large")
		}
		names := []string{"fuzz.vibe"}
		if strings.Contains(source, "</") || strings.Contains(source, "/>") {
			names = append(names, "fuzz.vibex")
		}
		for _, name := range names {
			if _, err := vibelangfmt.CheckConvertRoundTrip(name, source, 1); err != nil {
				t.Fatalf("%s: %v\nsource:\n%s", name, err, source)
			}
		}
	})
}

// machineSyntaxSeeds are the forms whose spelling or spacing differs between
// the human and the machine form, and the ones that must not change.
var machineSyntaxSeeds = []string{
	"export effect function f(id: string): string!NotFound {\n  uninterruptible {\n    interruptible {\n      return id\n    }\n  }\n}\n",
	"export ef* ticks(n:number){\n for(let i=0;i<n;i++){\n  yield i\n }\n}\n",
	"class C{\n static ef a(){return 1}\n ef* b(){yield 1}\n ef(x:number){return x}\n}\n",
	"const twice = effect function double(n: number) { return n * 2 }\nexport default effect function main() { return try twice(2) }\n",
	"effect function satisfies(n: number) { return n }\neffect /* why */ function g() { return 1 }\n",
	"const ef = 3\nconst unint = true\nconst intr = ef * 2\n",
	"module raw {\n  export function ef(effect: number) { return effect }\n}\n",
	"const f = (flag: boolean): number[] | Set<string>=>flag ? [1] : new Set([\"2\"])\n",
	"const a = x! == y\nconst b = `t-${ { a: 1 }.a }`\nconst c = a / 2 / /re/.source.length\n",
	"const d = seven as number!!=== seven\nconst e = fork.\\u{69}n(scope)\n",
	"for (;;) { break }\nconst g = [, , 1,]\nconst h = { }\nlet i = 1; i += 2; i ??= 3\n",
	// Layout the formatted human form keeps: blank lines and short blocks.
	"const a = 1\n\nconst b = 2\n",
	"effect function f(n: number) {\n  return n\n}\n",
	"effect function f(n: number) {\r\n  return n\r\n}\r\n\r\nconst a = 1\r\n",
	// Heads whose long spelling is the only one that parses.
	"effect function\nf() { return 1 }\neffect function* g()\n{ yield 1 }\n",
	"const ef = 2\nef * fn(x)\n{ log(x) }\n",
	// A producer head whose parameters hold a parenthesis inside a literal.
	"effect function* f(re = /[)]/) { yield re }\neffect function* g<T>(s = `a${1})b`, t = \")\"): T { yield s }\n",
	"class C {\n  effect *m(re = /[)]/) { yield re }\n}\nconst o = { effect *m(re = /[)]{]/) { yield re } }\n",
	// A where regex is source under a synthesized node.
	"export schema Code = string where /^(?:a|b){2,4}$/\nexport schema Pair = string where /^a, b$/\n",
}

var (
	layoutDeclarations = []string{
		"const a = 1",
		"effect function f(n: number) {\n  return n\n}",
		"export effect function* ticks(n: number) {\n  yield n\n}",
		"class C {\n  effect m() {\n    return 1\n  }\n}",
		"effect function g() {\n  uninterruptible {\n    return 1\n  }\n}",
		"if (a) {\n  b()\n}",
		"// note\nlet b = [\n  1,\n\n  2,\n]",
	}
	layoutEndings = []string{"\n", "\r\n"}
)

// FuzzConvertLayoutRoundTrip generates formatted human files, declarations
// and short blocks separated by any number of blank lines in either line
// ending, and holds each to the byte round trip: human to machine to human
// returns the file itself, so the machine form carries every line.
func FuzzConvertLayoutRoundTrip(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(49) {
		f.Add(i, i/7, i%4, i%3, i%2 == 0)
	}
	f.Fuzz(func(t *testing.T, first, second, blanks, inner uint8, crlf bool) {
		a := layoutDeclarations[int(first)%len(layoutDeclarations)]
		b := layoutDeclarations[int(second)%len(layoutDeclarations)]
		// Blank lines between the declarations and after the first brace.
		source := a + strings.Repeat("\n", int(blanks)%4+1) + strings.Replace(b, "{\n", "{\n"+strings.Repeat("\n", int(inner)%3), 1) + "\n"
		if crlf {
			source = strings.ReplaceAll(source, "\n", "\r\n")
		}
		human, err := vibelangfmt.Convert("fuzz.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeHuman})
		if err != nil {
			t.Fatalf("human: %v\n%s", err, source)
		}
		if human != source {
			t.Fatalf("the generated file is not formatted:\n%q\n%q", source, human)
		}
		for _, indent := range []int{1, 0} {
			machine, err := vibelangfmt.Convert("fuzz.vibe", human, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: indent})
			if err != nil {
				t.Fatalf("machine: %v\n%s", err, source)
			}
			back, err := vibelangfmt.Convert("fuzz.vibe", machine, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeHuman})
			if err != nil {
				t.Fatalf("human(machine): %v\n%s", err, machine)
			}
			if back != human {
				t.Fatalf("human to machine to human lost layout (indent %d):\nhuman:\n%q\nmachine:\n%q\nback:\n%q", indent, human, machine, back)
			}
			if _, err := vibelangfmt.CheckConvertRoundTrip("fuzz.vibe", source, indent); err != nil {
				t.Fatalf("%v\n%s", err, source)
			}
		}
	})
}
