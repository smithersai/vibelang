package vibelang

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// ffiTestNeeds skips a test that builds with tool where it is not
// installed; VIBELANG_FFI_REQUIRE=1 makes that a failure.
func ffiTestNeeds(t *testing.T, tool string) {
	t.Helper()
	if _, err := exec.LookPath(tool); err != nil {
		if os.Getenv("VIBELANG_FFI_REQUIRE") == "1" {
			t.Fatalf("%s is required to build native FFI sources but is not installed", tool)
		}
		t.Skipf("%s is not installed", tool)
	}
}

// TestBuildFfiCompileCmdStatesTheInstallName: on macOS the C and Zig builds
// state the library's install name, so the scratch directory's random name
// is not in the library's bytes; elsewhere they pass no such flag.
func TestBuildFfiCompileCmdStatesTheInstallName(t *testing.T) {
	out := filepath.Join("cache", "build-123456", "libmath.dylib")
	for ext, flag := range map[string]string{".c": "-Wl,-install_name,@rpath/libmath.dylib", ".zig": "-install_name=@rpath/libmath.dylib"} {
		darwin, err := buildFfiCompileCmd("darwin", ext, "math"+ext, out)
		if err != nil || !slices.Contains(darwin.Args, flag) {
			t.Errorf("darwin %s build is %v (%v), want %s", ext, darwin, err, flag)
		}
		for _, arg := range darwin.Args {
			if strings.Contains(arg, "install_name") && strings.Contains(arg, "build-123456") {
				t.Errorf("darwin %s build names the scratch directory in the install name: %s", ext, arg)
			}
		}
		linux, err := buildFfiCompileCmd("linux", ext, "math"+ext, out)
		if err != nil || slices.ContainsFunc(linux.Args, func(arg string) bool { return strings.Contains(arg, "install_name") }) {
			t.Errorf("linux %s build is %v (%v), want no install name", ext, linux, err)
		}
	}
}

// TestCompileFfiSourceBuildsEachLanguage builds one source per language with
// the toolchain `vibe build` invokes and checks that the library exports the
// function the extractor read from the source. A language whose toolchain is
// not installed is skipped; VIBELANG_FFI_REQUIRE=1 makes that a failure.
func TestCompileFfiSourceBuildsEachLanguage(t *testing.T) {
	sources := []struct{ file, tool, symbol, text string }{
		{"math.c", "cc", "add_i32", "#include <stdint.h>\nint32_t add_i32(int32_t a, int32_t b) { return a + b; }\n"},
		{"hash.zig", "zig", "fast_hash", "export fn fast_hash(ptr: [*]const u8, len: u64) callconv(.c) u64 {\n    _ = ptr;\n    return len;\n}\n"},
		{"parse.rs", "rustc", "parse_len", "#[unsafe(no_mangle)]\npub extern \"C\" fn parse_len(ptr: *const u8, len: u64) -> u64 {\n    let _ = ptr;\n    len\n}\n"},
		{"verify.go", "go", "verify_go", "package main\n\n// #include <stdint.h>\nimport \"C\"\n\n//export verify_go\nfunc verify_go(a C.int32_t, b C.int32_t) C.int32_t {\n\treturn a + b\n}\n\nfunc main() {}\n"},
	}
	for _, source := range sources {
		t.Run(source.file, func(t *testing.T) {
			ffiTestNeeds(t, source.tool)
			dir := t.TempDir()
			path := filepath.Join(dir, source.file)
			if err := os.WriteFile(path, []byte(source.text), 0o644); err != nil {
				t.Fatal(err)
			}
			exports, err := ExtractFfiExportsForFile(path)
			if err != nil || exports[source.symbol].Name != source.symbol {
				t.Fatalf("extracted %v (%v), want %s", exports, err, source.symbol)
			}
			cache := filepath.Join(dir, ".vibe", "ffi-cache")
			library, err := CompileFfiSource(path, cache)
			if err != nil {
				t.Fatal(err)
			}
			again, err := CompileFfiSource(path, cache)
			if err != nil || again != library {
				t.Fatalf("second build gave %q (%v), want the cached %q", again, err, library)
			}
			if entries, _ := os.ReadDir(cache); len(entries) != 1 {
				t.Fatalf("the cache holds %d entries after a build, want only the library", len(entries))
			}
			if defined, ok := ffiLibraryExports(library); !ok || !defined[source.symbol] {
				t.Fatalf("%s is not read as exporting %s: %v (readable %v)", library, source.symbol, defined, ok)
			}
			if _, err := exec.LookPath("nm"); err != nil {
				return
			}
			symbols, err := exec.Command("nm", "-D", "--defined-only", library).Output()
			if err != nil || !strings.Contains(string(symbols), " "+source.symbol+"\n") {
				t.Fatalf("%s does not export %s (%v):\n%s", library, source.symbol, err, symbols)
			}
		})
	}
}

// TestCompileFfiSourceReportsABrokenSource: a source that does not compile
// is an error that carries the compiler's message, and leaves no library.
func TestCompileFfiSourceReportsABrokenSource(t *testing.T) {
	ffiTestNeeds(t, "cc")
	dir := t.TempDir()
	path := filepath.Join(dir, "broken.c")
	if err := os.WriteFile(path, []byte("int add(int a, int b) { return a + ; }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(dir, "cache")
	if _, err := CompileFfiSource(path, cache); err == nil || !strings.Contains(err.Error(), "broken.c") {
		t.Fatalf("got %v, want the C compiler's error", err)
	}
	if entries, _ := os.ReadDir(cache); len(entries) != 0 {
		t.Fatalf("a failed build left %d entries in the cache", len(entries))
	}
}

// TestCompileFfiSourceFollowsEveryInput: the library follows what the source
// is built from, not the source file alone. Editing a header gives a library
// with the header's new value; an unchanged rebuild names the same library.
func TestCompileFfiSourceFollowsEveryInput(t *testing.T) {
	ffiTestNeeds(t, "cc")
	dir := t.TempDir()
	source := filepath.Join(dir, "math.c")
	header := filepath.Join(dir, "config.h")
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(source, "#include \"config.h\"\nconst char *tag(void) { return TAG; }\n")
	write(header, "#define TAG \"vibe-tag-one\"\n")
	cache := filepath.Join(dir, ".vibe", "ffi-cache")
	build := func() (string, string) {
		t.Helper()
		library, err := CompileFfiSource(source, cache)
		if err != nil {
			t.Fatal(err)
		}
		bytes, err := os.ReadFile(library)
		if err != nil {
			t.Fatal(err)
		}
		return library, string(bytes)
	}
	first, text := build()
	if !strings.Contains(text, "vibe-tag-one") {
		t.Fatal("the first library does not hold the header's value")
	}
	write(header, "#define TAG \"vibe-tag-two\"\n")
	second, text := build()
	if second == first || !strings.Contains(text, "vibe-tag-two") || strings.Contains(text, "vibe-tag-one") {
		t.Fatalf("after the header changed the build gave %s (was %s); it must hold only the new value", second, first)
	}
	if again, _ := build(); again != second {
		t.Fatalf("an unchanged rebuild gave %s, want %s", again, second)
	}
}

// TestFfiURLPath: a path's segments are percent-encoded and its separators kept.
func TestFfiURLPath(t *testing.T) {
	for path, want := range map[string]string{
		"../.vibe/ffi-cache/libmath#v2-0a.so": "../.vibe/ffi-cache/libmath%23v2-0a.so",
		"cache/lib a?b%c.so":                  "./cache/lib%20a%3Fb%25c.so",
		"./x/y.so":                            "./x/y.so",
	} {
		if got := ffiURLPath(filepath.FromSlash(path)); got != want {
			t.Errorf("ffiURLPath(%q) = %q, want %q", path, got, want)
		}
	}
}

// TestExtractCExportsPointerReturn: a function whose `*` is written against
// its name, as C style usually has it, is exported like any other.
func TestExtractCExportsPointerReturn(t *testing.T) {
	exports, err := ExtractCExports("const char *tag(void) { return \"x\"; }\nuint8_t* buf(int32_t n);\nint32_t add(int32_t a, int32_t b) { return a + b; }\nstatic int hidden(void) { return 1; }\n")
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"tag": "cstring", "buf": "mut ptr<u8>", "add": "i32"} {
		if got := exports[name].Return; got != want {
			t.Errorf("%s returns %q, want %q", name, got, want)
		}
	}
	if _, ok := exports["hidden"]; ok || len(exports) != 3 {
		t.Errorf("exports are %v, want tag, buf and add", exports)
	}
}

// TestFfiLibraryExportsDefinedOnly: a function the source only declares is
// not among the library's exports, and a static one is not visible.
func TestFfiLibraryExportsDefinedOnly(t *testing.T) {
	ffiTestNeeds(t, "cc")
	dir := t.TempDir()
	path := filepath.Join(dir, "math.c")
	if err := os.WriteFile(path, []byte("int ghost(int a);\nstatic int hidden(void) { return 1; }\nint add(int a, int b) { return a + b + hidden(); }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	library, err := CompileFfiSource(path, filepath.Join(dir, "cache"))
	if err != nil {
		t.Fatal(err)
	}
	defined, ok := ffiLibraryExports(library)
	if !ok || !defined["add"] || defined["ghost"] || defined["hidden"] {
		t.Fatalf("exports are %v (readable %v), want add and neither ghost nor hidden", defined, ok)
	}
	if _, ok := ffiLibraryExports(path); ok {
		t.Fatal("a C source was read as a library")
	}
}
