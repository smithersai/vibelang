package parser

import (
	"slices"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// ffiTypedArrayWidth states the element width of each JavaScript typed
// array, from the ECMAScript table of TypedArray constructors.
var ffiTypedArrayWidth = map[string]int{
	"Uint8Array": 1, "Int8Array": 1, "Uint16Array": 2, "Int16Array": 2,
	"Uint32Array": 4, "Int32Array": 4, "Float32Array": 4, "Float64Array": 8,
	"BigUint64Array": 8, "BigInt64Array": 8,
}

var ffiSliceElements = []string{"u8", "i8", "u16", "i16", "u32", "i32", "f32", "f64", "u64", "i64", "usize", "isize"}

// FuzzVibeLangFfiSliceView: the typed array a `slice<T>` parameter takes has
// elements exactly as wide as T is in C on the target, for every ABI of the
// independent oracle table (vibelang_ffi_abi_fuzz_test.go). A `slice<usize>`
// typed as an array of 8-byte elements under a 4-byte pointer would hand C
// `[1, 2]` as `1, 0`. The emitted parameter type is the compiler target's.
func FuzzVibeLangFfiSliceView(f *testing.F) {
	for elem := range ffiSliceElements {
		for abi := range ffiOracleABIs() {
			f.Add(uint8(elem), uint8(abi), elem%2 == 0)
		}
	}
	f.Fuzz(func(t *testing.T, elemIndex, abiIndex uint8, mutable bool) {
		abis := ffiOracleABIs()
		abi := abis[int(abiIndex)%len(abis)]
		elem := ffiSliceElements[int(elemIndex)%len(ffiSliceElements)]
		array := vibeFfiSliceArray(elem, VibeFfiTarget{Triple: abi.triple, PointerSize: abi.pointer})
		want := abi.table[elem][0]
		if got := ffiTypedArrayWidth[array]; got != want {
			t.Fatalf("slice<%s> on %s takes %s, whose elements are %d bytes; C's are %d", elem, abi.triple, array, got, want)
		}
		// The parameter type the parser writes is the compiler target's view.
		prefix := ""
		if mutable {
			prefix = "mut "
		}
		file := parseVibeFfiTestSource(`foreign "c" from "lib" { pure fn take(xs: ` + prefix + `slice<` + elem + `>): void }`)
		if codes := ffiDiagCodes(file); len(codes) != 0 {
			t.Fatalf("slice<%s> reported %v", elem, codes)
		}
		emitted := vibeFfiSliceArray(elem, VibeFfiCompilerTarget)
		if names := ffiLoweredIdentifiers(file.AsNode()); !slices.Contains(names, emitted) {
			t.Fatalf("slice<%s> lowers without its view %s: %v", elem, emitted, names)
		}
	})
}

// ffiLoweredIdentifiers lists the identifiers of the tree the parser built.
func ffiLoweredIdentifiers(node *ast.Node) []string {
	var names []string
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsIdentifier(n) {
			names = append(names, n.Text())
		}
		return n.ForEachChild(visit)
	}
	node.ForEachChild(visit)
	return names
}
