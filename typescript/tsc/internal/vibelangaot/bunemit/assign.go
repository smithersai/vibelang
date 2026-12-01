package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// emitAssign lowers `target op value`. When value has prerequisite
// statements, such as the failure check of `try f()`, the target's receiver
// and key, and for a compound operator its old value, are captured first, so
// the effect cannot change which location is written or what it combines
// with. A logical assignment runs value only when it assigns.
func (e *bunEmitter) emitAssign(file *ast.SourceFile, be *ast.BinaryExpression) string {
	op := be.OperatorToken.Kind
	opText := scanner.TokenToString(op)
	r := e.sub()
	right := r.emitExpr(file, be.Right)
	if r.buf.Len() == 0 {
		return fmt.Sprintf("%s %s %s", e.emitExpr(file, be.Left), opText, right)
	}
	target := e.captureTarget(file, be.Left)
	switch op {
	case ast.KindEqualsToken:
		e.buf.WriteString(r.buf.String())
		return fmt.Sprintf("%s = %s", target, right)
	case ast.KindAmpersandAmpersandEqualsToken, ast.KindBarBarEqualsToken, ast.KindQuestionQuestionEqualsToken:
		return e.emitLogicalAssign(op, target, r.buf.String(), right)
	}
	old := e.fresh("o")
	e.line(fmt.Sprintf("const %s = %s;", old, target))
	e.buf.WriteString(r.buf.String())
	return fmt.Sprintf("%s = %s %s %s", target, old, strings.TrimSuffix(opText, "="), right)
}

// emitLogicalAssign lowers `target &&= value`, `||=` or `??=` whose value
// has prerequisite statements pre, and returns the expression's result.
func (e *bunEmitter) emitLogicalAssign(op ast.Kind, target, pre, right string) string {
	tmp := e.fresh("t")
	test := map[ast.Kind]string{ast.KindAmpersandAmpersandEqualsToken: tmp, ast.KindBarBarEqualsToken: "!" + tmp}[op]
	if test == "" {
		test = fmt.Sprintf("%s === null || %s === undefined", tmp, tmp)
	}
	e.line(fmt.Sprintf("let %s = %s;", tmp, target))
	e.line(fmt.Sprintf("if (%s) {", test))
	e.buf.WriteString(pre)
	e.line(fmt.Sprintf("  %s = %s = %s;", tmp, target, right))
	e.line("}")
	return tmp
}

// captureTarget renders an assignment target whose receiver and key are
// evaluated now, into temps, so later statements cannot redirect it. An
// identifier or a destructuring pattern stays as written.
func (e *bunEmitter) captureTarget(file *ast.SourceFile, left *ast.Node) string {
	left = ast.SkipParentheses(left)
	hold := func(n *ast.Node) string {
		v := e.emitExpr(file, n)
		if n.Kind == ast.KindThisKeyword || isLiteral(n) {
			return v
		}
		tmp := e.fresh("hold")
		e.line(fmt.Sprintf("const %s = %s;", tmp, v))
		return tmp
	}
	switch {
	case ast.IsPropertyAccessExpression(left) && left.Expression().Kind != ast.KindSuperKeyword:
		return hold(left.Expression()) + "." + left.Name().Text()
	case left.Kind == ast.KindElementAccessExpression && left.Expression().Kind != ast.KindSuperKeyword:
		recv := hold(left.Expression())
		return fmt.Sprintf("%s[%s]", recv, hold(left.AsElementAccessExpression().ArgumentExpression))
	}
	return e.emitExpr(file, left)
}
