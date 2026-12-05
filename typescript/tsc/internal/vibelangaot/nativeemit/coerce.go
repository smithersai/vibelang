package nativeemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// condC emits expr where JavaScript tests its truthiness: a boolean as it
// is, an integer against zero, a double against zero and NaN, and a string
// by its first byte, since a native string is never NULL and holds no NUL.
// where names the place for the refusal of a value of any other kind, and
// pure refuses an expression that needs setup lines, as pureExpr does.
func (e *nativeEmitter) condC(file *ast.SourceFile, expr *ast.Node, where string, pure bool) string {
	ty := e.inferExprTSType(file, expr)
	var c string
	if pure {
		c = e.pureExpr(file, expr, where)
	} else {
		c = e.emitExpr(file, expr)
	}
	switch ty {
	case "boolean":
		return c
	case "number":
		return fmt.Sprintf("((%s) != 0)", c)
	case "double":
		return fmt.Sprintf("vibe_truthy_double(%s)", c)
	case "string":
		return fmt.Sprintf("((%s)[0] != '\\0')", c)
	}
	return e.refuse(file, expr, "the native preview tests the truth only of booleans, numbers and strings in "+where)
}

// coerceC emits expr as a value of the native kind targetTS. A double bound
// to an integer number is converted exactly or stops the program, never
// truncated; an integer bound to a double widens. Kinds that do not convert
// are refused.
func (e *nativeEmitter) coerceC(file *ast.SourceFile, expr *ast.Node, targetTS string) string {
	src := e.inferExprTSType(file, expr)
	val := e.emitTypedValueC(file, expr, targetTS)
	return e.coerceValue(file, expr, val, src, targetTS)
}

// coerceValue converts the emitted value val of kind src to targetTS.
func (e *nativeEmitter) coerceValue(file *ast.SourceFile, expr *ast.Node, val, src, targetTS string) string {
	target := strings.TrimSpace(targetTS)
	switch {
	case target == "" || src == target:
		return val
	case cTypeFor(target) == "int64_t" && src == "double":
		return fmt.Sprintf("vibe_exact_i64(%s)", val)
	case cTypeFor(target) == "double" && src == "number":
		return fmt.Sprintf("((double)(%s))", val)
	case cTypeFor(target) == cTypeFor(src):
		return val
	}
	return e.refuse(file, expr, fmt.Sprintf("the native preview cannot pass a %s value where %s is expected", src, target))
}

// hasNUL reports whether s holds a NUL character, which a native string,
// terminated by NUL, cannot carry.
func hasNUL(s string) bool { return strings.IndexByte(s, 0) >= 0 }

const refuseNUL = "the native preview cannot represent a string that holds a NUL character; compile this program with --target=bun"

// emitIndexC lowers xs[k] on a try.all result, whose length is known. An
// integer literal must lie inside the result; an integer index of any other
// form is checked when it runs, and one outside the result, where
// JavaScript reads undefined, stops the program with the runtime refusal.
func (e *nativeEmitter) emitIndexC(file *ast.SourceFile, expr *ast.Node) string {
	recv := ast.SkipParentheses(expr.Expression())
	idx := ast.SkipParentheses(expr.AsElementAccessExpression().ArgumentExpression)
	n, known := 0, false
	if recv.Kind == ast.KindIdentifier {
		n, known = e.arrayLens[recv.Text()]
	}
	const refuseIndex = "the native preview indexes only a try.all result, with an integer inside it"
	switch {
	case !known:
		return e.refuse(file, expr, refuseIndex)
	case idx.Kind == ast.KindNumericLiteral:
		c, isInt := numericLiteralC(idx.Text())
		var k int
		if _, err := fmt.Sscan(c, &k); err != nil || !isInt || k < 0 || k >= n {
			return e.refuse(file, expr, refuseIndex)
		}
		return fmt.Sprintf("%s[%d]", recv.Text(), k)
	case e.inferExprTSType(file, idx) == "number":
		return fmt.Sprintf("%s[vibe_index(%s, %d)]", recv.Text(), e.emitExpr(file, idx), n)
	}
	return e.refuse(file, expr, refuseIndex)
}
