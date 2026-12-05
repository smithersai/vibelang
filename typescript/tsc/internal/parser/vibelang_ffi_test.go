package parser

import (
	"fmt"
	"slices"
	"strconv"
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
		if parseVibeFfiTestSource(input) == nil {
			t.Fatal("ParseSourceFile returned nil")
		}
		checkVibeFfiFuzzedLayout(t, input)
	})
}

// checkVibeFfiFuzzedLayout declares a `@repr("C") schema` whose fields the
// input's bytes choose, parses it, and compares the layout the parser wrote
// into the lowered `$reprC` call with a reference computed here by counting
// up to each aligned offset, which shares no code with the parser.
func checkVibeFfiFuzzedLayout(t *testing.T, input string) {
	t.Helper()
	types := []struct {
		name        string
		size, align int
	}{
		{"bool", 1, 1}, {"u8", 1, 1}, {"i16", 2, 2}, {"u32", 4, 4}, {"f32", 4, 4}, {"u64", 8, 8},
		{"f64", 8, 8}, {"usize", 8, 8}, {"cstring", 8, 8}, {"ptr<u8>", 8, 8}, {"slice<u16>", 16, 8},
	}
	var source strings.Builder
	source.WriteString("@repr(\"C\") schema Fuzzed {\n")
	cursor, maxAlign := 0, 1
	var offsets []int
	for i := 0; i < len(input) && i < 16; i++ {
		field := types[int(input[i])%len(types)]
		for cursor%field.align != 0 {
			cursor++
		}
		offsets = append(offsets, cursor)
		cursor += field.size
		maxAlign = max(maxAlign, field.align)
		source.WriteString("  readonly f" + strconv.Itoa(i) + ": " + field.name + "\n")
	}
	if len(offsets) == 0 {
		return
	}
	for cursor%maxAlign != 0 {
		cursor++
	}
	source.WriteString("}\n")
	file := parseVibeFfiTestSource(source.String())
	if codes := ffiDiagCodes(file); len(codes) != 0 {
		t.Fatalf("generated schema reported %v:\n%s", codes, source.String())
	}
	size, align, got, ok := vibeFfiLoweredLayout(file.AsNode())
	if !ok {
		t.Fatalf("no $reprC layout in the lowered schema:\n%s", source.String())
	}
	if size != cursor || align != maxAlign || !slices.Equal(got, offsets) {
		t.Fatalf("parser layout size=%d align=%d offsets=%v, reference size=%d align=%d offsets=%v:\n%s", size, align, got, cursor, maxAlign, offsets, source.String())
	}
}

// vibeFfiLoweredLayout reads `{ size, align, offsets: { ... } }` from the
// first `$reprC(fields, layout)` call under node.
func vibeFfiLoweredLayout(node *ast.Node) (size, align int, offsets []int, ok bool) {
	var layout *ast.Node
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsCallExpression(n) && ast.IsIdentifier(n.Expression()) && n.Expression().Text() == "$reprC" && len(n.Arguments()) == 2 {
			layout = ast.SkipOuterExpressions(n.Arguments()[1], ast.OEKAssertions)
			return true
		}
		return n.ForEachChild(visit)
	}
	node.ForEachChild(visit)
	if layout == nil || !ast.IsObjectLiteralExpression(layout) {
		return 0, 0, nil, false
	}
	number := func(n *ast.Node) int {
		value, _ := strconv.Atoi(n.Text())
		return value
	}
	for _, prop := range layout.AsObjectLiteralExpression().Properties.Nodes {
		assignment := prop.AsPropertyAssignment()
		switch assignment.Name().Text() {
		case "size":
			size = number(assignment.Initializer)
		case "align":
			align = number(assignment.Initializer)
		case "offsets":
			for _, field := range assignment.Initializer.AsObjectLiteralExpression().Properties.Nodes {
				offsets = append(offsets, number(field.AsPropertyAssignment().Initializer))
			}
		}
	}
	return size, align, offsets, true
}
