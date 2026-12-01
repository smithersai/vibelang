package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Only value-producing branches can pass a literal to an enclosing call.
// Conditions, logical-and left operands and comma left operands do not.
func callbackValueParent(node *ast.Node) *ast.Node {
	parent := node.Parent
	if parent == nil {
		return nil
	}
	if ast.IsParenthesizedExpression(parent) {
		return parent
	}
	if ast.IsConditionalExpression(parent) {
		value := parent.AsConditionalExpression()
		if value.WhenTrue == node || value.WhenFalse == node {
			return parent
		}
	}
	if ast.IsBinaryExpression(parent) {
		value := parent.AsBinaryExpression()
		switch value.OperatorToken.Kind {
		case ast.KindBarBarToken, ast.KindQuestionQuestionToken:
			return parent
		case ast.KindAmpersandAmpersandToken, ast.KindCommaToken:
			if value.Right == node {
				return parent
			}
		}
	}
	return nil
}

func inlineCallbackLiterals(node *ast.Node) []*ast.Node {
	node = ast.SkipParentheses(node)
	if node == nil {
		return nil
	}
	if ast.IsFunctionExpressionOrArrowFunction(node) {
		return []*ast.Node{node}
	}
	if ast.IsConditionalExpression(node) {
		value := node.AsConditionalExpression()
		return append(inlineCallbackLiterals(value.WhenTrue), inlineCallbackLiterals(value.WhenFalse)...)
	}
	if ast.IsBinaryExpression(node) {
		value := node.AsBinaryExpression()
		switch value.OperatorToken.Kind {
		case ast.KindBarBarToken, ast.KindQuestionQuestionToken:
			return append(inlineCallbackLiterals(value.Left), inlineCallbackLiterals(value.Right)...)
		case ast.KindAmpersandAmpersandToken, ast.KindCommaToken:
			return inlineCallbackLiterals(value.Right)
		}
	}
	return nil
}

// isIntrinsicPromiseTry recognizes a signature of the native Promise.try: a
// try method of the global PromiseConstructor, which the standard library
// declares and a declaration file such as bun-types may merge into. Its
// callback, like the executor, runs at once and rejects the Promise with what
// it throws (ECMA-262 Promise.try). A user method named try gets nothing.
func isIntrinsicPromiseTry(c *checker.Checker, decl *ast.Node) bool {
	if decl == nil || decl.Kind != ast.KindMethodSignature || declarationName(decl) != "try" {
		return false
	}
	owner := decl.Parent
	if owner == nil || owner.Kind != ast.KindInterfaceDeclaration || declarationName(owner) != "PromiseConstructor" {
		return false
	}
	file := ast.GetSourceFileOfNode(owner)
	if file == nil || !file.IsDeclarationFile || ast.IsExternalModule(file) && !isGlobalAugmentation(owner) {
		return false
	}
	return isGlobal(c, c.GetSymbolAtLocation(owner.Name()))
}
