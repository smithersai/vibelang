package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// emitAssign lowers `target op value`. Source evaluation reads the target's
// object and key, and for a compound operator the target's old value, before
// the right-hand side runs. When lowering the right-hand side emits
// statements (an effect call and its failure check), those reads move into
// temporaries above them, so the write lands where the source put it.
func (e *bunEmitter) emitAssign(file *ast.SourceFile, be *ast.BinaryExpression) string {
	op := be.OperatorToken.Kind
	opText := scanner.TokenToString(op)
	r := e.sub()
	r.indent = e.indent
	right := r.emitExpr(file, be.Right)
	target := ast.SkipParentheses(be.Left)
	captured := target.Kind == ast.KindIdentifier || target.Kind == ast.KindElementAccessExpression ||
		target.Kind == ast.KindPropertyAccessExpression
	if r.buf.Len() == 0 || !captured || ast.IsLogicalOrCoalescingAssignmentOperator(op) || target.Flags&ast.NodeFlagsOptionalChain != 0 {
		left := e.emitExpr(file, be.Left)
		e.buf.WriteString(r.buf.String())
		return fmt.Sprintf("%s %s %s", left, opText, right)
	}
	hold := func(value string) string {
		tmp := e.fresh("hold")
		e.line(fmt.Sprintf("const %s = %s;", tmp, value))
		return tmp
	}
	ref := ""
	switch target.Kind {
	case ast.KindElementAccessExpression:
		object, key := hold(e.emitExpr(file, target.Expression())), target.AsElementAccessExpression().ArgumentExpression
		if isLiteral(key) {
			ref = fmt.Sprintf("%s[%s]", object, e.text(file, key))
		} else {
			ref = fmt.Sprintf("%s[%s]", object, hold(e.emitExpr(file, key)))
		}
	case ast.KindPropertyAccessExpression:
		ref = hold(e.emitExpr(file, target.Expression())) + "." + target.Name().Text()
	default:
		ref = target.Text()
	}
	if op == ast.KindEqualsToken {
		e.buf.WriteString(r.buf.String())
		return fmt.Sprintf("%s = %s", ref, right)
	}
	old := hold(ref)
	e.buf.WriteString(r.buf.String())
	return fmt.Sprintf("%s = %s %s %s", ref, old, strings.TrimSuffix(opText, "="), right)
}
