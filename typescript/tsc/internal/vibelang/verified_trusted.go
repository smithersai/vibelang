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
		v.trustedReference(fn, n, typeNameLeaf(n.AsTypeReferenceNode().TypeName), through, seen)
	}
	if mutable {
		v.mutableCollection(fn, n, through)
	}
	under := n.Kind == ast.KindTypeOperator && n.AsTypeOperatorNode().Operator == ast.KindReadonlyKeyword
	n.ForEachChild(func(child *ast.Node) bool {
		v.trustedType(fn, child, through, under, seen)
		return false
	})
}

// trustedReference checks n, a type reference or an interface's extends
// clause element whose name is name: the standard library's Array, Map or
// Set is mutable, and an alias or interface of the program is read through.
func (v *verifiedCode) trustedReference(fn *ast.Node, n *ast.Node, name *ast.Node, through *ast.Node, seen map[*ast.Node]bool) {
	symbol := v.c.GetSymbolAtLocation(name)
	if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = v.c.SkipAlias(symbol)
	}
	if symbol == nil {
		return
	}
	if isStandardLibrarySymbol(v.c, symbol) {
		if mutableCollections[symbol.Name()] {
			v.mutableCollection(fn, n, through)
		}
		return
	}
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

// mutableCollection reports n, a mutable collection type that fn's
// signature writes or, through the reference through, holds.
func (v *verifiedCode) mutableCollection(fn *ast.Node, n *ast.Node, through *ast.Node) {
	what := "The mutable collection type " + proofShortText(n)
	at := n
	if through != nil {
		what += ", which the type " + proofShortText(through) + " holds,"
		at = through
	}
	v.report(fn, at, EK4313, what+" in the signature of the trusted function "+fn.Name().Text()+", where a proof assumes no argument changes,")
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
	// The members an interface inherits are its members too: interface Box
	// extends Base {} holds Base's mutable array, and interface Items
	// extends Array<number> {} is one.
	for _, base := range ast.GetExtendsHeritageClauseElements(d) {
		if base.Kind != ast.KindExpressionWithTypeArguments {
			v.trustedType(fn, base, at, false /*readonly*/, seen)
			continue
		}
		v.trustedReference(fn, base, base.Expression(), at, seen)
		for _, argument := range base.TypeArguments() {
			v.trustedType(fn, argument, at, false /*readonly*/, seen)
		}
	}
}
