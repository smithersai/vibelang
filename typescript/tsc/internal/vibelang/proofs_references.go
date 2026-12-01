package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// References to theorems and spec functions (VIP-43, rule 4310).

// inProofUse reports whether node is in a proof block, a theorem or a spec
// function, where a spec function may be used.
func inProofUse(node *ast.Node) bool {
	for n := node.Parent; n != nil; n = n.Parent {
		if isProofBlock(n) || isSpecFunction(n) || isTheorem(n) {
			return true
		}
	}
	return false
}

// checkSpecReferences reports EK4310 at each reference to one of specs
// outside proof contexts and spec functions, and at every reference to one
// of theorems.
func checkSpecReferences(c *checker.Checker, file *ast.SourceFile, specs []*ast.Node, theorems []*ast.Node) {
	// symbols maps a spec function's symbol to false and a theorem's to true.
	symbols := map[*ast.Symbol]bool{}
	names := map[string]bool{}
	for i, fn := range slices.Concat(specs, theorems) {
		if symbol := c.GetSymbolOfDeclaration(fn); symbol != nil && fn.Name() != nil {
			symbols[symbol] = symbols[symbol] || i >= len(specs)
			names[fn.Name().Text()] = true
		}
	}
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsIdentifier(n) && names[n.Text()] && !(n.Parent != nil && n.Parent.Kind == ast.KindFunctionDeclaration && n.Parent.Name() == n) && isReferenceName(n) {
			symbol := c.GetSymbolAtLocation(n)
			if n.Parent != nil && n.Parent.Kind == ast.KindExportSpecifier {
				symbol = c.GetExportSpecifierLocalTargetSymbol(n.Parent)
			}
			if theorem, ok := symbols[symbol]; ok && symbol != nil {
				switch {
				case theorem:
					report(c, n, theoremReference, n.Text())
				case !inProofUse(n):
					report(c, n, EK4310, n.Text())
				}
			}
		}
		return n.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}
