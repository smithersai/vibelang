package vibelangfuzz

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelang"
)

// ffiLayoutTarget is a target triple, its pointer size, the largest alignment
// its C ABI gives a scalar inside a struct, and the flag that makes the host
// C compiler lay structs out for it ("" when the host cannot).
type ffiLayoutTarget struct {
	triple  string
	pointer int
	cap     int
	ccFlag  string
}

var ffiLayoutTargets = [...]ffiLayoutTarget{
	{"i386-linux-gnu", 4, 4, "-m32"},
	{"i686-unknown-linux-gnu", 4, 4, "-m32"},
	{"i586-unknown-linux-musl", 4, 4, "-m32"},
	{"x86_64-linux-gnu", 8, 8, "-m64"},
	{"i686-pc-windows-msvc", 4, 8, ""},
	{"armv7-unknown-linux-gnueabihf", 4, 8, ""},
	{"wasm32-unknown-unknown", 4, 8, ""},
	{"aarch64-apple-darwin", 8, 8, ""},
}

// ffiLayoutScalars maps each Vibe ABI scalar to its size and its C spelling.
// A size of 0 stands for the pointer size.
var ffiLayoutScalars = [...]struct {
	name string
	size int
	c    string
}{
	{"u8", 1, "unsigned char"}, {"i8", 1, "signed char"}, {"bool", 1, "_Bool"}, {"u16", 2, "unsigned short"}, {"i16", 2, "short"},
	{"u32", 4, "unsigned int"}, {"i32", 4, "int"}, {"f32", 4, "float"}, {"u64", 8, "unsigned long long"}, {"i64", 8, "long long"},
	{"f64", 8, "double"}, {"usize", 0, "__SIZE_TYPE__"}, {"isize", 0, "__PTRDIFF_TYPE__"}, {"cstring", 0, "const char *"},
	{"ptr<void>", 0, "void *"}, {"ptr<u8>", 0, "unsigned char *"},
}

// FuzzFfiLayoutTargets generates @repr("C") structs (one to three, a later
// one may hold an earlier one) for eight target triples and checks every
// field offset, size and alignment that ComputeFfiStructLayout returns
// against a reference layout. For the i386 System V and x86-64 triples the
// host C compiler checks the same numbers with static assertions, so the
// reference is the real C ABI: on i386 an 8-byte scalar aligns to 4.
func FuzzFfiLayoutTargets(f *testing.F) {
	startShortBudget(f)
	p0Seeds(f.Add, len(ffiLayoutTargets), []byte{0, 1, 0, 8}, []byte{2, 3, 0, 10, 5, 9, 3, 16, 0, 8, 1, 3}, []byte{1, 5, 3, 8, 11, 0, 16, 9, 2, 1, 1, 17, 4, 17, 10, 0})
	f.Fuzz(func(t *testing.T, seed []byte) {
		b := &p0Bytes{data: seed}
		target := ffiLayoutTargets[b.pick(len(ffiLayoutTargets))]
		known := map[string]vibelang.FfiStructLayout{}
		var c strings.Builder
		for s := range 1 + b.pick(3) {
			name := fmt.Sprintf("S%d", s)
			var fields []vibelang.FfiFieldSpec
			fmt.Fprintf(&c, "struct %s {", name)
			cursor, align := 0, 1
			var want []int
			for i := range 1 + b.pick(6) {
				kind, size, fieldAlign, spelling := ffiLayoutField(b, target, known, s)
				offset := vibelang.FfiLayoutAlignUp(cursor, fieldAlign)
				cursor, align, want = offset+size, max(align, fieldAlign), append(want, offset)
				fields = append(fields, vibelang.FfiFieldSpec{Name: fmt.Sprintf("f%d", i), Type: kind})
				fmt.Fprintf(&c, " %s f%d;", spelling, i)
			}
			size := vibelang.FfiLayoutAlignUp(cursor, align)
			fmt.Fprintf(&c, " };\n_Static_assert(sizeof(struct %s) == %d && _Alignof(struct %s) == %d, \"%s\");\n", name, size, name, align, name)
			got, code, err := vibelang.ComputeFfiStructLayout(name, fields, known, vibelang.FfiTarget{Triple: target.triple, PointerSize: target.pointer})
			if err != nil || code != "" {
				t.Fatalf("seed %x: %s %v: %s %v", seed, target.triple, fields, code, err)
			}
			if got.Size != size || got.Align != align {
				t.Fatalf("seed %x: %s %v: size %d align %d, the C ABI gives size %d align %d", seed, target.triple, fields, got.Size, got.Align, size, align)
			}
			for i, field := range fields {
				fmt.Fprintf(&c, "_Static_assert(__builtin_offsetof(struct %s, %s) == %d, \"%s.%s\");\n", name, field.Name, want[i], name, field.Name)
				if got.Offsets[field.Name] != want[i] || got.Fields[i].Offset != want[i] {
					t.Fatalf("seed %x: %s %v: %s at offset %d, the C ABI puts it at %d", seed, target.triple, fields, field.Name, got.Offsets[field.Name], want[i])
				}
			}
			known[name] = got
		}
		if out := ffiLayoutCheckC(target.ccFlag, c.String()); out != "" {
			t.Fatalf("seed %x: the C compiler rejects the reference layout for %s:\n%s\n%s", seed, target.triple, out, c.String())
		}
	})
}

// ffiLayoutField picks a field type and returns its Vibe spelling, its size
// and alignment on target, and its C spelling.
func ffiLayoutField(b *p0Bytes, target ffiLayoutTarget, known map[string]vibelang.FfiStructLayout, structs int) (string, int, int, string) {
	choice := b.pick(len(ffiLayoutScalars) + 2)
	switch {
	case choice == len(ffiLayoutScalars):
		return "slice<u8>", 2 * target.pointer, target.pointer, "struct { unsigned char *ptr; __SIZE_TYPE__ len; }"
	case choice > len(ffiLayoutScalars) && structs > 0:
		name := fmt.Sprintf("S%d", b.pick(structs))
		return name, known[name].Size, known[name].Align, "struct " + name
	}
	scalar := ffiLayoutScalars[choice%len(ffiLayoutScalars)]
	size := scalar.size
	if size == 0 {
		size = target.pointer
	}
	return scalar.name, size, min(size, target.cap), scalar.c
}

var ffiLayoutCompiler = sync.OnceValue(func() map[string]bool {
	ok := map[string]bool{}
	for _, flag := range []string{"-m32", "-m64"} {
		probe := "_Static_assert(sizeof(void *) == " + map[string]string{"-m32": "4", "-m64": "8"}[flag] + ", \"pointer\");\n"
		ok[flag] = ffiLayoutRunC(flag, probe) == ""
	}
	return ok
})

// ffiLayoutCheckC returns the host C compiler's complaint about source laid
// out with flag, or "" when it accepts it or cannot target that ABI.
func ffiLayoutCheckC(flag, source string) string {
	if flag == "" || !ffiLayoutCompiler()[flag] {
		return ""
	}
	return ffiLayoutRunC(flag, source)
}

func ffiLayoutRunC(flag, source string) string {
	dir, err := os.MkdirTemp("", "vibelang-ffi-layout-*")
	if err != nil {
		return err.Error()
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "layout.c")
	if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
		return err.Error()
	}
	out, err := exec.Command("cc", flag, "-std=c11", "-fsyntax-only", path).CombinedOutput()
	if err != nil {
		return err.Error() + "\n" + string(out)
	}
	return ""
}
