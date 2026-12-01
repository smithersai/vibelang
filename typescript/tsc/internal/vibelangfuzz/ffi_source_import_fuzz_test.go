package vibelangfuzz

import (
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// VIP-81: `import { f } from "./x.c" with { type: "ffi" }` builds x.c when the
// module's JavaScript is written and binds f to the built library.

// ffiNeedsCC skips a target that builds C where no C compiler is installed;
// VIBELANG_FFI_REQUIRE=1 makes that a failure.
func ffiNeedsCC(tb testing.TB) {
	tb.Helper()
	if _, err := exec.LookPath("cc"); err != nil {
		if os.Getenv("VIBELANG_FFI_REQUIRE") == "1" {
			tb.Fatal("cc is required to build native FFI sources but is not installed")
		}
		tb.Skip("cc is not installed")
	}
}

var ffiLibraryURL = regexp.MustCompile(`new URL\("([^"]+)", import\.meta\.url\)`)

// ffiEmittedLibrary resolves the library URL in the emitted main.js the way
// the module loader does and returns the file it names, with its bytes.
func ffiEmittedLibrary(t *testing.T, dir, js string) (string, string) {
	t.Helper()
	match := ffiLibraryURL.FindStringSubmatch(js)
	if match == nil {
		t.Fatalf("main.js names no library:\n%s", js)
	}
	base := &url.URL{Scheme: "file", Path: filepath.ToSlash(filepath.Join(dir, "out", "main.js"))}
	reference, err := url.Parse(match[1])
	if err != nil {
		t.Fatalf("library reference %q is not a URL: %v", match[1], err)
	}
	resolved := base.ResolveReference(reference)
	if resolved.Fragment != "" || resolved.RawQuery != "" {
		t.Fatalf("library reference %q loses part of the file name to a fragment or query", match[1])
	}
	library, err := os.ReadFile(filepath.FromSlash(resolved.Path))
	if err != nil {
		t.Fatalf("library reference %q names no file: %v", match[1], err)
	}
	return resolved.Path, string(library)
}

// FuzzFfiSourceImportFollowsInputs edits, in a generated order, the files a
// native source is built from (the source, a header it includes, a header
// that header includes) and re-emits the same project in place after each
// edit. The library the emitted module names must hold the value the files
// have now: a library kept from before an edit runs stale native code.
func FuzzFfiSourceImportFollowsInputs(f *testing.F) {
	startShortBudget(f)
	f.Add([]byte{1})          // the header: the case that returned the old constant
	f.Add([]byte{2})          // a header of the header
	f.Add([]byte{0})          // the source itself
	f.Add([]byte{3, 1, 3, 2}) // unchanged rebuilds between edits
	f.Add([]byte{1, 1, 0, 2, 1, 3, 0})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, edits []byte) {
		checkFfiSourceImportFollowsInputs(t, w, edits)
	})
}

func checkFfiSourceImportFollowsInputs(t *testing.T, w *Workspace, edits []byte) {
	t.Helper()
	ffiNeedsCC(t)
	if len(edits) > 8 {
		edits = edits[:8]
	}
	tags := [3]string{"src0", "hdr0", "deep0"}
	files := func() map[string]string {
		return map[string]string{
			"main.vibe":          "import { tag } from \"./native/tag.c\" with { type: \"ffi\" }\nexport const read = tag\n",
			"native/tag.c":       "#include \"tag.h\"\nconst char *tag(void) { return \"vibe-" + tags[0] + "-\" HEADER_TAG; }\n",
			"native/tag.h":       "#include \"deep/deep.h\"\n#define HEADER_TAG \"" + tags[1] + "-\" DEEP_TAG\n",
			"native/deep/deep.h": "#define DEEP_TAG \"" + tags[2] + "\"\n",
		}
	}
	project := Project{Files: files()}
	c, err := w.CompileOrdered(t.Context(), project, OrderTsc, true)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Remove()
	check := func(step string, c *Compilation) {
		t.Helper()
		if errors := r3Errors(c.Diagnostics); len(errors) != 0 {
			t.Fatalf("%s: %v %s", step, errors, specDiagnosticText(c.Diagnostics[len(c.Diagnostics)-1]))
		}
		want := "vibe-" + tags[0] + "-" + tags[1] + "-" + tags[2]
		if path, library := ffiEmittedLibrary(t, c.Dir, c.Outputs["out/main.js"]); !strings.Contains(library, want) {
			t.Fatalf("%s: main.js binds %s, which does not hold %q: it was built from files that have since changed", step, filepath.Base(path), want)
		}
	}
	check("first emit", c)
	names := [3]string{"native/tag.c", "native/tag.h", "native/deep/deep.h"}
	for i, edit := range edits {
		step := fmt.Sprintf("emit %d unchanged", i+1)
		if which := int(edit % 4); which < 3 {
			tags[which] = fmt.Sprintf("%c%d", "shd"[which], i+1)
			if err := os.WriteFile(filepath.Join(c.Dir, filepath.FromSlash(names[which])), []byte(files()[names[which]]), 0o600); err != nil {
				t.Fatal(err)
			}
			step = fmt.Sprintf("emit %d after editing %s", i+1, names[which])
		}
		check(step, w.CompileIn(t.Context(), c.Dir, project, OrderTsc, true))
	}
}

var ffiNameParts = []string{"math", "#", "v2", "?", "%", " ", "&", "+", "é", "@", "(", ")", "$", "%23", "=", ";", ","}

// FuzzFfiSourceImportBindingOrder writes an FFI import at a generated place
// among statements that read its binding, from a native file whose name is
// generated from characters a URL gives a meaning to. An import is bound
// before the module's first statement runs, so in the emitted module the
// binding must stand ahead of every statement of the source, after the
// runtime import it calls; and the library URL must name the built file.
func FuzzFfiSourceImportBindingOrder(f *testing.F) {
	startShortBudget(f)
	f.Add(uint8(3), uint8(0), []byte{0})       // the import last: `const operation = add` reads it first
	f.Add(uint8(0), uint8(1), []byte{0, 1, 2}) // math#v2.c
	f.Add(uint8(1), uint8(2), []byte{0, 3, 4, 5})
	f.Add(uint8(2), uint8(0), []byte{8, 13, 6, 7})
	f.Add(uint8(2), uint8(1), []byte{9, 10, 11, 12, 14, 15, 16})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, position, depth uint8, name []byte) {
		checkFfiSourceImportBindingOrder(t, w, position, depth, name)
	})
}

// TestFfiSourceImportSweep runs both targets' generators over a fixed
// deterministic spread of inputs, so a plain `go test` checks more than the
// seeds.
func TestFfiSourceImportSweep(t *testing.T) {
	ffiNeedsCC(t)
	w := NewWorkspace(t)
	state := uint32(0x81f1)
	for range 60 {
		data := make([]byte, 9)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		checkFfiSourceImportFollowsInputs(t, w, data[:1+int(data[8])%5])
		checkFfiSourceImportBindingOrder(t, w, data[0], data[1], data[2:8])
	}
}

func checkFfiSourceImportBindingOrder(t *testing.T, w *Workspace, position, depth uint8, name []byte) {
	t.Helper()
	ffiNeedsCC(t)
	stem := ""
	for i, b := range name {
		if i < 6 {
			stem += ffiNameParts[int(b)%len(ffiNameParts)]
		}
	}
	if strings.TrimSpace(stem) == "" || strings.HasPrefix(stem, " ") || strings.HasSuffix(stem, " ") {
		stem = "math" + stem + "x"
	}
	statements := []string{
		"const mark0 = [add]",
		"export function mark1(a: number, b: number) { return add(a, b) }",
		"const mark2 = { call: plus }",
	}
	at := int(position) % (len(statements) + 1)
	ffiImport := "import { add, add as plus } from \"./" + strings.Repeat("native/", int(depth%3)) + stem + ".c\" with { type: \"ffi\" }"
	source := strings.Join(append(append(append([]string{}, statements[:at]...), ffiImport), statements[at:]...), "\n") + "\nexport const marks = [mark0, mark2]\n"
	native := strings.Repeat("native/", int(depth%3)) + stem + ".c"
	r, err := w.Compile(t.Context(), Project{Files: map[string]string{
		"main.vibe": source,
		native:      "#include <stdint.h>\nint32_t add(int32_t a, int32_t b) { return a + b; }\nconst char *who(void) { return \"vibe-order-marker\"; }\n",
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Remove()
	if errors := r3Errors(r.Diagnostics); len(errors) != 0 {
		t.Fatalf("%q: %v\n%s", native, errors, source)
	}
	js := r.Outputs["out/main.js"]
	runtime, binding := strings.Index(js, "from \"vibelang-runtime/internal\""), strings.Index(js, "const add = ")
	if runtime < 0 || binding < runtime {
		t.Fatalf("the binding of add does not follow the runtime import it calls:\n%s", js)
	}
	for _, mark := range []string{"mark0", "function mark1", "mark2"} {
		if use := strings.Index(js, mark); use < binding {
			t.Fatalf("import at statement %d: %s runs at offset %d, before add is bound at %d:\n%s", at, mark, use, binding, js)
		}
	}
	if _, library := ffiEmittedLibrary(t, r.Dir, js); !strings.Contains(library, "vibe-order-marker") {
		t.Fatalf("%q: the library main.js names is not the one built from the source", native)
	}
}
