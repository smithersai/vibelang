package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Rule 4313 for a trusted signature (VIP-43, Appendix F "Trusted
// functions"): every array, Map and Set type in it, at any depth, is
// readonly, so that TypeScript rejects an implementation that mutates its
// arguments. A type alias or interface the signature names is read through:
// type Items = number[] is as mutable as number[].

// mutableCollections are the standard library's collection types that a
// trusted function could change through its argument.
var mutableCollections = map[string]bool{"Array": true, "Map": true, "Set": true}

// trustedSignature checks fn, a trusted function a root reaches.
func (v *verifiedCode) trustedSignature(fn *ast.Node) {
	check := func(t *ast.Node) {
		if t != nil {
			v.trustedType(fn, t, nil /*through*/, false /*readonly*/, map[*ast.Node]bool{})
		}
	}
	for _, parameter := range fn.Parameters() {
		check(parameter.Type())
	}
	check(fn.Type())
}

// trustedType reports each mutable collection type under n. through is the
// type reference in fn's signature whose declaration holds n, or nil when n
// is written in the signature itself; a report is placed at through, in the
// signature. readonly is whether n is the operand of the readonly operator.
// seen holds the declarations already read, for a type that names itself.
func (v *verifiedCode) trustedType(fn *ast.Node, n *ast.Node, through *ast.Node, readonly bool, seen map[*ast.Node]bool) {
	mutable := false
	switch n.Kind {
	case ast.KindArrayType, ast.KindTupleType:
		mutable = !readonly
	case ast.KindTypeReference:
		name := n.AsTypeReferenceNode().TypeName
		symbol := v.c.GetSymbolAtLocation(name)
		if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
			symbol = v.c.SkipAlias(symbol)
		}
		if isStandardLibrarySymbol(v.c, symbol) {
			mutable = mutableCollections[symbol.Name()]
		} else if symbol != nil {
			at := through
			if at == nil {
				at = n
			}
			for _, d := range symbol.Declarations() {
				if (d.Kind == ast.KindTypeAliasDeclaration || d.Kind == ast.KindInterfaceDeclaration) && !seen[d] {
					seen[d] = true
					v.trustedDeclaration(fn, d, at, seen)
				}
			}
		}
	}
	if mutable {
		what := "The mutable collection type " + proofShortText(n)
		at := n
		if through != nil {
			what += ", which the type " + proofShortText(through) + " holds,"
			at = through
		}
		v.report(fn, at, EK4313, what+" in the signature of the trusted function "+fn.Name().Text()+", where a proof assumes no argument changes,")
	}
	under := n.Kind == ast.KindTypeOperator && n.AsTypeOperatorNode().Operator == ast.KindReadonlyKeyword
	n.ForEachChild(func(child *ast.Node) bool {
		v.trustedType(fn, child, through, under, seen)
		return false
	})
}

// trustedDeclaration reads d, a type alias or interface that the reference
// at, in fn's signature, names: the aliased type, or each member's type.
func (v *verifiedCode) trustedDeclaration(fn *ast.Node, d *ast.Node, at *ast.Node, seen map[*ast.Node]bool) {
	if d.Kind == ast.KindTypeAliasDeclaration {
		v.trustedType(fn, d.AsTypeAliasDeclaration().Type, at, false /*readonly*/, seen)
		return
	}
	for _, member := range d.Members() {
		if t := member.Type(); t != nil {
			v.trustedType(fn, t, at, false /*readonly*/, seen)
		}
	}
}
