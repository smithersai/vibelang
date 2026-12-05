package vibelangfuzz

import (
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelang"
)

var proofLoweringCaptureNames = [...]string{"limit", "size", "total", "k"}

// FuzzProofLoweringImportCapture generates modules around a P0 review finding in
// the proof lowering: a theorem or a function it reaches refers to an
// imported constant or function through another spelling (an alias, a
// namespace qualifier or a default import) while a parameter or a local of
// its own spells the import's original name. The lowering copies the import
// under a name; if it kept the original, the reference would print as the
// parameter and the prover would certify `limit === limit`. Each reference
// must still name the copied declaration: the lowered formula spells the
// parameter exactly as often as the source formula does.
func FuzzProofLoweringImportCapture(f *testing.F) {
	startShortBudget(f)
	p0Seeds(f.Add, 3, []byte{0, 0, 0, 3}, []byte{1, 1, 1, 5}, []byte{2, 2, 2, 7}, []byte{3, 3, 0, 1})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, seed []byte) {
		b := &p0Bytes{data: seed}
		form, spelling, name, value := b.pick(3), b.pick(4), proofLoweringCaptureNames[b.pick(len(proofLoweringCaptureNames))], 2+b.pick(40)
		lib, imports, ref := proofCaptureLibrary(form, spelling, name, value)
		var body, formula string // formula is the lowered line that must keep the parameter's count
		uses := 0
		switch form {
		case 0:
			body, formula, uses = fmt.Sprintf("theorem bounded(%s: number) { assert(%s === %s) }\n", name, ref, name), "//@ ensures", 1
		case 1:
			body, formula, uses = fmt.Sprintf("theorem applied(%s: number) { assert(%s(%s) === %s + %d) }\n", name, ref, name, name, value), "//@ ensures", 2
		default:
			body = fmt.Sprintf("function helper(n: number): number {\n  const %s = n\n  return %s + %s\n}\ntheorem local(n: number) { assert(helper(n) === n + %d) }\n", name, name, ref, value)
			formula, uses = "return ", 1
		}
		files := map[string]string{"lib.vibe": lib, "main.vibe": imports + body}
		config := strings.TrimSuffix(DefaultConfig, "\n  }\n}") + ",\n    \"noEmit\": true\n  },\n  \"files\": [\"main.vibe\", \"lib.vibe\"]\n}"
		r, err := w.Compile(t.Context(), Project{Files: files, Config: config})
		if err != nil {
			t.Fatal(err)
		}
		defer r.Remove()
		if errs := r4Errors(r.Diagnostics); len(errs) != 0 {
			t.Fatalf("seed %x: the generated modules do not check: %v\n%s", seed, errs, Archive(files))
		}
		c, done := r.Program.GetTypeChecker(t.Context())
		defer done()
		var lowered strings.Builder
		for _, module := range vibelang.LowerProofs(r.Program, c, r.Dir) {
			lowered.WriteString(module.Text)
		}
		word := regexp.MustCompile(`\b` + name + `\b`)
		found := false
		for _, line := range strings.Split(lowered.String(), "\n") {
			if !strings.Contains(line, formula) || form == 2 && !strings.Contains(line, "+") {
				continue
			}
			found = true
			if got := len(word.FindAllString(line, -1)); got != uses {
				t.Fatalf("seed %x: the lowered formula `%s` spells %s %d times, the source formula %d: the reference %s was captured\n%s\nlowering:\n%s",
					seed, strings.TrimSpace(line), name, got, uses, ref, Archive(files), lowered.String())
			}
		}
		if !found {
			t.Fatalf("seed %x: the lowering has no %q line\n%s\nlowering:\n%s", seed, formula, Archive(files), lowered.String())
		}
	})
}

// proofCaptureLibrary returns lib.vibe declaring name (a constant for forms 0
// and 2, a function adding value for form 1), the import lines of main.vibe,
// and the spelling main.vibe uses for the declaration.
func proofCaptureLibrary(form, spelling int, name string, value int) (lib, imports, ref string) {
	decl := fmt.Sprintf("const %s: number = %d", name, value)
	if form == 1 {
		decl = fmt.Sprintf("function %s(n: number): number { return n + %d }", name, value)
	}
	switch spelling {
	case 0:
		return "export " + decl + "\n", fmt.Sprintf("import { %s as cap } from \"./lib.js\"\n", name), "cap"
	case 1:
		return "export " + decl + "\n", "import * as lib from \"./lib.js\"\n", "lib." + name
	case 2:
		return decl + "\nexport default " + name + "\n", "import chosen from \"./lib.js\"\n", "chosen"
	}
	return "export " + decl + "\nexport const other = 1\n", fmt.Sprintf("import { other, %s as renamed } from \"./lib.js\"\n", name), "renamed"
}
