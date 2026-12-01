package vibelang

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
)

// VIP-81 P0 (review round 2, found again in incremental builds in round 3):
// a native source import ran stale native code after an edit. An incremental
// program emits only the files it finds changed, and a native source and the
// headers it includes are not files of the program, so `tsc -p` with
// `incremental` and `tsc -b` left the old library bound.

var ffiEmittedLibraryName = regexp.MustCompile(`ffi-cache/(lib[^"]+)"`)

// checkFfiIncrementalFollowsInputs builds a project in dir's own directory
// with the command line the mode names, edits the native source or its
// header in the generated order, builds again after each edit, and reads the
// library the emitted module names: it must hold what the files say now.
func checkFfiIncrementalFollowsInputs(t *testing.T, buildMode bool, edits []byte) {
	t.Helper()
	ffiTestNeeds(t, "cc")
	if len(edits) > 6 {
		edits = edits[:6]
	}
	dir := t.TempDir()
	tags := [2]string{"src0", "hdr0"}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeNative := func() {
		write("tag.c", "#include \"tag.h\"\nconst char *tag(void) { return \"vibe-"+tags[0]+"-\" HEADER_TAG; }\n")
		write("tag.h", "#define HEADER_TAG \""+tags[1]+"\"\n")
	}
	write("package.json", `{"type":"module"}`)
	write("main.vibe", "import { tag } from \"./tag.c\" with { type: \"ffi\" }\nexport const read = tag\n")
	write("other.vibe", "export const untouched = 1\n")
	write("tsconfig.json", `{"compilerOptions":{"target":"es2022","module":"nodenext","moduleResolution":"nodenext","strict":true,"types":[],"skipLibCheck":true,"outDir":"out","incremental":true},"include":["*.vibe"]}`)
	writeNative()
	args := []string{"-p", "."}
	if buildMode {
		args = []string{"-b", "."}
	}
	build := func(step string) {
		t.Helper()
		if status, out := runVibeCLI(t, dir, args...); status != tsc.ExitStatusSuccess {
			t.Fatalf("%s: status %v:\n%s", step, status, out)
		}
		js, err := os.ReadFile(filepath.Join(dir, "out", "main.js"))
		if err != nil {
			t.Fatal(err)
		}
		match := ffiEmittedLibraryName.FindSubmatch(js)
		if match == nil {
			t.Fatalf("%s: main.js names no library:\n%s", step, js)
		}
		library, err := os.ReadFile(filepath.Join(dir, ".vibe", "ffi-cache", string(match[1])))
		if err != nil {
			t.Fatalf("%s: main.js names a library that is not there: %v", step, err)
		}
		if want := "vibe-" + tags[0] + "-" + tags[1]; !strings.Contains(string(library), want) {
			t.Fatalf("%s (%s): main.js binds %s, which does not hold %q: the native files changed and the module was not written again", step, strings.Join(args, " "), match[1], want)
		}
	}
	build("first build")
	for i, edit := range edits {
		step := fmt.Sprintf("build %d unchanged", i+1)
		if which := int(edit % 3); which < 2 {
			tags[which] = fmt.Sprintf("%c%d", "sh"[which], i+1)
			writeNative()
			step = fmt.Sprintf("build %d after editing %s", i+1, [2]string{"tag.c", "tag.h"}[which])
		}
		build(step)
	}
}

func FuzzVibeLangFfiIncrementalFollowsInputs(f *testing.F) {
	f.Add(false, []byte{1})       // tsc -p, incremental: the header
	f.Add(false, []byte{0})       // the source itself
	f.Add(true, []byte{1})        // tsc -b: the header
	f.Add(true, []byte{2, 0, 2})  // unchanged builds around an edit
	f.Add(false, []byte{1, 2, 0}) //
	f.Fuzz(func(t *testing.T, buildMode bool, edits []byte) {
		checkFfiIncrementalFollowsInputs(t, buildMode, edits)
	})
}
