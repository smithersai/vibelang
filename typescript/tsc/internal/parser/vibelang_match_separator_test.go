package parser_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// An arm with no separator has no token for EK0701 to stand on. The
// $patternError(701) statement must still be made of nodes that are not
// empty, since an empty synthesized node is a missing node and prints as
// nothing (`();`), and the error stays the empty range after the arm.
func TestVibeLangMatchMissingSeparatorIsNotAnEmptyNode(t *testing.T) {
	for _, row := range []struct {
		name, source string
		pos, end     int
	}{
		{"new-line", "const r = match (x) {\n  when 1: 1\n  default: 0;\n}", 33, 33},
		{"last-arm", "const r = match (x) { when 1: 1 }", 31, 31},
		{"comma", "const r = match (x) { when 1: 1, default: 0; }", 31, 32},
	} {
		t.Run(row.name, func(t *testing.T) {
			file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: "/test.vibe", PathKey: "/test.vibe"}, row.source, core.ScriptKindTS)
			found := 0
			var visit func(*ast.Node) bool
			visit = func(node *ast.Node) bool {
				if ast.IsCallExpression(node) && ast.IsIdentifier(node.Expression()) && node.Expression().Text() == "$patternError" {
					found++
					for _, part := range append([]*ast.Node{node, node.Expression()}, node.Arguments()...) {
						if part.Loc.Len() == 0 {
							t.Errorf("a node of the statement is empty at %d: it prints as nothing", part.Pos())
						}
					}
					if at := parser.VibeLangMatchSeparatorRange(node); at.Pos() != row.pos || at.End() != row.end {
						t.Errorf("EK0701 at [%d,%d), want [%d,%d)", at.Pos(), at.End(), row.pos, row.end)
					}
				}
				return node.ForEachChild(visit)
			}
			file.AsNode().ForEachChild(visit)
			if found != 1 {
				t.Fatalf("%d $patternError calls, want 1", found)
			}
		})
	}
}
