package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Rule 4313, mutation (VIP-43, Appendix F "The verified subset"): verified
// code changes no element, property or collection. An assignment, ++, -- or
// delete whose target is an element or property access is one, whether the
// target is the whole left operand, a leaf of a destructuring pattern or the
// variable of a for … of or for … in loop; so is a call of a standard-library
// method that changes its receiver, written xs.push(1) or xs["push"](1).

// arrayMutators are the standard-library array methods that change their
// receiver, and collectionMutators those of Map and Set.
var (
	arrayMutators      = map[string]bool{"push": true, "pop": true, "shift": true, "unshift": true, "splice": true, "sort": true, "reverse": true, "fill": true, "copyWithin": true}
	collectionMutators = map[string]bool{"set": true, "add": true, "delete": true, "clear": true}
)

const (
	assignsShared = "An assignment to an element or a property, which changes a value another name may share,"
	updatesShared = "An update of an element or a property, which changes a value another name may share,"
)

// mutation reports n, a node of the reached function declaration, when it
// changes an element, a property or a collection.
func (v *verifiedCode) mutation(declaration *ast.Node, n *ast.Node) {
	switch n.Kind {
	case ast.KindBinaryExpression:
		binary := n.AsBinaryExpression()
		if !ast.IsAssignmentOperator(binary.OperatorToken.Kind) {
			return
		}
		if isElementOrProperty(binary.Left) {
			v.report(declaration, n, EK4313, assignsShared)
			return
		}
		v.assignedLeaves(declaration, binary.Left)
	case ast.KindForOfStatement, ast.KindForInStatement:
		if initializer := n.Initializer(); initializer != nil && initializer.Kind != ast.KindVariableDeclarationList {
			v.assignedLeaves(declaration, initializer)
		}
	case ast.KindPrefixUnaryExpression:
		if isProofUpdateExpression(n) && isElementOrProperty(n.AsPrefixUnaryExpression().Operand) {
			v.report(declaration, n, EK4313, updatesShared)
		}
	case ast.KindPostfixUnaryExpression:
		if isProofUpdateExpression(n) && isElementOrProperty(n.AsPostfixUnaryExpression().Operand) {
			v.report(declaration, n, EK4313, updatesShared)
		}
	case ast.KindDeleteExpression:
		v.report(declaration, n, EK4313, "The operator delete")
	case ast.KindCallExpression:
		if what := mutatorCall(v.c, n); what != "" {
			v.report(declaration, n, EK4313, what)
		}
	}
}

// isElementOrProperty reports whether target is an element or property
// access.
func isElementOrProperty(target *ast.Node) bool {
	target = ast.SkipParentheses(target)
	return ast.IsPropertyAccessExpression(target) || ast.IsElementAccessExpression(target)
}

// assignedLeaves reports each leaf of target, an assignment target, that is
// an element or property access: xs[0] in [xs[0]] = ys, and box.value in
// ({ a: [box.value = 1] } = source).
func (v *verifiedCode) assignedLeaves(declaration *ast.Node, target *ast.Node) {
	target = ast.SkipParentheses(target)
	switch target.Kind {
	case ast.KindPropertyAccessExpression, ast.KindElementAccessExpression:
		v.report(declaration, target, EK4313, assignsShared)
	case ast.KindArrayLiteralExpression:
		for _, element := range target.Elements() {
			v.assignedLeaves(declaration, element)
		}
	case ast.KindObjectLiteralExpression:
		for _, property := range target.Properties() {
			switch property.Kind {
			case ast.KindPropertyAssignment:
				v.assignedLeaves(declaration, property.Initializer())
			case ast.KindSpreadAssignment:
				v.assignedLeaves(declaration, property.Expression())
			}
		}
	case ast.KindSpreadElement:
		v.assignedLeaves(declaration, target.Expression())
	case ast.KindBinaryExpression:
		// A leaf with a default: [xs[0] = 1] = ys.
		if binary := target.AsBinaryExpression(); binary.OperatorToken.Kind == ast.KindEqualsToken {
			v.assignedLeaves(declaration, binary.Left)
		}
	}
}

// calledMethods returns the receiver of call and the names of the methods
// it may call when its callee is receiver.name or receiver[key], with the
// node that names them. A key is a string literal or has a string literal
// type or a union of them: xs[first ? "pop" : "shift"]() may call either.
func calledMethods(c *checker.Checker, call *ast.Node) (*ast.Node, []string, *ast.Node) {
	callee := ast.SkipParentheses(call.Expression())
	switch {
	case ast.IsPropertyAccessExpression(callee) && ast.IsIdentifier(callee.Name()):
		return callee.Expression(), []string{callee.Name().Text()}, callee.Name()
	case ast.IsElementAccessExpression(callee):
		key := ast.SkipParentheses(callee.AsElementAccessExpression().ArgumentExpression)
		if ast.IsStringLiteralLike(key) {
			return callee.Expression(), []string{key.Text()}, key
		}
		if names := stringLiteralMembers(c.GetTypeAtLocation(key)); len(names) > 0 {
			return callee.Expression(), names, key
		}
	}
	return nil, nil, nil
}

// stringLiteralMembers returns the strings of t, a string literal type, or
// of each string literal member of t, a union.
func stringLiteralMembers(t *checker.Type) []string {
	switch {
	case t == nil:
		return nil
	case t.Flags()&checker.TypeFlagsUnion != 0:
		var names []string
		for _, member := range t.Types() {
			names = append(names, stringLiteralMembers(member)...)
		}
		return names
	case t.Flags()&checker.TypeFlagsStringLiteral != 0:
		if name, ok := t.AsLiteralType().Value().(string); ok {
			return []string{name}
		}
	}
	return nil
}

// mutatorCall names call when a method it may call is a standard-library
// method that changes its receiver, and returns "" otherwise.
func mutatorCall(c *checker.Checker, call *ast.Node) string {
	receiverNode, methods, _ := calledMethods(c, call)
	if receiverNode == nil {
		return ""
	}
	receiver := c.GetTypeAtLocation(receiverNode)
	if receiver == nil {
		return ""
	}
	for _, method := range methods {
		if arrayMutators[method] && c.IsArrayLikeType(receiver) {
			return "A call of " + method + ", which changes its array,"
		}
		if collectionMutators[method] && isMapOrSet(c, receiver.Symbol()) {
			return "A call of " + method + ", which changes its " + receiver.Symbol().Name() + ","
		}
	}
	return ""
}

// isMapOrSet reports whether symbol is the standard library's Map or Set.
func isMapOrSet(c *checker.Checker, symbol *ast.Symbol) bool {
	return symbol != nil && (symbol.Name() == "Map" || symbol.Name() == "Set") && isStandardLibrarySymbol(c, symbol)
}
