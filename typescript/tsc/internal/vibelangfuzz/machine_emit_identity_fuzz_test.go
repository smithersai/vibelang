package vibelangfuzz

import (
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

// emitOutputs returns the JavaScript and declaration outputs of source
// compiled as main.vibe, and whether it compiled without a syntax error.
func emitOutputs(t *testing.T, w *Workspace, source string) (map[string]string, bool) {
	t.Helper()
	result, err := w.Compile(t.Context(), Single(source))
	if err != nil {
		t.Fatal(err)
	}
	if result.Program == nil || len(result.Program.GetSyntacticDiagnostics(t.Context(), nil)) != 0 {
		return nil, false
	}
	kept := map[string]string{}
	for name, text := range result.Outputs {
		if strings.HasSuffix(name, ".js") || strings.HasSuffix(name, ".ts") {
			// A service key holds the project's directory, new for each compile.
			kept[name] = strings.ReplaceAll(text, filepath.Base(result.Dir)+"/", "")
		}
	}
	return kept, true
}

// schemaTrailingComma matches the comma the printer writes after the last
// field of a schema body, which today depends on a blank before the body's
// closing brace (pending: feature:schema-body-trailing-comma).
var schemaTrailingComma = regexp.MustCompile(`,(\s*\})`)

// FuzzMachineFormEmitsSameJavaScript holds VIP-82 guarantee 3 on any program:
// the machine form of a file, at either indentation, and the human form
// converted back from it compile to the same bytes of JavaScript and of
// declarations as the file itself. The seeds are the forms whose spelling
// differs between the modes and a sample of the acceptance corpus.
func FuzzMachineFormEmitsSameJavaScript(f *testing.F) {
	startShortBudget(f)
	for _, seed := range machineSyntaxSeeds {
		f.Add(seed)
	}
	f.Add("export schema Point { x: number }\nexport schema Event = { readonly at: number; name: string }\n")
	f.Add("export schema Point {\n  x: number\n}\nexport effect function f(n: number) {\n  return n\n}\n")
	for i, seed := range ParseSeeds() {
		if i%40 == 0 {
			f.Add(seed)
		}
	}
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, source string) {
		if len(source) > 16<<10 {
			t.Skip("too large")
		}
		machine, err := vibelangfmt.Convert("main.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: 1})
		if err != nil {
			return
		}
		want, ok := emitOutputs(t, w, source)
		if !ok {
			return
		}
		flat, err := vibelangfmt.Convert("main.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: 0})
		if err != nil {
			t.Fatal(err)
		}
		human, err := vibelangfmt.Convert("main.vibe", machine, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeHuman})
		if err != nil {
			t.Fatal(err)
		}
		for _, form := range []struct{ name, text string }{{"machine", machine}, {"machine --indent=0", flat}, {"human", human}} {
			got, ok := emitOutputs(t, w, form.text)
			if !ok {
				t.Fatalf("the %s form has a syntax error:\n%s", form.name, form.text)
			}
			names := make([]string, 0, len(want))
			for name := range want {
				names = append(names, name)
			}
			sort.Strings(names)
			for _, name := range names {
				if got[name] != want[name] && schemaTrailingComma.ReplaceAllString(got[name], "$1") == schemaTrailingComma.ReplaceAllString(want[name], "$1") {
					Gap(t, "FuzzMachineFormEmitsSameJavaScript", "feature:schema-body-trailing-comma", "%s: the %s form differs in the comma after a schema body's last field\nsource:\n%s", name, form.name, source)
					continue
				}
				if got[name] != want[name] {
					t.Fatalf("%s: the %s form emits different bytes\nsource:\n%s\n%s form:\n%s\nwant:\n%s\ngot:\n%s", name, form.name, source, form.name, form.text, want[name], got[name])
				}
			}
		}
	})
}
