package nativeemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

const refuseOperator = "the native preview has no lowering for this operator on these operand types; compile this program with --target=bun"

// emitBinaryC lowers a binary expression with JavaScript's semantics for the
// value kinds the native preview represents, and refuses the rest.
func (e *nativeEmitter) emitBinaryC(file *ast.SourceFile, node *ast.Node) string {
	be := node.AsBinaryExpression()
	op := be.OperatorToken.Kind
	lt, rt := e.inferExprTSType(file, be.Left), e.inferExprTSType(file, be.Right)
	switch {
	case op == ast.KindBarToken && isNumeric(lt) && isZeroLiteral(be.Right):
		return e.emitToInt32C(file, be.Left, lt)
	case op == ast.KindAmpersandAmpersandToken || op == ast.KindBarBarToken:
		if lt != "boolean" || rt != "boolean" {
			return e.refuse(file, node, "the native preview lowers && and || only between booleans")
		}
		l := e.emitExpr(file, be.Left)
		return fmt.Sprintf("(%s %s %s)", l, scanner.TokenToString(op), e.pureExpr(file, be.Right, "the right side of && or ||"))
	case op >= ast.KindFirstAssignment && op <= ast.KindLastAssignment:
		return e.emitAssignC(file, node, be, lt, rt)
	case op == ast.KindPlusToken && (lt == "string" || rt == "string"):
		return e.emitConcatC(file, []*ast.Node{be.Left, be.Right})
	case isComparison(op) && lt == "string" && rt == "string":
		return e.emitStringCompareC(file, node, be)
	case isComparison(op) && (lt == rt && lt == "boolean" || isNumeric(lt) && isNumeric(rt)):
		if lt == "boolean" && op != ast.KindEqualsEqualsEqualsToken && op != ast.KindExclamationEqualsEqualsToken {
			return e.refuse(file, node, refuseOperator)
		}
		ops := e.emitOrdered(file, []*ast.Node{be.Left, be.Right}, false)
		return fmt.Sprintf("(%s %s %s)", ops[0], cComparison(op), ops[1])
	case isNumeric(lt) && isNumeric(rt):
		return e.emitArithmeticC(file, node, be, lt == "double" || rt == "double")
	}
	return e.refuse(file, node, refuseOperator)
}

// emitArithmeticC lowers + - * / % and the int32 bitwise operators.
func (e *nativeEmitter) emitArithmeticC(file *ast.SourceFile, node *ast.Node, be *ast.BinaryExpression, dbl bool) string {
	ops := e.emitOrdered(file, []*ast.Node{be.Left, be.Right}, false)
	l, r := ops[0], ops[1]
	switch op := be.OperatorToken.Kind; op {
	case ast.KindPlusToken, ast.KindMinusToken, ast.KindAsteriskToken:
		if !dbl {
			return fmt.Sprintf("%s(%s, %s)", checkedArith[op], l, r)
		}
		return fmt.Sprintf("(%s %s %s)", l, scanner.TokenToString(op), r)
	case ast.KindSlashToken:
		if dbl {
			return fmt.Sprintf("((double)(%s) / (double)(%s))", l, r)
		}
		return fmt.Sprintf("vibe_div(%s, %s)", l, r)
	case ast.KindPercentToken:
		if !dbl {
			return fmt.Sprintf("vibe_mod(%s, %s)", l, r)
		}
	case ast.KindAmpersandToken, ast.KindBarToken, ast.KindCaretToken:
		return fmt.Sprintf("((int64_t)(%s %s %s))", e.int32Of(l, be.Left, file), scanner.TokenToString(op), e.int32Of(r, be.Right, file))
	case ast.KindLessThanLessThanToken:
		return fmt.Sprintf("((int64_t)(int32_t)((uint32_t)%s << ((uint32_t)%s & 31u)))", e.int32Of(l, be.Left, file), e.int32Of(r, be.Right, file))
	case ast.KindGreaterThanGreaterThanToken:
		return fmt.Sprintf("((int64_t)(%s >> ((uint32_t)%s & 31u)))", e.int32Of(l, be.Left, file), e.int32Of(r, be.Right, file))
	case ast.KindGreaterThanGreaterThanGreaterThanToken:
		return fmt.Sprintf("((int64_t)((uint32_t)%s >> ((uint32_t)%s & 31u)))", e.int32Of(l, be.Left, file), e.int32Of(r, be.Right, file))
	}
	return e.refuse(file, node, refuseOperator)
}

// int32Of converts the emitted value c of expr with JavaScript's ToInt32.
func (e *nativeEmitter) int32Of(c string, expr *ast.Node, file *ast.SourceFile) string {
	if e.inferExprTSType(file, expr) == "double" {
		return fmt.Sprintf("vibe_to_int32(%s)", c)
	}
	return fmt.Sprintf("((int32_t)(%s))", c)
}

// emitToInt32C lowers `x | 0`. An integer division under it truncates as
// JavaScript's ToInt32 of the quotient does, so it needs no exact result.
func (e *nativeEmitter) emitToInt32C(file *ast.SourceFile, left *ast.Node, ty string) string {
	inner := ast.SkipParentheses(left)
	if inner.Kind == ast.KindBinaryExpression && inner.AsBinaryExpression().OperatorToken.Kind == ast.KindSlashToken && ty == "number" {
		div := inner.AsBinaryExpression()
		ops := e.emitOrdered(file, []*ast.Node{div.Left, div.Right}, false)
		return fmt.Sprintf("((int64_t)vibe_div_int32(%s, %s))", ops[0], ops[1])
	}
	return fmt.Sprintf("((int64_t)%s)", e.int32Of(e.emitExpr(file, left), left, file))
}

// emitAssignC lowers = and the arithmetic compound assignments. A right side
// with setup code (a try) runs before the assignment, so the target must not
// read anything that setup could change.
func (e *nativeEmitter) emitAssignC(file *ast.SourceFile, node *ast.Node, be *ast.BinaryExpression, lt, rt string) string {
	op := be.OperatorToken.Kind
	target := ast.SkipParentheses(be.Left)
	if target.Kind != ast.KindIdentifier && hasSideEffects(be.Right) {
		return e.refuse(file, node, "the native preview cannot assign a try or call result to an element or property; assign it to a variable first")
	}
	switch {
	case op == ast.KindPlusEqualsToken && lt == "string":
		if hasSideEffects(be.Right) {
			return e.refuse(file, node, refuseOperator)
		}
		return fmt.Sprintf("(%s = %s)", e.emitExpr(file, target), e.emitConcatC(file, []*ast.Node{target, be.Right}))
	case op == ast.KindEqualsToken && lt == "number" && rt == "double":
		return fmt.Sprintf("(%s = vibe_exact_i64(%s))", e.emitExpr(file, target), e.emitExpr(file, be.Right))
	case op == ast.KindEqualsToken && (lt == rt || isNumeric(lt) && isNumeric(rt)):
		return fmt.Sprintf("(%s = %s)", e.emitExpr(file, target), e.emitExpr(file, be.Right))
	case (op == ast.KindPlusEqualsToken || op == ast.KindMinusEqualsToken || op == ast.KindAsteriskEqualsToken) &&
		(lt == "double" || lt == "number" && rt == "number") && !hasSideEffects(be.Right):
		if lt == "number" {
			t := e.emitExpr(file, target)
			return fmt.Sprintf("(%s = %s(%s, %s))", t, checkedArith[compoundBase[op]], t, e.emitExpr(file, be.Right))
		}
		return fmt.Sprintf("(%s %s %s)", e.emitExpr(file, target), scanner.TokenToString(op), e.emitExpr(file, be.Right))
	}
	return e.refuse(file, node, refuseOperator)
}

// emitConcatC lowers string concatenation of parts, each in its JavaScript
// string form, into a freshly allocated string.
func (e *nativeEmitter) emitConcatC(file *ast.SourceFile, parts []*ast.Node) string {
	strs := e.emitOrdered(file, parts, true)
	return fmt.Sprintf("vibe_concat(%d, (const char *[]){ %s })", len(strs), strings.Join(strs, ", "))
}

// emitStringCompareC lowers equality on strings by content. Ordering
// operators compare UTF-16 code units in JavaScript, which byte order does
// not match, so they are refused.
func (e *nativeEmitter) emitStringCompareC(file *ast.SourceFile, node *ast.Node, be *ast.BinaryExpression) string {
	ops := e.emitOrdered(file, []*ast.Node{be.Left, be.Right}, false)
	switch be.OperatorToken.Kind {
	case ast.KindEqualsEqualsEqualsToken, ast.KindEqualsEqualsToken:
		return fmt.Sprintf("(strcmp(%s, %s) == 0)", ops[0], ops[1])
	case ast.KindExclamationEqualsEqualsToken, ast.KindExclamationEqualsToken:
		return fmt.Sprintf("(strcmp(%s, %s) != 0)", ops[0], ops[1])
	}
	return e.refuse(file, node, refuseOperator)
}

// emitPrefixC lowers ! - + ~ ++ -- on the operand types they keep their
// JavaScript meaning for.
func (e *nativeEmitter) emitPrefixC(file *ast.SourceFile, node *ast.Node) string {
	pe := node.AsPrefixUnaryExpression()
	ty := e.inferExprTSType(file, pe.Operand)
	switch {
	case pe.Operator == ast.KindExclamationToken && (ty == "boolean" || ty == "number"):
		return fmt.Sprintf("(!%s)", e.emitExpr(file, pe.Operand))
	case pe.Operator == ast.KindMinusToken && isZeroLiteral(pe.Operand):
		return "(-0.0)"
	case pe.Operator == ast.KindMinusToken && ty == "number" && !isLiteral(pe.Operand):
		return fmt.Sprintf("vibe_neg(%s)", e.emitExpr(file, pe.Operand))
	case (pe.Operator == ast.KindMinusToken || pe.Operator == ast.KindPlusToken) && isNumeric(ty):
		return fmt.Sprintf("(%s(%s))", scanner.TokenToString(pe.Operator), e.emitExpr(file, pe.Operand))
	case pe.Operator == ast.KindTildeToken && isNumeric(ty):
		return fmt.Sprintf("((int64_t)~%s)", e.int32Of(e.emitExpr(file, pe.Operand), pe.Operand, file))
	case (pe.Operator == ast.KindPlusPlusToken || pe.Operator == ast.KindMinusMinusToken) && isNumeric(ty):
		return fmt.Sprintf("(%s%s)", scanner.TokenToString(pe.Operator), e.emitExpr(file, pe.Operand))
	}
	return e.refuse(file, node, refuseOperator)
}

// emitPostfixC lowers x++ and x-- on numbers.
func (e *nativeEmitter) emitPostfixC(file *ast.SourceFile, node *ast.Node) string {
	pe := node.AsPostfixUnaryExpression()
	if !isNumeric(e.inferExprTSType(file, pe.Operand)) {
		return e.refuse(file, node, refuseOperator)
	}
	return fmt.Sprintf("(%s%s)", e.emitExpr(file, pe.Operand), scanner.TokenToString(pe.Operator))
}

// emitOrdered emits operands, as string forms when asString is set. C leaves
// the order of operands and arguments unspecified, so when any operand has a
// side effect every operand that is not a literal is evaluated into a
// temporary first, in source order.
func (e *nativeEmitter) emitOrdered(file *ast.SourceFile, nodes []*ast.Node, asString bool) []string {
	hoist := false
	for _, n := range nodes {
		hoist = hoist || hasSideEffects(n)
	}
	out := make([]string, len(nodes))
	for i, n := range nodes {
		ty := e.inferExprTSType(file, n)
		if asString {
			out[i], ty = e.cString(file, n), "string"
		} else {
			out[i] = e.emitExpr(file, n)
		}
		if hoist && !isLiteral(n) && cTypeFor(ty) != "void" {
			tmp := e.fresh("o")
			e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(ty), tmp, out[i]))
			out[i] = tmp
		}
	}
	return out
}

// hasSideEffects reports whether evaluating n can call a function or write
// a variable: a call (including try), an assignment, or ++ and --.
func hasSideEffects(n *ast.Node) bool {
	if n == nil {
		return false
	}
	switch n.Kind {
	case ast.KindCallExpression:
		return true
	case ast.KindBinaryExpression:
		if k := n.AsBinaryExpression().OperatorToken.Kind; k >= ast.KindFirstAssignment && k <= ast.KindLastAssignment {
			return true
		}
	case ast.KindPrefixUnaryExpression:
		if k := n.AsPrefixUnaryExpression().Operator; k == ast.KindPlusPlusToken || k == ast.KindMinusMinusToken {
			return true
		}
	case ast.KindPostfixUnaryExpression:
		return true
	case ast.KindArrowFunction, ast.KindFunctionExpression:
		return false
	}
	found := false
	n.ForEachChild(func(c *ast.Node) bool {
		found = hasSideEffects(c)
		return found
	})
	return found
}

func isLiteral(n *ast.Node) bool {
	switch ast.SkipParentheses(n).Kind {
	case ast.KindNumericLiteral, ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword:
		return true
	}
	return false
}

func isNumeric(ty string) bool { return ty == "number" || ty == "double" }

func isZeroLiteral(n *ast.Node) bool {
	n = ast.SkipParentheses(n)
	return n.Kind == ast.KindNumericLiteral && n.Text() == "0"
}

// cComparison returns the C operator for a JavaScript comparison.
func cComparison(op ast.Kind) string {
	switch op {
	case ast.KindEqualsEqualsEqualsToken, ast.KindEqualsEqualsToken:
		return "=="
	case ast.KindExclamationEqualsEqualsToken, ast.KindExclamationEqualsToken:
		return "!="
	}
	return scanner.TokenToString(op)
}

// checkedArith names the C helper that computes an integer + - or * and
// stops the program when the exact result leaves the range of integers a
// double holds exactly, or is the negative zero JavaScript would produce.
var checkedArith = map[ast.Kind]string{
	ast.KindPlusToken:     "vibe_add",
	ast.KindMinusToken:    "vibe_sub",
	ast.KindAsteriskToken: "vibe_mul",
}

// compoundBase maps a compound assignment to its arithmetic operator.
var compoundBase = map[ast.Kind]ast.Kind{
	ast.KindPlusEqualsToken:     ast.KindPlusToken,
	ast.KindMinusEqualsToken:    ast.KindMinusToken,
	ast.KindAsteriskEqualsToken: ast.KindAsteriskToken,
}
