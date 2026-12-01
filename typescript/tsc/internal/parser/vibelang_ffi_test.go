package parser

import (
	"fmt"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

func parseVibeFfiTestSource(source string) *ast.SourceFile {
	opts := ast.SourceFileParseOptions{
		FileName: "/ffi_test.vibe",
		PathKey:  "/ffi_test.vibe",
	}
	return ParseSourceFile(opts, source, core.ScriptKindTS)
}

func ffiDiagCodes(file *ast.SourceFile) []string {
	var codes []string
	for _, d := range file.Diagnostics() {
		if d.Source() == "EK" {
			codes = append(codes, fmt.Sprintf("EK%04d", d.Code()))
		} else {
			codes = append(codes, fmt.Sprintf("TS%d", d.Code()))
		}
	}
	return codes
}

func TestVibeLangFfiReprCSchemaAndForeign(t *testing.T) {
	t.Parallel()
	src := `
@repr("C")
export schema ImageHeader {
  readonly width: u32
  readonly height: u32
  readonly channels: u8
}

@repr("C")
export schema Frame {
  readonly version: u8
  readonly header: ImageHeader
  readonly pts: u64
}

export foreign "c" from "libimage" {
  pure fn image_pixel_count(hdr: ptr<ImageHeader>): u64
  effect fn image_decode(
    input: slice<u8>,
    out_hdr: mut ptr<ImageHeader>,
    out_pixels: mut slice<u8>
  ): void ! ImageDecodeError
}
`
	file := parseVibeFfiTestSource(src)
	if codes := ffiDiagCodes(file); len(codes) != 0 {
		t.Fatalf("expected 0 diagnostics, got %v", codes)
	}
	if len(file.Statements.Nodes) < 4 {
		t.Fatalf("expected lowered schema + foreign declarations, got %d statements", len(file.Statements.Nodes))
	}
}

func TestVibeLangFfiContextualIdentifiersRemainOrdinary(t *testing.T) {
	t.Parallel()
	src := `
const foreign = 42
const pure = 7
const mut = 1
function f(ptr: number, slice: number, u64: number) {
  return foreign + pure + mut + ptr + slice + u64
}
`
	file := parseVibeFfiTestSource(src)
	if codes := ffiDiagCodes(file); len(codes) != 0 {
		t.Fatalf("contextual identifiers broke ordinary code: %v", codes)
	}
}

func TestVibeLangFfiParserDiagnostics(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		src  string
		want string
	}{
		{
			name: "EK8101 non-ABI Map in repr C schema",
			src:  "@repr(\"C\") schema Bad { readonly m: Map<string, number> }\n",
			want: "EK8101",
		},
		{
			name: "EK8101 non-ABI union in foreign",
			src:  "foreign \"c\" from \"lib\" { pure fn f(x: i32 | f64): void }\n",
			want: "EK8101",
		},
		{
			name: "EK8102 recursive repr C schema",
			src:  "@repr(\"C\") schema Node { readonly val: i32; readonly next: Node }\n",
			want: "EK8102",
		},
		{
			name: "EK8102 dynamic array in repr C schema",
			src:  "@repr(\"C\") schema Dyn { readonly items: number[] }\n",
			want: "EK8102",
		},
		{
			name: "EK8104 pure fn with typed error",
			src:  "foreign \"c\" from \"lib\" { pure fn bad(x: i32): i32 ! SomeError }\n",
			want: "EK8104",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			file := parseVibeFfiTestSource(tc.src)
			codes := ffiDiagCodes(file)
			joined := strings.Join(codes, ",")
			if !strings.Contains(joined, tc.want) {
				t.Fatalf("expected %s, got %v", tc.want, codes)
			}
		})
	}
}

func FuzzVibeLangFfiParserAndLayout(f *testing.F) {
	f.Add(`@repr("C") schema S { readonly a: u8; readonly b: u64; readonly c: u16 }`)
	f.Add(`export foreign "c" from "libm" { pure fn add(a: i32, b: i32): i32 }`)
	f.Add(`foreign "c" from "libx" { effect fn run(in: slice<u8>, out: mut slice<u8>): void ! Err }`)
	f.Add(`@repr("C") schema Rec { next: Rec }`)
	f.Add(`foreign "c" from "lib" { pure fn bad(x: Map<string, number>): void ! E }`)
	f.Add(`const foreign = "ok"`)
	f.Add(`@repr("C") schema H { a: u8 } foreign "c" from "l" { pure fn g(h: H): H }`)
	f.Add(`foreign "c" from "lib" { effect fn f(h: mut ptr<H>): void ! A | B; effect fn g(): u64 ! ns.E }`)
	f.Add(`@repr("C") schema Outer { inner: Inner; p: ptr<Outer>; s: mut slice<u16>; c: cstring }`)

	f.Fuzz(func(t *testing.T, input string) {
		file := parseVibeFfiTestSource(input)
		if file == nil {
			t.Fatal("ParseSourceFile returned nil")
		}
		// Verify C11 alignment invariants for arbitrary field sequences derived from input bytes.
		types := []string{"bool", "u8", "i16", "u32", "f32", "u64", "f64", "usize"}
		cursor, maxAlign := 0, 1
		for i := 0; i < len(input) && i < 16; i++ {
			sz, al, ok := vibeFfiScalarSizeAlign(types[int(input[i])%len(types)])
			if !ok {
				t.Fatal("scalar lookup failed")
			}
			off := vibeFfiAlignUp(cursor, al)
			if off%al != 0 || off < cursor {
				t.Fatalf("invalid offset %d for cursor %d align %d", off, cursor, al)
			}
			cursor = off + sz
			if al > maxAlign {
				maxAlign = al
			}
		}
		if len(input) > 0 {
			total := vibeFfiAlignUp(cursor, maxAlign)
			if total%maxAlign != 0 || total < cursor {
				t.Fatalf("invalid total size %d for align %d", total, maxAlign)
			}
		}
	})
}
