package vibelangfuzz

import (
	"path/filepath"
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
	defer result.Remove()
	kept := map[string]string{}
	for name, text := range result.Outputs {
		if strings.HasSuffix(name, ".js") || strings.HasSuffix(name, ".ts") {
			// A service key holds the project's directory, new for each compile.
			kept[name] = strings.ReplaceAll(text, filepath.Base(result.Dir)+"/", "")
		}
	}
	return kept, true
}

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
	// A schema body's last field, by what sits between it and the brace.
	f.Add("schema A { x: number }\nschema B { x: number, }\nschema C { readonly x: number; }\nschema D {\n  x: number,\n  y: string\n}\n")
	f.Add("schema A{x:number}\nschema B{x:number,}\nschema C{readonly x:number;}\nexport const s = \",}\"\nexport const o = { a: 1, }\n")
	f.Add("export schema Point {\n  x: number\n}\nexport effect function f(n: number) {\n  return n\n}\n")
	// The later lines of a block comment, which the printer writes relative
	// to the line the comment starts on.
	f.Add("export function f() {\n  /**\n   * doc\n   */\n  const x = 1 /* a\n    b */\n  return x\n}\nclass C {\n\t/** a\n\t * b */\n\tm() { return 1 }\n}\n")
	f.Add("function f() {\n  /* a\n   b */ /* c\n     d */\n  const s = `a\n    b` /* c\n    d */\n  return s\n}\n")
	// A body closed right after its last field, with a comment after it.
	f.Add("const R = 1\nexport schema S{readonly a:R}\n\n// tail\nschema Index{[k:string]:number}\n// tail\n")
	f.Add("export schema data Shape {\n  Waiting\n  Circle { radius: number }\n  Sent{readonly tracking:string; note?:string}\n}\n// tail\n")
	// A tagged catch block with and without a space before its brace.
	f.Add("error E\nexport effect function f(g: () => string!E) {\n  const a = g() catch { default: \"x\" }\n  const b = g() catch{default:\"y\"}\n  return [a, b]\n}\n")
	for i, seed := range ParseSeeds() {
		if i%40 == 0 {
			f.Add(seed)
		}
	}
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, source string) {
		checkMachineFormEmits(t, w, source)
	})
}

// checkMachineFormEmits compiles source and its machine and human forms and
// fails when any form emits different JavaScript or declaration bytes.
func checkMachineFormEmits(t *testing.T, w *Workspace, source string) {
	t.Helper()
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
	// A form spelled as source or as a form already compiled emits what it
	// does, so each distinct text compiles once.
	compiled := map[string]bool{source: true}
	for _, form := range []struct{ name, text string }{{"machine", machine}, {"machine --indent=0", flat}, {"human", human}} {
		if compiled[form.text] {
			continue
		}
		compiled[form.text] = true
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
			if got[name] != want[name] {
				t.Fatalf("%s: the %s form emits different bytes\nsource:\n%s\n%s form:\n%s\nwant:\n%s\ngot:\n%s", name, form.name, source, form.name, form.text, want[name], got[name])
			}
		}
	}
}
