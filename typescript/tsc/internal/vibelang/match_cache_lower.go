package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// Add native cleanup only after visiting source Effect syntax. Failed yields
// leave these native finally blocks suspended, as Effect.gen requires.
// Property-only flat caches planned by matchCachePlan emit stack-local scalars
// (or nothing for single-use keys) and need no try/catch/finally cleanup.
func (tx *lowering) visitMatchCacheBlock(node *ast.Node, names []*ast.Node) *ast.Node {
	f := tx.Factory()
	var keptNames []*ast.Node
	inlinedDecls := map[*ast.Node]*ast.Node{}
	for _, name := range names {
		if ic := tx.plan.matchCachePlan.inlined[name.Text()]; ic != nil && ic.block == node {
			inlinedDecls[ic.decl] = tx.prepareInlineCacheLocals(name.Text(), ic)
			continue
		}
		keptNames = append(keptNames, name)
	}
	var declarations, body []*ast.Node
	for _, statement := range node.Statements() {
		if localDecl, ok := inlinedDecls[statement]; ok {
			if localDecl != nil {
				declarations = append(declarations, localDecl)
			}
			continue
		}
		value := tx.visit(statement)
		// Lowering erases checked no-match assertions and TypeScript-only
		// declarations. An executable statement list cannot retain nil entries.
		if value == nil {
			continue
		}
		if parser.VibeLangMatchCacheDeclaration(statement) != nil {
			declarations = append(declarations, value)
		} else {
			body = append(body, value)
		}
	}
	for i := len(keptNames) - 1; i >= 0; i-- {
		name := keptNames[i]
		method := func(word string, args ...*ast.Node) *ast.Node {
			member := f.NewPropertyAccessExpression(name, nil, f.NewIdentifier(word), ast.NodeFlagsNone)
			return tx.generated(f.NewExpressionStatement(f.NewCallExpression(member, nil, nil, f.NewNodeList(args), ast.NodeFlagsNone)))
		}
		thrown := f.NewUniqueName("matchError")
		handler := f.NewCatchClause(f.NewVariableDeclaration(thrown, nil, nil, nil), f.NewBlock(f.NewNodeList([]*ast.Node{method("threw", thrown), tx.generated(f.NewThrowStatement(thrown))}), true))
		// Cleanup has no authored statement. Reset the map at the native catch
		// and try headers as well as its calls, while retaining maps on the
		// source statements nested in the protected body.
		tx.generated(handler)
		finish := f.NewBlock(f.NewNodeList([]*ast.Node{method("finish")}), true)
		body = []*ast.Node{tx.generated(f.NewTryStatement(f.NewBlock(f.NewNodeList(body), true), handler, finish))}
	}
	return f.UpdateBlock(node.AsBlock(), f.NewNodeList(append(declarations, body...)), node.AsBlock().MultiLine)
}

// The checker must retain assignment flow through the condition's && chain.
// Add the false-path cleanup only to native output, after visiting Effect
// syntax, so the expression stays in its original activation.
func (tx *lowering) visitMatchCacheCondition(node, name *ast.Node) *ast.Node {
	f := tx.Factory()
	value := tx.Visitor().VisitEachChild(node)
	member := f.NewPropertyAccessExpression(name, nil, f.NewIdentifier("finish"), ast.NodeFlagsNone)
	finish := f.NewCallExpression(member, nil, nil, f.NewNodeList(nil), ast.NodeFlagsNone)
	miss := f.NewParenthesizedExpression(f.NewBinaryExpression(nil, finish, nil, f.NewToken(ast.KindCommaToken), f.NewKeywordExpression(ast.KindFalseKeyword)))
	result := f.NewParenthesizedExpression(f.NewBinaryExpression(nil, value, nil, f.NewToken(ast.KindBarBarToken), miss))
	tx.EmitContext().SetOriginal(result, node)
	result.Loc = node.Loc
	return result
}
