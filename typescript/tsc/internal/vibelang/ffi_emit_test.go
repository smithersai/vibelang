package vibelang

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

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
			if _, err := exec.LookPath(source.tool); err != nil {
				if os.Getenv("VIBELANG_FFI_REQUIRE") == "1" {
					t.Fatalf("%s is required to build %s but is not installed", source.tool, source.file)
				}
				t.Skipf("%s is not installed", source.tool)
			}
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
	if _, err := exec.LookPath("cc"); err != nil {
		t.Skip("cc is not installed")
	}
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
