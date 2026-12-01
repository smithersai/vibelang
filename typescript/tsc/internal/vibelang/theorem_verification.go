package vibelang

import (
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Verification expressions (VIP-43, Appendix F "Verification expressions"):
// the forms rule 4311 accepts, and the procedure calls rule 4308 refuses.

// verificationExpression is one verification expression of a proof context
// (Appendix F "Verification expressions").
type verificationExpression struct {
	node *ast.Node
	// directConst is set for the initializer of a const that is a direct
	// statement of a theorem body, the one place that may call a procedure.
	directConst bool
}

// verificationExpressions returns the verification expressions of
// statements, the statements of a proof context: the arguments of proof
// statements, the initializers of const declarations and the conditions of
// if statements, in source order. theorem is whether the context is a
// theorem body. A nested proof block holds its own.
func verificationExpressions(statements []*ast.Node, theorem bool) []verificationExpression {
	var found []verificationExpression
	var visit func(list []*ast.Node, direct bool)
	visit = func(list []*ast.Node, direct bool) {
		for _, statement := range list {
			if name, ok := isProofStatement(statement); ok {
				args := statement.Expression().Arguments()
				if len(args) == 0 {
					continue
				}
				argument := args[0]
				if name == "ensures" {
					if !isPostconditionArrow(argument) {
						continue // rule 4309
					}
					argument = argument.Body()
				}
				found = append(found, verificationExpression{node: argument})
				continue
			}
			switch statement.Kind {
			case ast.KindVariableStatement:
				if declaration := proofConst(statement); declaration != nil {
					found = append(found, verificationExpression{node: declaration.Initializer(), directConst: theorem && direct})
				}
			case ast.KindIfStatement:
				ifStatement := statement.AsIfStatement()
				found = append(found, verificationExpression{node: ifStatement.Expression})
				visit([]*ast.Node{ifStatement.ThenStatement}, false)
				if ifStatement.ElseStatement != nil {
					visit([]*ast.Node{ifStatement.ElseStatement}, false)
				}
			case ast.KindBlock:
				if !isProofBlock(statement) {
					visit(statement.Statements(), false)
				}
			}
		}
	}
	visit(statements, true)
	return found
}

// checkVerificationExpressions reports, for each verification expression of
// statements, EK4311 at each form outside the verification expression forms
// and EK4308 at each call of a procedure outside the initializer of a const
// that is a direct statement of a theorem body.
func checkVerificationExpressions(c *checker.Checker, t *transparency, statements []*ast.Node, theorem bool) {
	for _, expression := range verificationExpressions(statements, theorem) {
		checkVerificationForms(c, expression.node)
		if expression.directConst {
			continue
		}
		var visit func(n *ast.Node) bool
		visit = func(n *ast.Node) bool {
			if ast.IsCallExpression(n) && n.Flags&ast.NodeFlagsVibeLangProof == 0 {
				if callee := t.procedure(n); callee != nil {
					report(c, n.Expression(), EK4308, callee.Name().Text())
				}
			}
			return n.ForEachChild(visit)
		}
		visit(expression.node)
	}
}

// verificationOperators are the binary operators of verification
// expressions. / is allowed only as the whole argument of Math.floor.
var verificationOperators = map[ast.Kind]bool{
	ast.KindAsteriskToken: true, ast.KindPlusToken: true, ast.KindMinusToken: true,
	ast.KindLessThanToken: true, ast.KindLessThanEqualsToken: true, ast.KindGreaterThanToken: true, ast.KindGreaterThanEqualsToken: true,
	ast.KindEqualsEqualsEqualsToken: true, ast.KindExclamationEqualsEqualsToken: true,
	ast.KindAmpersandAmpersandToken: true, ast.KindBarBarToken: true,
}

// checkVerificationForms reports EK4311 at each outermost part of node that
// is not a verification expression form.
func checkVerificationForms(c *checker.Checker, node *ast.Node) {
	if node == nil {
		return
	}
	bad := func(at *ast.Node, what string) {
		report(c, at, EK4311, what)
	}
	each := func(nodes []*ast.Node) {
		for _, n := range nodes {
			checkVerificationForms(c, n)
		}
	}
	switch node.Kind {
	case ast.KindIdentifier, ast.KindBigIntLiteral, ast.KindStringLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword:
	case ast.KindNumericLiteral:
		if !isProofInteger(node) {
			bad(node, "The number "+sourceTextOf(node)+", which is not an integer of at most Number.MAX_SAFE_INTEGER,")
		}
	case ast.KindParenthesizedExpression:
		checkVerificationForms(c, node.Expression())
	case ast.KindArrayLiteralExpression, ast.KindObjectLiteralExpression:
		checkVerificationLiteral(c, node)
	case ast.KindPropertyAccessExpression:
		if node.Flags&ast.NodeFlagsOptionalChain != 0 {
			bad(node, "Optional chaining, ?.,")
			return
		}
		if !ast.IsIdentifier(node.Name()) {
			bad(node.Name(), "A private name")
			return
		}
		checkVerificationForms(c, node.Expression())
	case ast.KindElementAccessExpression:
		if node.Flags&ast.NodeFlagsOptionalChain != 0 {
			bad(node, "Optional chaining, ?.,")
			return
		}
		checkVerificationForms(c, node.Expression())
		checkVerificationForms(c, node.AsElementAccessExpression().ArgumentExpression)
	case ast.KindCallExpression:
		checkVerificationCall(c, node)
	case ast.KindPrefixUnaryExpression:
		unary := node.AsPrefixUnaryExpression()
		if unary.Operator != ast.KindExclamationToken && unary.Operator != ast.KindMinusToken {
			bad(node, "The operator "+scanner.TokenToString(unary.Operator))
			return
		}
		checkVerificationForms(c, unary.Operand)
	case ast.KindBinaryExpression:
		binary := node.AsBinaryExpression()
		if !verificationOperators[binary.OperatorToken.Kind] {
			what := "The operator " + scanner.TokenToString(binary.OperatorToken.Kind)
			if binary.OperatorToken.Kind == ast.KindSlashToken {
				what += ", outside the whole argument of Math.floor,"
			}
			bad(binary.OperatorToken, what)
			return
		}
		checkVerificationForms(c, binary.Left)
		checkVerificationForms(c, binary.Right)
	case ast.KindConditionalExpression:
		conditional := node.AsConditionalExpression()
		each([]*ast.Node{conditional.Condition, conditional.WhenTrue, conditional.WhenFalse})
	default:
		bad(node, verificationFormName(node))
	}
}

// checkVerificationLiteral checks node, an array or object literal in a
// verification expression: no spread and no hole in an array, and only
// name: value and shorthand properties in an object.
func checkVerificationLiteral(c *checker.Checker, node *ast.Node) {
	if node.Kind == ast.KindArrayLiteralExpression {
		for _, element := range node.Elements() {
			switch element.Kind {
			case ast.KindSpreadElement:
				report(c, element, EK4311, "A spread element")
			case ast.KindOmittedExpression:
				report(c, node, EK4311, "An array literal with a hole")
			default:
				checkVerificationForms(c, element)
			}
		}
		return
	}
	for _, property := range node.Properties() {
		switch {
		case property.Kind == ast.KindPropertyAssignment && property.Name() != nil && ast.IsIdentifier(property.Name()):
			checkVerificationForms(c, property.Initializer())
		case property.Kind == ast.KindShorthandPropertyAssignment && property.AsShorthandPropertyAssignment().ObjectAssignmentInitializer == nil:
		default:
			report(c, property, EK4311, "An object property other than name: value or a shorthand name")
		}
	}
}

// checkVerificationCall checks call, a call in a verification expression:
// F(E, …) without spread, where F is an identifier or member expression;
// Math.floor(A / B); and the quantifiers R.every(cb) and R.some(cb).
func checkVerificationCall(c *checker.Checker, call *ast.Node) {
	if call.Flags&ast.NodeFlagsOptionalChain != 0 {
		report(c, call, EK4311, "Optional chaining, ?.,")
		return
	}
	callee := ast.SkipParentheses(call.Expression())
	if !ast.IsIdentifier(callee) && !ast.IsPropertyAccessExpression(callee) {
		report(c, callee, EK4311, "A call whose callee is not a name or a member access")
		return
	}
	checkVerificationForms(c, callee)
	args := call.Arguments()
	if ast.IsPropertyAccessExpression(callee) && len(args) == 1 {
		method := callee.Name().Text()
		receiver := callee.Expression()
		// Math.floor(A / B), the only place / appears.
		if isMathFloor(c, callee) {
			if division := ast.SkipParentheses(args[0]); ast.IsBinaryExpression(division) && division.AsBinaryExpression().OperatorToken.Kind == ast.KindSlashToken {
				checkVerificationForms(c, division.AsBinaryExpression().Left)
				checkVerificationForms(c, division.AsBinaryExpression().Right)
				return
			}
		}
		// R.every(cb) and R.some(cb), the quantifiers.
		if (method == "every" || method == "some") && args[0].Kind == ast.KindArrowFunction {
			arrow := args[0]
			switch {
			case !isQuantifierArrow(arrow):
				report(c, arrow, EK4311, "A "+method+" callback other than (x) => E or (x, i) => E, with plain names and an expression body,")
			case !isArrayTyped(c, receiver):
				report(c, receiver, EK4311, "A call of "+method+" on a value that is not an array")
			default:
				checkVerificationForms(c, arrow.Body())
			}
			return
		}
	}
	for _, arg := range args {
		if arg.Kind == ast.KindSpreadElement {
			report(c, arg, EK4311, "A spread argument")
			continue
		}
		checkVerificationForms(c, arg)
	}
}

// isQuantifierArrow reports whether node is (x) => E or (x, i) => E: an arrow
// with one or two plain identifier parameters and an expression body.
func isQuantifierArrow(node *ast.Node) bool {
	if node.Kind != ast.KindArrowFunction || node.Flags&ast.NodeFlagsVibeLangEffect != 0 || node.Modifiers() != nil {
		return false
	}
	arrow := node.AsArrowFunction()
	if arrow.TypeParameters != nil || ast.IsBlock(arrow.Body) {
		return false
	}
	parameters := arrow.Parameters.Nodes
	if len(parameters) == 0 || len(parameters) > 2 {
		return false
	}
	for _, parameter := range parameters {
		p := parameter.AsParameterDeclaration()
		if !ast.IsIdentifier(p.Name()) || p.Initializer != nil || p.DotDotDotToken != nil || p.QuestionToken != nil {
			return false
		}
	}
	return true
}

// isArrayTyped reports whether node's type is an array or tuple type.
func isArrayTyped(c *checker.Checker, node *ast.Node) bool {
	t := c.GetTypeAtLocation(node)
	return t != nil && c.IsArrayLikeType(t)
}

// isProofInteger reports whether node, a numeric literal, is an integer of
// magnitude at most Number.MAX_SAFE_INTEGER (Appendix F "Numbers"). The
// parser stores a numeric literal's text as its value's shortest decimal
// form.
func isProofInteger(node *ast.Node) bool {
	value, err := strconv.ParseFloat(node.Text(), 64)
	const maxSafeInteger = 9007199254740991
	return err == nil && value >= 0 && value <= maxSafeInteger && value == float64(int64(value))
}

// sourceTextOf is node's source text.
func sourceTextOf(node *ast.Node) string {
	file := ast.GetSourceFileOfNode(node)
	return file.Text()[scanner.SkipTrivia(file.Text(), node.Pos()):node.End()]
}

// verificationFormName names node, a form no verification expression holds,
// for EK4311.
func verificationFormName(node *ast.Node) string {
	switch node.Kind {
	case ast.KindNullKeyword:
		return "null"
	case ast.KindThisKeyword:
		return "this"
	case ast.KindTemplateExpression, ast.KindNoSubstitutionTemplateLiteral, ast.KindTaggedTemplateExpression:
		return "A template literal"
	case ast.KindTypeOfExpression:
		return "typeof"
	case ast.KindAsExpression, ast.KindTypeAssertionExpression:
		return "A type assertion"
	case ast.KindSatisfiesExpression:
		return "satisfies"
	case ast.KindNonNullExpression:
		return "The non-null !"
	case ast.KindNewExpression:
		return "new"
	case ast.KindArrowFunction, ast.KindFunctionExpression:
		return "An arrow or function expression outside an every or some callback"
	case ast.KindPostfixUnaryExpression:
		return "The operator " + scanner.TokenToString(node.AsPostfixUnaryExpression().Operator)
	case ast.KindAwaitExpression:
		return "await"
	case ast.KindRegularExpressionLiteral:
		return "A regular expression"
	}
	text := sourceTextOf(node)
	if line, _, cut := strings.Cut(text, "\n"); cut {
		text = line + " …"
	}
	if runes := []rune(text); len(runes) > 40 {
		text = string(runes[:40]) + "…"
	}
	return "The expression " + text
}
