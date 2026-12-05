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

// isIntrinsicPromiseTry recognizes a call of the native Promise.try: the try
// method of the global Promise value, whose signature is a try of the global
// PromiseConstructor, which the standard library declares and a declaration
// file such as bun-types may merge into, and returns a Promise. Its callback,
// like the executor, runs at once and rejects the Promise with what it throws
// (ECMA-262 Promise.try). A value only typed as PromiseConstructor, such as
// one of type Pick<PromiseConstructor, "try">, may run the callback before any
// Promise exists, and a user method named try gets nothing.
func isIntrinsicPromiseTry(c *checker.Checker, call *ast.Node, signature *checker.Signature) bool {
	if !ast.IsCallExpression(call) || !isGlobalPromiseValue(c, promiseTryReceiver(call)) {
		return false
	}
	decl := signature.Declaration()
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
	return isGlobal(c, c.GetSymbolAtLocation(owner.Name())) && isGlobalPromiseType(c, c.GetReturnTypeOfSignature(signature))
}

// promiseTryReceiver returns the object of call's try member access, such as
// Promise in Promise.try(fn) or Promise["try"](fn), or nil.
func promiseTryReceiver(call *ast.Node) *ast.Node {
	callee := ast.SkipParentheses(call.Expression())
	switch {
	case ast.IsPropertyAccessExpression(callee) && callee.Name().Text() == "try":
		return ast.SkipParentheses(callee.Expression())
	case ast.IsElementAccessExpression(callee):
		argument := callee.AsElementAccessExpression().ArgumentExpression
		if ast.IsStringLiteral(argument) && argument.Text() == "try" {
			return ast.SkipParentheses(callee.Expression())
		}
	}
	return nil
}

// isGlobalPromiseValue reports whether receiver is written as Promise or
// globalThis.Promise and names the global Promise value the standard library
// declares. A value only typed as the global object, such as a parameter of
// type typeof globalThis, may carry any Promise, so host.Promise is not it.
func isGlobalPromiseValue(c *checker.Checker, receiver *ast.Node) bool {
	if receiver == nil {
		return false
	}
	switch {
	case ast.IsIdentifier(receiver):
	case ast.IsPropertyAccessExpression(receiver) && ast.IsIdentifier(receiver.Name()) &&
		hostGlobal(c, receiver.Expression()) == "globalThis":
	default:
		return false
	}
	symbol := c.GetSymbolAtLocation(receiver)
	return symbol != nil && symbol.Name() == "Promise" && symbol.Flags()&ast.SymbolFlagsVariable != 0 && isGlobal(c, symbol)
}

// isGlobalPromiseType reports whether value is the global Promise type.
func isGlobalPromiseType(c *checker.Checker, value *checker.Type) bool {
	symbol := value.Symbol()
	return symbol != nil && symbol.Name() == "Promise" && isGlobal(c, symbol)
}
