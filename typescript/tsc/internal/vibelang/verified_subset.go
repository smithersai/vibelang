package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Rule 4313 in the code of a reached function (VIP-43, Appendix F "The
// verified subset", VibeLang's layer): no VibeLang form, class, this, new,
// async or generator function, using, try statement, labeled statement,
// do … while loop or JSX; no mutation of an element or a property; no
// numeric form outside the number rule; no cast; no null; and no call of a
// target a proof can't read (verified_reached.go). In a proof context rules
// 4305 and 4311 own the forms, so only the calls, the names and the
// comparisons are checked there.

// vibeFormFlags are the flags the parser gives the nodes it writes for a
// VibeLang form: try, catch, effect blocks, fork, join, match, do
// expressions, the pipe operator and the rest.
const vibeFormFlags = ast.NodeFlagsVibeLang | ast.NodeFlagsVibeLangIntrinsic | ast.NodeFlagsVibeLangTry | ast.NodeFlagsVibeLangEffect |
	ast.NodeFlagsVibeLangDoCompletion | ast.NodeFlagsVibeLangPatternRead | ast.NodeFlagsVibeLangPatternHoist | ast.NodeFlagsVibeLangTemporary

// code checks n, a node of the reached function declaration, and the nodes
// under it. proof is whether n is in a proof context. It always returns
// false, so that ForEachChild visits every sibling.
func (v *verifiedCode) code(declaration *ast.Node, n *ast.Node, proof bool) bool {
	descend := func(inProof bool) bool {
		n.ForEachChild(func(child *ast.Node) bool { return v.code(declaration, child, inProof) })
		return false
	}
	switch {
	case ast.IsTypeNode(n):
		v.reachedType(declaration, n)
		return false
	case isProofBlock(n):
		return descend(true)
	case ast.IsCallExpression(n) && n.Flags&ast.NodeFlagsVibeLangProof != 0:
		// A proof statement: its name is syntax, and only its arguments are code.
		for _, argument := range n.Arguments() {
			v.code(declaration, argument, proof)
		}
		return false
	case isVibeForm(n) && !proof:
		v.vibeForm(declaration, n)
		return false
	}
	if !proof {
		if what := outsideSubsetForm(n); what != "" {
			v.report(declaration, n, EK4313, what)
			return false
		}
		if what := mutationForm(v, n); what != "" {
			v.report(declaration, n, EK4313, what)
		}
		if what := numericForm(n); what != "" {
			v.report(declaration, n, EK4313, what)
		}
	}
	if proof && isByExpression(n) {
		return false // rule 4307
	}
	switch n.Kind {
	case ast.KindCallExpression:
		v.call(declaration, n)
		v.searchComparison(declaration, n)
	case ast.KindBinaryExpression:
		v.comparison(declaration, n, proof)
	case ast.KindIdentifier:
		v.reachedVariable(declaration, n)
	}
	return descend(proof)
}

// outsideSubsetForm names n when it is a form no verified code holds, and
// returns "" otherwise.
func outsideSubsetForm(n *ast.Node) string {
	switch n.Kind {
	case ast.KindClassDeclaration, ast.KindClassExpression:
		return "A class"
	case ast.KindThisKeyword:
		return "The keyword this"
	case ast.KindSuperKeyword:
		return "The keyword super"
	case ast.KindNewExpression:
		return "The operator new"
	case ast.KindAwaitExpression:
		return "The operator await"
	case ast.KindYieldExpression:
		return "The operator yield"
	case ast.KindTryStatement:
		return "A try statement"
	case ast.KindLabeledStatement:
		return "A labeled statement"
	case ast.KindDoStatement:
		return "A do … while loop"
	case ast.KindJsxElement, ast.KindJsxSelfClosingElement, ast.KindJsxFragment:
		return "A JSX element"
	case ast.KindAsExpression, ast.KindTypeAssertionExpression:
		return "A type assertion"
	case ast.KindSatisfiesExpression:
		return "The operator satisfies"
	case ast.KindNonNullExpression:
		return "The non-null operator !"
	case ast.KindNullKeyword:
		return "The value null, for which verified code writes undefined,"
	case ast.KindVariableDeclarationList:
		if n.Flags&ast.NodeFlagsUsing != 0 {
			return "A using declaration"
		}
	case ast.KindFunctionDeclaration, ast.KindFunctionExpression, ast.KindArrowFunction:
		if ast.HasSyntacticModifier(n, ast.ModifierFlagsAsync) {
			return "An async function"
		}
		if n.Kind == ast.KindFunctionDeclaration && n.AsFunctionDeclaration().AsteriskToken != nil || n.Kind == ast.KindFunctionExpression && n.AsFunctionExpression().AsteriskToken != nil {
			return "A generator"
		}
	}
	return ""
}

// arrayMutators are the standard-library array methods that change their
// receiver, and collectionMutators those of Map and Set.
var (
	arrayMutators      = map[string]bool{"push": true, "pop": true, "shift": true, "unshift": true, "splice": true, "sort": true, "reverse": true, "fill": true, "copyWithin": true}
	collectionMutators = map[string]bool{"set": true, "add": true, "delete": true, "clear": true}
)

// mutationForm names n when it changes an element, a property or a
// collection: an assignment, ++, -- or delete whose target is an element or
// property access, or a call of a method that changes its receiver.
func mutationForm(v *verifiedCode, n *ast.Node) string {
	isAccess := func(target *ast.Node) bool {
		target = ast.SkipParentheses(target)
		return ast.IsPropertyAccessExpression(target) || ast.IsElementAccessExpression(target)
	}
	switch n.Kind {
	case ast.KindBinaryExpression:
		binary := n.AsBinaryExpression()
		if ast.IsAssignmentOperator(binary.OperatorToken.Kind) && isAccess(binary.Left) {
			return "An assignment to an element or a property, which changes a value another name may share,"
		}
	case ast.KindPrefixUnaryExpression:
		if isProofUpdateExpression(n) && isAccess(n.AsPrefixUnaryExpression().Operand) {
			return "An update of an element or a property, which changes a value another name may share,"
		}
	case ast.KindPostfixUnaryExpression:
		if isProofUpdateExpression(n) && isAccess(n.AsPostfixUnaryExpression().Operand) {
			return "An update of an element or a property, which changes a value another name may share,"
		}
	case ast.KindDeleteExpression:
		return "The operator delete"
	case ast.KindCallExpression:
		callee := ast.SkipParentheses(n.Expression())
		if !ast.IsPropertyAccessExpression(callee) || !ast.IsIdentifier(callee.Name()) {
			return ""
		}
		method := callee.Name().Text()
		receiver := v.c.GetTypeAtLocation(callee.Expression())
		if receiver == nil {
			return ""
		}
		if arrayMutators[method] && v.c.IsArrayLikeType(receiver) {
			return "A call of " + method + ", which changes its array,"
		}
		if collectionMutators[method] && isMapOrSet(receiver.Symbol()) {
			return "A call of " + method + ", which changes its " + receiver.Symbol().Name() + ","
		}
	}
	return ""
}

// isMapOrSet reports whether symbol is the standard library's Map or Set.
func isMapOrSet(symbol *ast.Symbol) bool {
	return symbol != nil && (symbol.Name() == "Map" || symbol.Name() == "Set")
}

// outsideNumberRule are the binary operators outside the number rule
// (Appendix F "Numbers"); / is allowed as the whole argument of Math.floor.
var outsideNumberRule = map[ast.Kind]bool{
	ast.KindSlashToken: true, ast.KindSlashEqualsToken: true,
	ast.KindPercentToken: true, ast.KindPercentEqualsToken: true,
	ast.KindAsteriskAsteriskToken: true, ast.KindAsteriskAsteriskEqualsToken: true,
	ast.KindAmpersandToken: true, ast.KindAmpersandEqualsToken: true,
	ast.KindBarToken: true, ast.KindBarEqualsToken: true,
	ast.KindCaretToken: true, ast.KindCaretEqualsToken: true,
	ast.KindLessThanLessThanToken: true, ast.KindLessThanLessThanEqualsToken: true,
	ast.KindGreaterThanGreaterThanToken: true, ast.KindGreaterThanGreaterThanEqualsToken: true,
	ast.KindGreaterThanGreaterThanGreaterThanToken: true, ast.KindGreaterThanGreaterThanGreaterThanEqualsToken: true,
}

// numericForm names n when it is a numeric form outside the number rule: a
// literal that is not an integer of at most Number.MAX_SAFE_INTEGER, or one
// of the operators the integer model does not share with JavaScript.
func numericForm(n *ast.Node) string {
	switch n.Kind {
	case ast.KindNumericLiteral:
		if !isProofInteger(n) {
			return "The number " + sourceTextOf(n) + ", which is not an integer of at most Number.MAX_SAFE_INTEGER,"
		}
	case ast.KindPrefixUnaryExpression:
		if n.AsPrefixUnaryExpression().Operator == ast.KindTildeToken {
			return "The operator ~"
		}
	case ast.KindBinaryExpression:
		operator := n.AsBinaryExpression().OperatorToken.Kind
		if !outsideNumberRule[operator] {
			return ""
		}
		if operator == ast.KindSlashToken {
			if isFloorArgument(n) {
				return ""
			}
			return "The operator /, outside the whole argument of Math.floor,"
		}
		return "The operator " + scanner.TokenToString(operator)
	}
	return ""
}

// isFloorArgument reports whether n is the whole argument of Math.floor.
func isFloorArgument(n *ast.Node) bool {
	parent := n.Parent
	for parent != nil && parent.Kind == ast.KindParenthesizedExpression {
		parent = parent.Parent
	}
	if parent == nil || !ast.IsCallExpression(parent) || len(parent.Arguments()) != 1 {
		return false
	}
	callee := ast.SkipParentheses(parent.Expression())
	if !ast.IsPropertyAccessExpression(callee) || callee.Name().Text() != "floor" {
		return false
	}
	receiver := callee.Expression()
	return ast.IsIdentifier(receiver) && receiver.Text() == "Math"
}

// isByExpression reports whether n is by, a member of it or a call of one:
// by.induction(xs). In a proof context by is reserved (rule 4307).
func isByExpression(n *ast.Node) bool {
	for {
		switch {
		case ast.IsCallExpression(n) || ast.IsPropertyAccessExpression(n) || ast.IsElementAccessExpression(n) || n.Kind == ast.KindParenthesizedExpression:
			n = n.Expression()
		default:
			return ast.IsIdentifier(n) && n.Text() == "by"
		}
	}
}

// isVibeForm reports whether n is a node the parser wrote for a VibeLang
// form, or a call of a prelude export it wrote for one, such as the call a
// catch expression becomes.
func isVibeForm(n *ast.Node) bool {
	return n.Flags&vibeFormFlags != 0 || ast.IsCallExpression(n) && n.Expression().Flags&vibeFormFlags != 0
}

// vibeForm reports n, a VibeLang form in the code of declaration, once for
// each source line: the parser writes several nodes for one form, such as a
// do expression's completion variable and its block.
func (v *verifiedCode) vibeForm(declaration *ast.Node, n *ast.Node) {
	place := nodePlace(n)
	if v.forms[place] {
		return
	}
	v.forms[place] = true
	v.report(declaration, n, EK4313, "The VibeLang form "+proofShortText(n))
}
