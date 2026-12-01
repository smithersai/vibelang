package vibelangfuzz

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

// FuzzMachineSyntaxRoundTrip converts any text between the human and the
// machine form (VIP-82 section 4) and holds every text that parses to the
// round trip vibelangfmt.CheckConvertRoundTrip states: each form is a fixed
// point, each converts to the other byte for byte, and both are the program
// the text is. A text that reads as JSX is checked as a .vibex file too. The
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
}
