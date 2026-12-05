package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// relocateMatchComparisons moves TypeScript's TS2367 for a comparison the
// parser wrote for a pattern to that pattern. The comparison spans its
// operands, and its left operand is the subject, so the error would stand at
// the match keyword and name no arm:
//
//	match (s) { when { status: "a" }: 1; when { status: "bb" }: 2; }
//	//                                                  ^^^^ TS2367 belongs here
//
// A written comparison keeps its position.
func relocateMatchComparisons(c *checker.Checker, file *ast.SourceFile, diagnostics []*ast.Diagnostic) []*ast.Diagnostic {
	isComparison := func(d *ast.Diagnostic) bool { return d.Source() == "" && d.Code() == 2367 }
	if !isVibeLangFile(file) || !slices.ContainsFunc(diagnostics, isComparison) {
		return diagnostics
	}
	patterns := map[core.TextRange]core.TextRange{}
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if at, ok := patternComparisonRange(file, node); ok {
			patterns[scanner.GetErrorRangeForNode(file, node)] = at
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	out := slices.Clone(diagnostics)
	for i, d := range out {
		if at, ok := patterns[d.Loc()]; ok && isComparison(d) {
			moved := d.Clone()
			moved.SetLocation(at)
			out[i] = moved
		}
	}
	return out
}

// patternComparisonRange returns the range of the pattern that node, a
// comparison the parser wrote for it, tests. Such a comparison has its
// operator at the pattern's whole range, which holds its right operand; a
// written operator stands between its operands.
func patternComparisonRange(file *ast.SourceFile, node *ast.Node) (core.TextRange, bool) {
	if !ast.IsBinaryExpression(node) {
		return core.TextRange{}, false
	}
	binary := node.AsBinaryExpression()
	at := binary.OperatorToken.Loc
	if at.Len() == 0 || binary.Right == nil || binary.Right.End() > at.End() || !at.ContainsInclusive(scanner.SkipTrivia(file.Text(), binary.Right.Pos())) {
		return core.TextRange{}, false
	}
	return at, true
}
