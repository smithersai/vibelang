package parser

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// VIP-81 ABI type parsing, C11 struct layout calculation, and EK8101/EK8102 checks.

type vibeFfiTypeKind uint8

const (
	vibeFfiInvalid vibeFfiTypeKind = iota
	vibeFfiScalar
	vibeFfiPtr
	vibeFfiSlice
	vibeFfiStruct
)

type vibeFfiParsedType struct {
	kind    vibeFfiTypeKind
	name    string
	inner   string
	mutable bool
	size    int
	align   int
	loc     core.TextRange
	badCode int32
	badMsg  string
}

type vibeFfiSchemaInfo struct {
	size  int
	align int
}

type vibeFfiFieldOffset struct {
	name   string
	offset int
	typ    vibeFfiParsedType
	loc    core.TextRange
}

func (p *Parser) reportVibeFfiError(loc core.TextRange, code int32, message string) {
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, loc, "EK", diagnostics.CategoryError, code, message))
}

func vibeFfiAlignUp(offset, align int) int {
	if align <= 1 {
		return offset
	}
	rem := offset % align
	if rem == 0 {
		return offset
	}
	return offset + (align - rem)
}

func vibeFfiScalarSizeAlign(name string) (size, align int, ok bool) {
	switch name {
	case "void":
		return 0, 1, true
	case "bool", "i8", "u8":
		return 1, 1, true
	case "i16", "u16":
		return 2, 2, true
	case "i32", "u32", "f32":
		return 4, 4, true
	case "i64", "u64", "f64", "isize", "usize", "cstring":
		return 8, 8, true
	default:
		return 0, 0, false
	}
}

func (p *Parser) parseVibeFfiType(enclosingSchema string, inStruct bool) vibeFfiParsedType {
	start := p.nodePos()
	mutable := false
	if p.token == ast.KindIdentifier && p.scanner.TokenText() == "mut" {
		mutable = true
		p.nextToken()
	}
	if p.token == ast.KindIdentifier {
		word := p.scanner.TokenText()
		if word == "ptr" || word == "slice" {
			return p.parseVibeFfiPtrOrSlice(start, word, mutable)
		}
	}
	if mutable {
		loc := core.NewTextRange(start, p.nodePos())
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8101,
			badMsg:  "`mut` in an FFI signature may only qualify `ptr<T>` or `slice<T>` (EK8101).",
		}
	}
	return p.parseVibeFfiNominalType(start, enclosingSchema, inStruct)
}

func (p *Parser) parseVibeFfiPtrOrSlice(start int, word string, mutable bool) vibeFfiParsedType {
	p.nextToken()
	inner := "void"
	if p.token == ast.KindLessThanToken {
		p.nextToken()
		inner = p.parseVibeFfiTypeArgText()
		p.parseExpected(ast.KindGreaterThanToken)
	}
	loc := core.NewTextRange(start, p.nodePos())
	if word == "ptr" {
		return vibeFfiParsedType{kind: vibeFfiPtr, name: "ptr", inner: inner, mutable: mutable, size: 8, align: 8, loc: loc}
	}
	if !vibeFfiValidSliceElement(inner) {
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8101,
			badMsg:  fmt.Sprintf("Non-ABI-safe slice element type `%s` in FFI signature: a slice element is one of u8, i8, u16, i16, u32, i32, u64, i64, usize, isize, f32, f64 (EK8101).", inner),
		}
	}
	return vibeFfiParsedType{kind: vibeFfiSlice, name: "slice", inner: inner, mutable: mutable, size: 16, align: 8, loc: loc}
}

func (p *Parser) parseVibeFfiTypeArgText() string {
	start := p.nodePos()
	depth := 0
	for p.token != ast.KindEndOfFile {
		if p.token == ast.KindGreaterThanToken && depth == 0 {
			break
		}
		if p.token == ast.KindLessThanToken {
			depth++
		} else if p.token == ast.KindGreaterThanToken {
			depth--
		}
		p.nextToken()
	}
	return strings.TrimSpace(p.sourceText[start:p.nodePos()])
}

// vibeFfiSliceArray names the typed array a `slice<elem>` parameter takes
// under target. A slice crosses as (pointer, element count), so its argument
// must be a view whose elements are as wide as elem is in C: any other view
// would count the wrong unit, or hand native code each element in halves.
// `usize` and `isize` are as wide as the target's pointer, so their view
// follows it. An element with no typed array (`bool`, `cstring`, a struct)
// has no slice.
func vibeFfiSliceArray(elem string, target VibeFfiTarget) string {
	switch elem {
	case "u8":
		return "Uint8Array"
	case "i8":
		return "Int8Array"
	case "u16":
		return "Uint16Array"
	case "i16":
		return "Int16Array"
	case "u32":
		return "Uint32Array"
	case "i32":
		return "Int32Array"
	case "f32":
		return "Float32Array"
	case "f64":
		return "Float64Array"
	case "u64":
		return "BigUint64Array"
	case "i64":
		return "BigInt64Array"
	case "usize":
		if target.PointerSize == 4 {
			return "Uint32Array"
		}
		return "BigUint64Array"
	case "isize":
		if target.PointerSize == 4 {
			return "Int32Array"
		}
		return "BigInt64Array"
	default:
		return ""
	}
}

func vibeFfiValidSliceElement(elem string) bool {
	return vibeFfiSliceArray(elem, VibeFfiCompilerTarget) != ""
}

func (p *Parser) parseVibeFfiNominalType(start int, enclosingSchema string, inStruct bool) vibeFfiParsedType {
	if p.token == ast.KindVoidKeyword {
		p.nextToken()
		loc := core.NewTextRange(start, p.nodePos())
		if inStruct {
			return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "`void` is not valid as a @repr(\"C\") schema field type (EK8101)."}
		}
		return vibeFfiParsedType{kind: vibeFfiScalar, name: "void", size: 0, align: 1, loc: loc}
	}
	if p.token == ast.KindIdentifier && p.vibeFfiIsSimpleNominal() {
		name := p.scanner.TokenText()
		p.nextToken()
		return p.classifyVibeFfiSimpleName(name, core.NewTextRange(start, p.nodePos()), enclosingSchema, inStruct)
	}
	t := p.parseType()
	loc := core.NewTextRange(start, p.nodePos())
	if t == nil {
		return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "Expected an ABI-safe FFI type (EK8101)."}
	}
	if t.Kind == ast.KindVoidKeyword {
		if inStruct {
			return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "`void` is not valid as a @repr(\"C\") schema field type (EK8101)."}
		}
		return vibeFfiParsedType{kind: vibeFfiScalar, name: "void", size: 0, align: 1, loc: loc}
	}
	if inStruct && (t.Kind == ast.KindArrayType || t.Kind == ast.KindStringKeyword) {
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8102,
			badMsg:  "@repr(\"C\") schema cannot contain dynamically-sized field without `ptr<T>` or `slice<T>` (EK8102).",
		}
	}
	if t.Kind == ast.KindTypeReference {
		return p.classifyVibeFfiTypeRef(t, loc, enclosingSchema, inStruct)
	}
	return vibeFfiParsedType{
		kind:    vibeFfiInvalid,
		loc:     loc,
		badCode: 8101,
		badMsg:  "Non-ABI-safe type in FFI signature or @repr(\"C\") schema; use Vibe ABI v1 scalars, `ptr<T>`, `slice<T>`, or `@repr(\"C\") schema` (EK8101).",
	}
}

func (p *Parser) classifyVibeFfiTypeRef(t *ast.Node, loc core.TextRange, enclosingSchema string, inStruct bool) vibeFfiParsedType {
	ref := t.AsTypeReferenceNode()
	if ref == nil || ref.TypeName == nil || !ast.IsIdentifier(ref.TypeName) {
		return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "Non-ABI-safe qualified type in FFI declaration (EK8101)."}
	}
	name := ref.TypeName.Text()
	if inStruct && (name == "Array" || name == "ReadonlyArray") {
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8102,
			badMsg:  fmt.Sprintf("@repr(\"C\") schema field `%s` is dynamically sized; wrap in `slice<T>` or `ptr<T>` (EK8102).", name),
		}
	}
	if ref.TypeArguments != nil && len(ref.TypeArguments.Nodes) > 0 {
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8101,
			badMsg:  fmt.Sprintf("Non-ABI-safe generic type `%s<...>` in FFI declaration (EK8101).", name),
		}
	}
	if size, align, ok := vibeFfiScalarSizeAlign(name); ok {
		if inStruct && name == "void" {
			return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "`void` is not a valid @repr(\"C\") field type (EK8101)."}
		}
		return vibeFfiParsedType{kind: vibeFfiScalar, name: name, size: size, align: align, loc: loc}
	}
	if inStruct && name == enclosingSchema {
		return vibeFfiParsedType{
			kind:    vibeFfiInvalid,
			loc:     loc,
			badCode: 8102,
			badMsg:  fmt.Sprintf("@repr(\"C\") schema `%s` cannot contain recursive field `%s` directly; use `ptr<%s>` (EK8102).", enclosingSchema, name, name),
		}
	}
	if info, ok := p.vibelangFfiSchemas[name]; ok {
		return vibeFfiParsedType{kind: vibeFfiStruct, name: name, size: info.size, align: info.align, loc: loc}
	}
	return vibeFfiParsedType{
		kind:    vibeFfiInvalid,
		loc:     loc,
		badCode: 8101,
		badMsg:  fmt.Sprintf("Non-ABI-safe type `%s` in FFI signature or @repr(\"C\") schema (EK8101).", name),
	}
}

func (p *Parser) lowerVibeFfiTypeNode(ft vibeFfiParsedType, anchor core.TextRange) *ast.Node {
	switch ft.kind {
	case vibeFfiScalar:
		return p.lowerVibeFfiScalarType(ft.name, anchor)
	case vibeFfiStruct:
		return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent(ft.name, anchor), nil), anchor)
	case vibeFfiPtr:
		return p.lowerVibeFfiPtrType(ft.mutable, anchor)
	case vibeFfiSlice:
		return p.lowerVibeFfiSliceType(ft.mutable, ft.inner, anchor)
	default:
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindUnknownKeyword), anchor)
	}
}

func (p *Parser) lowerVibeFfiScalarType(name string, anchor core.TextRange) *ast.Node {
	switch name {
	case "void":
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindVoidKeyword), anchor)
	case "bool":
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindBooleanKeyword), anchor)
	case "i64", "u64", "isize", "usize":
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindBigIntKeyword), anchor)
	case "cstring":
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindStringKeyword), anchor)
	default:
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindNumberKeyword), anchor)
	}
}

// lowerVibeFfiSliceType writes the parameter type of a `slice<elem>`: the
// typed array of elem, `Uint32Array | Readonly<Uint32Array>` for
// `slice<u32>`, and the array with the mutable brand for `mut slice<u32>`.
func (p *Parser) lowerVibeFfiSliceType(mutable bool, elem string, anchor core.TextRange) *ast.Node {
	name := vibeFfiSliceArray(elem, VibeFfiCompilerTarget)
	if name == "" {
		name = "Uint8Array"
	}
	array := func() *ast.Node {
		return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent(name, anchor), nil), anchor)
	}
	if !mutable {
		ro := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("Readonly", anchor), p.newNodeList(anchor, []*ast.Node{array()})), anchor)
		return p.vibelangSynthesized(p.factory.NewUnionTypeNode(p.newNodeList(anchor, []*ast.Node{array(), ro})), anchor)
	}
	brand := p.vibeFfiMutBrandType("__vibeFfiMutSlice", anchor)
	return p.vibelangSynthesized(p.factory.NewIntersectionTypeNode(p.newNodeList(anchor, []*ast.Node{array(), brand})), anchor)
}

// lowerVibeFfiFieldTypeNode writes the type a `@repr("C") schema` field has
// in a value its codec reads and writes. A struct stores an address, so a
// pointer or C string field is a `bigint` and a slice field is its
// `{ ptr, len }` pair, where a parameter of the same type takes a buffer.
func (p *Parser) lowerVibeFfiFieldTypeNode(ft vibeFfiParsedType, anchor core.TextRange) *ast.Node {
	bigint := func() *ast.Node {
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindBigIntKeyword), anchor)
	}
	switch {
	case ft.kind == vibeFfiPtr, ft.kind == vibeFfiScalar && ft.name == "cstring":
		return bigint()
	case ft.kind == vibeFfiSlice:
		member := func(name string) *ast.Node {
			readonly := p.newModifierList(anchor, []*ast.Node{p.vibelangSynthesized(p.factory.NewModifier(ast.KindReadonlyKeyword), anchor)})
			return p.vibelangSynthesized(p.factory.NewPropertySignatureDeclaration(readonly, p.mIdent(name, anchor), nil, bigint(), nil), anchor)
		}
		return p.vibelangSynthesized(p.factory.NewTypeLiteralNode(p.newNodeList(anchor, []*ast.Node{member("ptr"), member("len")})), anchor)
	default:
		return p.lowerVibeFfiTypeNode(ft, anchor)
	}
}

func (p *Parser) lowerVibeFfiPtrType(mutable bool, anchor core.TextRange) *ast.Node {
	num := p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindNumberKeyword), anchor)
	u8 := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("Uint8Array", anchor), nil), anchor)
	if !mutable {
		ro := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("Readonly", anchor), p.newNodeList(anchor, []*ast.Node{u8})), anchor)
		u8b := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("Uint8Array", anchor), nil), anchor)
		nullT := p.vibelangSynthesized(p.factory.NewLiteralTypeNode(p.vibelangSynthesized(p.factory.NewToken(ast.KindNullKeyword), anchor)), anchor)
		return p.vibelangSynthesized(p.factory.NewUnionTypeNode(p.newNodeList(anchor, []*ast.Node{num, u8b, ro, nullT})), anchor)
	}
	brand := p.vibeFfiMutBrandType("__vibeFfiMutPtr", anchor)
	mutBuf := p.vibelangSynthesized(p.factory.NewIntersectionTypeNode(p.newNodeList(anchor, []*ast.Node{u8, brand})), anchor)
	return p.vibelangSynthesized(p.factory.NewUnionTypeNode(p.newNodeList(anchor, []*ast.Node{num, mutBuf})), anchor)
}

func (p *Parser) vibeFfiMutBrandType(propName string, anchor core.TextRange) *ast.Node {
	roMod := p.vibelangSynthesized(p.factory.NewModifier(ast.KindReadonlyKeyword), anchor)
	mods := p.newModifierList(anchor, []*ast.Node{roMod})
	qTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindQuestionToken), anchor)
	trueLit := p.vibelangSynthesized(p.factory.NewLiteralTypeNode(p.vibelangSynthesized(p.factory.NewToken(ast.KindTrueKeyword), anchor)), anchor)
	prop := p.vibelangSynthesized(p.factory.NewPropertySignatureDeclaration(mods, p.mIdent(propName, anchor), qTok, trueLit, nil), anchor)
	return p.vibelangSynthesized(p.factory.NewTypeLiteralNode(p.newNodeList(anchor, []*ast.Node{prop})), anchor)
}

func (p *Parser) vibeFfiNumericLit(n int, anchor core.TextRange) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewNumericLiteral(strconv.Itoa(n), ast.TokenFlagsNone), anchor)
}

func (p *Parser) vibeFfiIsSimpleNominal() bool {
	return p.lookAhead(func(p *Parser) bool {
		p.nextToken()
		switch p.token {
		case ast.KindBarToken, ast.KindAmpersandToken, ast.KindOpenBracketToken, ast.KindLessThanToken, ast.KindDotToken:
			return false
		default:
			return true
		}
	})
}

func (p *Parser) classifyVibeFfiSimpleName(name string, loc core.TextRange, enclosingSchema string, inStruct bool) vibeFfiParsedType {
	if size, align, ok := vibeFfiScalarSizeAlign(name); ok {
		if inStruct && name == "void" {
			return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: "`void` is not a valid @repr(\"C\") field type (EK8101)."}
		}
		return vibeFfiParsedType{kind: vibeFfiScalar, name: name, size: size, align: align, loc: loc}
	}
	if inStruct && name == enclosingSchema {
		return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8102, badMsg: fmt.Sprintf("@repr(\"C\") schema `%s` cannot contain recursive field `%s` directly; use `ptr<%s>` (EK8102).", enclosingSchema, name, name)}
	}
	if info, ok := p.vibelangFfiSchemas[name]; ok {
		return vibeFfiParsedType{kind: vibeFfiStruct, name: name, size: info.size, align: info.align, loc: loc}
	}
	return vibeFfiParsedType{kind: vibeFfiInvalid, loc: loc, badCode: 8101, badMsg: fmt.Sprintf("Non-ABI-safe type `%s` in FFI signature or @repr(\"C\") schema (EK8101).", name)}
}
