package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-81: the values the FFI forms lower to. Each function of a `foreign`
// block is a binding the runtime's `$foreign` builds, and a `@repr("C")
// schema` is the struct codec its `$reprC` builds:
//
//	export const add: (a: number, b: number) => number = $foreign("libm", "add", ["i32", "i32"], "i32", "pure")
//	export const Header = $reprC({ width: "u32" }, { size: 4, align: 4, offsets: { width: 0 } } as const)

// vibeForeignFn is one parsed `pure fn` or `effect fn` of a `foreign` block.
type vibeForeignFn struct {
	library string
	mode    string
	name    *ast.Node
	params  *ast.NodeList
	args    []vibeFfiParsedType
	ret     vibeFfiParsedType
	errType *ast.Node
}

// vibeFfiSpec is the Vibe ABI v1 name the runtime marshals a type by.
func vibeFfiSpec(ft vibeFfiParsedType) string {
	prefix := ""
	if ft.mutable {
		prefix = "mut "
	}
	switch ft.kind {
	case vibeFfiPtr:
		return prefix + "ptr<" + ft.inner + ">"
	case vibeFfiSlice:
		return prefix + "slice<" + ft.inner + ">"
	case vibeFfiScalar, vibeFfiStruct:
		return ft.name
	default:
		return "void"
	}
}

func (p *Parser) vibeFfiString(text string, anchor core.TextRange) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewStringLiteral(text, ast.TokenFlagsNone), anchor)
}

// vibeFfiRuntimeType references a type the runtime exports for these forms.
func (p *Parser) vibeFfiRuntimeType(name string, anchor core.TextRange) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangIntrinsic(name, anchor), nil), anchor)
}

// isVibeForeignErrorClass reports whether the type after `!` names one
// class, which the lowering can construct from `out_err`.
func isVibeForeignErrorClass(errType *ast.Node) bool {
	if errType == nil || errType.Kind != ast.KindTypeReference {
		return false
	}
	ref := errType.AsTypeReferenceNode()
	return ref.TypeName != nil && ast.IsIdentifier(ref.TypeName) && ref.TypeArguments == nil
}

// buildVibeForeignBinding writes `$foreign(library, name, [args], returns, mode, Error?)`.
func (p *Parser) buildVibeForeignBinding(fn vibeForeignFn, anchor core.TextRange) *ast.Node {
	specs := make([]*ast.Node, 0, len(fn.args))
	for _, arg := range fn.args {
		specs = append(specs, p.vibeFfiString(vibeFfiSpec(arg), anchor))
	}
	arguments := []*ast.Node{
		p.vibeFfiString(fn.library, anchor),
		p.vibeFfiString(fn.name.Text(), anchor),
		p.vibelangSynthesized(p.factory.NewArrayLiteralExpression(p.newNodeList(anchor, specs), false), anchor),
		p.vibeFfiString(vibeFfiSpec(fn.ret), anchor),
		p.vibeFfiString(fn.mode, anchor),
	}
	if fn.mode == "effect" && isVibeForeignErrorClass(fn.errType) {
		errName := fn.errType.AsTypeReferenceNode().TypeName
		arguments = append(arguments, p.mIdent(errName.Text(), errName.Loc))
	}
	return p.vibelangSynthesized(p.factory.NewCallExpression(p.vibelangIntrinsic("$foreign", anchor), nil, nil, p.newNodeList(anchor, arguments), ast.NodeFlagsNone), anchor)
}

// buildVibeFfiReprCCall writes `$reprC({ field: spec, ... }, layout)`. A
// field of another `@repr("C") schema` names that schema's codec.
func (p *Parser) buildVibeFfiReprCCall(fields []vibeFfiFieldOffset, layout *ast.Node, anchor core.TextRange) *ast.Node {
	props := make([]*ast.Node, 0, len(fields))
	for _, f := range fields {
		var spec *ast.Node
		if f.typ.kind == vibeFfiStruct {
			spec = p.mIdent(f.typ.name, f.loc)
		} else {
			spec = p.vibeFfiString(vibeFfiSpec(f.typ), anchor)
		}
		props = append(props, p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent(f.name, anchor), nil, nil, spec), anchor))
	}
	spec := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), false), anchor)
	return p.vibelangSynthesized(p.factory.NewCallExpression(p.vibelangIntrinsic("$reprC", anchor), nil, nil, p.newNodeList(anchor, []*ast.Node{spec, layout}), ast.NodeFlagsNone), anchor)
}
