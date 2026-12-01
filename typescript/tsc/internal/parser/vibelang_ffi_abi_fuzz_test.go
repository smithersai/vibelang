package parser

import (
	"fmt"
	"strconv"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// ffiOracleABI is an independent statement of one C ABI: the size and
// alignment of every field type, written out from the ABI documents instead
// of derived from the layout code under test.
type ffiOracleABI struct {
	triple  string
	pointer int
	table   map[string][2]int
}

func ffiOracleABIs() []ffiOracleABI {
	narrow := map[string][2]int{"bool": {1, 1}, "i8": {1, 1}, "u8": {1, 1}, "i16": {2, 2}, "u16": {2, 2}, "i32": {4, 4}, "u32": {4, 4}, "f32": {4, 4}}
	with := func(extra map[string][2]int) map[string][2]int {
		out := map[string][2]int{}
		for k, v := range narrow {
			out[k] = v
		}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}
	lp64 := with(map[string][2]int{"i64": {8, 8}, "u64": {8, 8}, "f64": {8, 8}, "isize": {8, 8}, "usize": {8, 8}, "ptr<u8>": {8, 8}, "mut ptr<i32>": {8, 8}, "slice<u8>": {16, 8}, "mut slice<u32>": {16, 8}})
	i386 := with(map[string][2]int{"i64": {8, 4}, "u64": {8, 4}, "f64": {8, 4}, "isize": {4, 4}, "usize": {4, 4}, "ptr<u8>": {4, 4}, "mut ptr<i32>": {4, 4}, "slice<u8>": {8, 4}, "mut slice<u32>": {8, 4}})
	ilp32wide := with(map[string][2]int{"i64": {8, 8}, "u64": {8, 8}, "f64": {8, 8}, "isize": {4, 4}, "usize": {4, 4}, "ptr<u8>": {4, 4}, "mut ptr<i32>": {4, 4}, "slice<u8>": {8, 4}, "mut slice<u32>": {8, 4}})
	return []ffiOracleABI{
		{"x86_64-linux-gnu", 8, lp64},
		{"aarch64-apple-darwin", 8, lp64},
		{"i386-linux-gnu", 4, i386},
		{"i686-unknown-linux-gnu", 4, i386},
		{"i686-pc-windows-msvc", 4, ilp32wide},
		{"i686-w64-mingw32", 4, ilp32wide},
		{"armv7-unknown-linux-gnueabihf", 4, ilp32wide},
	}
}

var ffiOracleTypes = []string{"bool", "i8", "u8", "i16", "u16", "i32", "u32", "f32", "i64", "u64", "f64", "isize", "usize", "ptr<u8>", "mut ptr<i32>", "slice<u8>", "mut slice<u32>"}

// layout walks the fields the way the C standard states it: each member at
// the lowest offset not below the previous member's end that its alignment
// divides, and the struct padded to its strictest member alignment.
func (abi ffiOracleABI) layout(types []string) (offsets []int, size, align int) {
	align = 1
	for _, typ := range types {
		entry := abi.table[typ]
		for size%entry[1] != 0 {
			size++
		}
		offsets = append(offsets, size)
		size += entry[0]
		if entry[1] > align {
			align = entry[1]
		}
	}
	for size%align != 0 {
		size++
	}
	return offsets, size, align
}

func ffiFuzzFieldTypes(data []byte) []string {
	if len(data) > 24 {
		data = data[:24]
	}
	types := make([]string, len(data))
	for i, b := range data {
		types[i] = ffiOracleTypes[int(b)%len(ffiOracleTypes)]
	}
	return types
}

func ffiFuzzBody(types []string) string {
	var b strings.Builder
	b.WriteString("{")
	for i, typ := range types {
		fmt.Fprintf(&b, " readonly f%d: %s;", i, typ)
	}
	b.WriteString(" }")
	return b.String()
}

// ffiParserLayout parses a schema body with the real field parser and lays it
// out for target with the function the compiler emits metadata through.
func ffiParserLayout(t *testing.T, body string, target VibeFfiTarget) (offsets []int, size, align int) {
	t.Helper()
	p := getParser()
	defer putParser(p)
	p.initializeState(ast.SourceFileParseOptions{FileName: "/ffi_abi.vibe", PathKey: "/ffi_abi.vibe"}, body, core.ScriptKindTS)
	p.nextToken()
	fields := p.parseVibeFfiSchemaFields("S", &VibeSyntax{})
	if len(p.diagnostics) != 0 {
		t.Fatalf("%s: unexpected diagnostics %v", body, p.diagnostics)
	}
	size, align = vibeFfiLayoutFields(target, fields)
	for _, field := range fields {
		offsets = append(offsets, field.offset)
	}
	return offsets, size, align
}

// ffiEmittedLayout compiles a whole schema declaration and reads `size`,
// `align` and the offsets back out of the lowered constant.
func ffiEmittedLayout(t *testing.T, body string, count int) (offsets []int, size, align int) {
	t.Helper()
	file := parseVibeFfiTestSource(`@repr("C") schema S ` + body + "\n")
	if codes := ffiDiagCodes(file); len(codes) != 0 {
		t.Fatalf("%s: unexpected diagnostics %v", body, codes)
	}
	numbers := map[string]int{}
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if n.Kind == ast.KindPropertyAssignment {
			prop := n.AsPropertyAssignment()
			if prop.Initializer != nil && prop.Initializer.Kind == ast.KindNumericLiteral {
				value, err := strconv.Atoi(prop.Initializer.Text())
				if err != nil {
					t.Fatalf("emitted %s is not an integer: %v", prop.Name().Text(), err)
				}
				numbers[prop.Name().Text()] = value
			}
		}
		n.ForEachChild(visit)
		return false
	}
	file.AsNode().ForEachChild(visit)
	for i := range count {
		offset, ok := numbers["f"+strconv.Itoa(i)]
		if !ok {
			t.Fatalf("%s: no emitted offset for f%d", body, i)
		}
		offsets = append(offsets, offset)
	}
	return offsets, numbers["size"], numbers["align"]
}

func ffiCheckLayout(t *testing.T, where string, types []string, gotOffsets []int, gotSize, gotAlign int, wantOffsets []int, wantSize, wantAlign int) {
	t.Helper()
	if fmt.Sprint(gotOffsets) != fmt.Sprint(wantOffsets) || gotSize != wantSize || gotAlign != wantAlign {
		t.Fatalf("%s %v: offsets %v size %d align %d, the C ABI gives offsets %v size %d align %d", where, types, gotOffsets, gotSize, gotAlign, wantOffsets, wantSize, wantAlign)
	}
}

// P0 (review rounds 2 and 3): `u8` then `u64` sits at offset 4, size 12 on
// i386 System V, and the parser used to emit offset 8, size 16 for every
// target. Generated field sequences are laid out by the parser's own path and
// compared with an independent ABI table for each supported target, and the
// metadata the compiler emits is compared with the 64-bit table.
func FuzzVibeLangFfiTargetLayout(f *testing.F) {
	f.Add([]byte{2, 9}, uint8(2))
	f.Add([]byte{2, 9}, uint8(5))
	f.Add([]byte{0, 10, 13, 3, 8}, uint8(3))
	f.Add([]byte{15, 1, 16, 11, 9, 2}, uint8(0))
	f.Add([]byte{}, uint8(2))
	abis := ffiOracleABIs()
	f.Fuzz(func(t *testing.T, data []byte, pick uint8) {
		types := ffiFuzzFieldTypes(data)
		body := ffiFuzzBody(types)
		abi := abis[int(pick)%len(abis)]
		wantOffsets, wantSize, wantAlign := abi.layout(types)
		if len(types) == 0 {
			wantSize = 0
		}
		gotOffsets, gotSize, gotAlign := ffiParserLayout(t, body, VibeFfiTarget{Triple: abi.triple, PointerSize: abi.pointer})
		ffiCheckLayout(t, abi.triple, types, gotOffsets, gotSize, gotAlign, wantOffsets, wantSize, wantAlign)

		compiler := abis[0]
		wantOffsets, wantSize, wantAlign = compiler.layout(types)
		if len(types) == 0 {
			wantSize = 0
		}
		gotOffsets, gotSize, gotAlign = ffiEmittedLayout(t, body, len(types))
		ffiCheckLayout(t, "emitted "+VibeFfiCompilerTarget.Triple, types, gotOffsets, gotSize, gotAlign, wantOffsets, wantSize, wantAlign)
	})
}

// The fuzz target's generator, run over a fixed deterministic sweep so plain
// `go test` exercises every target with several hundred field sequences.
func TestVibeLangFfiTargetLayoutSweep(t *testing.T) {
	t.Parallel()
	abis := ffiOracleABIs()
	state := uint32(0x81f1)
	for run := range 400 {
		data := make([]byte, run%9)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		types := ffiFuzzFieldTypes(data)
		abi := abis[run%len(abis)]
		wantOffsets, wantSize, wantAlign := abi.layout(types)
		gotOffsets, gotSize, gotAlign := ffiParserLayout(t, ffiFuzzBody(types), VibeFfiTarget{Triple: abi.triple, PointerSize: abi.pointer})
		ffiCheckLayout(t, abi.triple, types, gotOffsets, gotSize, gotAlign, wantOffsets, wantSize, wantAlign)
	}
}
