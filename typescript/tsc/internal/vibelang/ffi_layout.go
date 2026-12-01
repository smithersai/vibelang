package vibelang

import (
	"fmt"
	"strings"
)

// VIP-81: Target-aware Vibe ABI v1 / C11 / Rust #[repr(C)] / Zig extern struct
// layout engine. Guarantees exact parity with C, Zig, Rust, and Go C-ABI structs.

// FfiTarget describes the target ABI pointer width and triple name.
type FfiTarget struct {
	Triple      string
	PointerSize int
}

// DefaultFfiTarget64 is the standard 64-bit LP64/LLP64 ABI target.
var DefaultFfiTarget64 = FfiTarget{Triple: "x86_64-linux-gnu", PointerSize: 8}

// FfiTypeKind categorizes a Vibe ABI v1 type.
type FfiTypeKind uint8

const (
	FfiTypeScalar FfiTypeKind = iota + 1
	FfiTypePtr
	FfiTypeSlice
	FfiTypeStruct
)

// FfiTypeSpec is a parsed, validated Vibe ABI v1 type descriptor.
type FfiTypeSpec struct {
	Kind    FfiTypeKind
	Name    string
	Inner   string
	Mutable bool
}

// FfiFieldSpec declares one field of a @repr("C") schema.
type FfiFieldSpec struct {
	Name string
	Type string
}

// FfiFieldLayout records one field after C11 alignment and offset assignment.
type FfiFieldLayout struct {
	Name   string
	Type   FfiTypeSpec
	Offset int
	Size   int
	Align  int
}

// FfiStructLayout is the computed C11 ABI layout of a @repr("C") schema.
type FfiStructLayout struct {
	Name    string
	Size    int
	Align   int
	Fields  []FfiFieldLayout
	Offsets map[string]int
}

// FfiLayoutAlignUp rounds offset up to the next multiple of align.
func FfiLayoutAlignUp(offset, align int) int {
	if align <= 1 {
		return offset
	}
	rem := offset % align
	if rem == 0 {
		return offset
	}
	return offset + (align - rem)
}

// FfiScalarSizeAlign returns the byte size and alignment for a primitive ABI scalar.
func FfiScalarSizeAlign(name string, pointerSize int) (size, align int, ok bool) {
	if pointerSize != 4 && pointerSize != 8 {
		pointerSize = 8
	}
	switch name {
	case "void":
		return 0, 1, true
	case "bool", "i8", "u8":
		return 1, 1, true
	case "i16", "u16":
		return 2, 2, true
	case "i32", "u32", "f32":
		return 4, 4, true
	case "i64", "u64", "f64":
		return 8, 8, true
	case "isize", "usize", "cstring":
		return pointerSize, pointerSize, true
	default:
		return 0, 0, false
	}
}

// ParseFfiType parses a Vibe ABI v1 type string and returns an error code
// ("EK8101" or "EK8102") when the type is not ABI-safe.
func ParseFfiType(raw string, knownStructs map[string]FfiStructLayout, enclosing string, inStruct bool) (FfiTypeSpec, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return FfiTypeSpec{}, "EK8101", fmt.Errorf("empty FFI type")
	}
	mutable := false
	if strings.HasPrefix(s, "mut ") {
		mutable = true
		s = strings.TrimSpace(strings.TrimPrefix(s, "mut "))
	}
	if strings.HasPrefix(s, "ptr<") && strings.HasSuffix(s, ">") {
		inner := strings.TrimSpace(s[4 : len(s)-1])
		return FfiTypeSpec{Kind: FfiTypePtr, Name: "ptr", Inner: inner, Mutable: mutable}, "", nil
	}
	if s == "ptr" {
		return FfiTypeSpec{Kind: FfiTypePtr, Name: "ptr", Inner: "void", Mutable: mutable}, "", nil
	}
	if strings.HasPrefix(s, "slice<") && strings.HasSuffix(s, ">") {
		inner := strings.TrimSpace(s[6 : len(s)-1])
		if _, _, ok := FfiScalarSizeAlign(inner, 8); !ok || inner == "void" {
			return FfiTypeSpec{}, "EK8101", fmt.Errorf("non-ABI slice element type %q", inner)
		}
		return FfiTypeSpec{Kind: FfiTypeSlice, Name: "slice", Inner: inner, Mutable: mutable}, "", nil
	}
	if mutable {
		return FfiTypeSpec{}, "EK8101", fmt.Errorf("mut may only qualify ptr<T> or slice<T>, got %q", raw)
	}
	return parseFfiNominalType(s, knownStructs, enclosing, inStruct)
}

func parseFfiNominalType(s string, knownStructs map[string]FfiStructLayout, enclosing string, inStruct bool) (FfiTypeSpec, string, error) {
	if inStruct && (strings.HasSuffix(s, "[]") || strings.HasPrefix(s, "Array<") || strings.HasPrefix(s, "ReadonlyArray<") || s == "string") {
		return FfiTypeSpec{}, "EK8102", fmt.Errorf("dynamically sized field type %q requires ptr<T> or slice<T>", s)
	}
	if strings.ContainsAny(s, "|&(){}[]<>, ") {
		return FfiTypeSpec{}, "EK8101", fmt.Errorf("non-ABI-safe type %q", s)
	}
	if _, _, ok := FfiScalarSizeAlign(s, 8); ok {
		if inStruct && s == "void" {
			return FfiTypeSpec{}, "EK8101", fmt.Errorf("void is not valid as a struct field")
		}
		return FfiTypeSpec{Kind: FfiTypeScalar, Name: s}, "", nil
	}
	if inStruct && enclosing != "" && s == enclosing {
		return FfiTypeSpec{}, "EK8102", fmt.Errorf("recursive @repr(\"C\") struct %q requires ptr<%s>", enclosing, s)
	}
	if knownStructs != nil {
		if _, ok := knownStructs[s]; ok {
			return FfiTypeSpec{Kind: FfiTypeStruct, Name: s}, "", nil
		}
	}
	return FfiTypeSpec{}, "EK8101", fmt.Errorf("non-ABI-safe type %q", s)
}

// ComputeFfiStructLayout computes exact C11/Rust/Zig/Go ABI layout for fields.
func ComputeFfiStructLayout(name string, fields []FfiFieldSpec, known map[string]FfiStructLayout, target FfiTarget) (FfiStructLayout, string, error) {
	ptrSize := target.PointerSize
	if ptrSize != 4 && ptrSize != 8 {
		ptrSize = 8
	}
	cursor := 0
	maxAlign := 1
	laidOut := make([]FfiFieldLayout, 0, len(fields))
	offsets := make(map[string]int, len(fields))

	for _, f := range fields {
		spec, code, err := ParseFfiType(f.Type, known, name, true)
		if err != nil {
			return FfiStructLayout{}, code, fmt.Errorf("field %s: %w", f.Name, err)
		}
		fSize, fAlign := ffiSpecSizeAlign(spec, known, ptrSize)
		fAlign = min(fAlign, max(ffiTargetMaxScalarAlign(target), ffiStructAlign(spec, known)))
		offset := FfiLayoutAlignUp(cursor, fAlign)
		offsets[f.Name] = offset
		laidOut = append(laidOut, FfiFieldLayout{
			Name:   f.Name,
			Type:   spec,
			Offset: offset,
			Size:   fSize,
			Align:  fAlign,
		})
		cursor = offset + fSize
		if fAlign > maxAlign {
			maxAlign = fAlign
		}
	}
	totalSize := 0
	if len(laidOut) > 0 {
		totalSize = FfiLayoutAlignUp(cursor, maxAlign)
	}
	return FfiStructLayout{
		Name:    name,
		Size:    totalSize,
		Align:   maxAlign,
		Fields:  laidOut,
		Offsets: offsets,
	}, "", nil
}

func ffiSpecSizeAlign(spec FfiTypeSpec, known map[string]FfiStructLayout, ptrSize int) (size, align int) {
	switch spec.Kind {
	case FfiTypeScalar:
		sz, al, _ := FfiScalarSizeAlign(spec.Name, ptrSize)
		return sz, al
	case FfiTypePtr:
		return ptrSize, ptrSize
	case FfiTypeSlice:
		return ptrSize * 2, ptrSize
	case FfiTypeStruct:
		st := known[spec.Name]
		return st.Size, st.Align
	default:
		return 0, 1
	}
}

// ffiTargetMaxScalarAlign returns the largest alignment the target C ABI
// gives a scalar inside a struct. The i386 System V ABI aligns 8-byte
// integers and doubles to 4 bytes; every other supported ABI, including
// 32-bit Windows and 32-bit ARM, aligns them to 8.
func ffiTargetMaxScalarAlign(target FfiTarget) int {
	if target.PointerSize != 4 || strings.Contains(target.Triple, "windows") {
		return 8
	}
	arch, _, _ := strings.Cut(target.Triple, "-")
	switch arch {
	case "i386", "i486", "i586", "i686", "x86":
		return 4
	}
	return 8
}

// ffiStructAlign returns the alignment of a nested struct field, which was
// already computed for the target, and 0 for every other kind.
func ffiStructAlign(spec FfiTypeSpec, known map[string]FfiStructLayout) int {
	if spec.Kind != FfiTypeStruct {
		return 0
	}
	return known[spec.Name].Align
}
