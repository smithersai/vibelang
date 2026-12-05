package parser

import "strings"

// VIP-81: the one target-aware @repr("C") layout rule. The parser emits schema
// metadata through it and vibelang.ComputeFfiStructLayout takes its scalar
// alignment from it, so the two cannot disagree about a target.

// VibeFfiTarget names the C ABI a @repr("C") layout is computed for.
type VibeFfiTarget struct {
	Triple      string
	PointerSize int
}

// VibeFfiCompilerTarget is the ABI the compiler emits schema metadata for.
// The compiler has no option that selects another target, so every emitted
// `size`, `align` and offset is the 64-bit layout; the runtime refuses to
// reuse that metadata under a 4-byte pointer ABI.
var VibeFfiCompilerTarget = VibeFfiTarget{Triple: "x86_64-linux-gnu", PointerSize: 8}

// VibeFfiMaxScalarAlign returns the largest alignment the target C ABI gives a
// scalar inside a struct. The i386 System V ABI aligns 8-byte integers and
// doubles to 4 bytes; every other supported ABI, including 32-bit Windows
// (MSVC and MinGW) and 32-bit ARM, aligns them to 8.
func VibeFfiMaxScalarAlign(target VibeFfiTarget) int {
	if target.PointerSize != 4 {
		return 8
	}
	for _, windows := range []string{"windows", "mingw", "win32", "cygwin"} {
		if strings.Contains(target.Triple, windows) {
			return 8
		}
	}
	arch, _, _ := strings.Cut(target.Triple, "-")
	switch arch {
	case "i386", "i486", "i586", "i686", "x86":
		return 4
	}
	return 8
}

// vibeFfiFieldSizeAlign returns the size and alignment of one parsed field
// type under target. A nested struct keeps the layout it was recorded with.
func vibeFfiFieldSizeAlign(ft vibeFfiParsedType, target VibeFfiTarget) (size, align int) {
	ptr := target.PointerSize
	if ptr != 4 && ptr != 8 {
		ptr = 8
	}
	switch ft.kind {
	case vibeFfiPtr:
		return ptr, ptr
	case vibeFfiSlice:
		return ptr * 2, ptr
	case vibeFfiScalar:
		switch ft.name {
		case "isize", "usize", "cstring":
			return ptr, ptr
		}
		size, align, _ = vibeFfiScalarSizeAlign(ft.name)
		return size, min(align, VibeFfiMaxScalarAlign(target))
	}
	return ft.size, max(ft.align, 1)
}

// vibeFfiLayoutFields assigns each field its C offset under target and
// returns the struct's total size and alignment.
func vibeFfiLayoutFields(target VibeFfiTarget, fields []vibeFfiFieldOffset) (size, align int) {
	cursor, maxAlign := 0, 1
	for i := range fields {
		fSize, fAlign := vibeFfiFieldSizeAlign(fields[i].typ, target)
		fields[i].offset = vibeFfiAlignUp(cursor, fAlign)
		cursor = fields[i].offset + fSize
		maxAlign = max(maxAlign, fAlign)
	}
	if len(fields) == 0 {
		return 0, maxAlign
	}
	return vibeFfiAlignUp(cursor, maxAlign), maxAlign
}
