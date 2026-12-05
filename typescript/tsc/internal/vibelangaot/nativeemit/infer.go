package nativeemit

import (
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// inferExprTSType returns the native value kind of expr: "number" (int64),
// "double", "boolean", "string", "number[]", or a struct or service type.
func (e *nativeEmitter) inferExprTSType(file *ast.SourceFile, expr *ast.Node) string {
	if expr == nil {
		return "number"
	}
	expr = ast.SkipParentheses(expr)
	if vibelangaot.TryOpKind(expr) == "all" {
		return "number[]"
	}
	if vibelangaot.IsTryExpr(expr) {
		if op := vibelangaot.TryOperandOf(expr); op != nil && op != expr {
			return e.inferExprTSType(file, op)
		}
	}
	if left, _ := vibelangaot.CatchExprParts(expr); left != nil && left != expr {
		return e.inferExprTSType(file, left)
	}
	switch expr.Kind {
	case ast.KindConditionalExpression:
		ce := expr.AsConditionalExpression()
		lt, rt := e.inferExprTSType(file, ce.WhenTrue), e.inferExprTSType(file, ce.WhenFalse)
		if lt != rt && isNumeric(lt) && isNumeric(rt) {
			return "double"
		}
		return lt
	case ast.KindStringLiteral, ast.KindTemplateExpression, ast.KindNoSubstitutionTemplateLiteral:
		return "string"
	case ast.KindTrueKeyword, ast.KindFalseKeyword:
		return "boolean"
	case ast.KindNumericLiteral:
		if _, isInt := numericLiteralC(expr.Text()); !isInt {
			return "double"
		}
	case ast.KindIdentifier:
		if ty, ok := e.localTypes[expr.Text()]; ok && ty != "" {
			return ty
		}
	case ast.KindPrefixUnaryExpression:
		return e.inferPrefixType(file, expr.AsPrefixUnaryExpression())
	case ast.KindPostfixUnaryExpression:
		return e.inferExprTSType(file, expr.AsPostfixUnaryExpression().Operand)
	case ast.KindPropertyAccessExpression:
		return e.inferPropertyType(file, expr)
	case ast.KindBinaryExpression:
		return e.inferBinaryType(file, expr.AsBinaryExpression())
	case ast.KindCallExpression:
		return e.inferCallType(file, expr)
	}
	return "number"
}

func (e *nativeEmitter) inferPrefixType(file *ast.SourceFile, pe *ast.PrefixUnaryExpression) string {
	switch pe.Operator {
	case ast.KindExclamationToken:
		return "boolean"
	case ast.KindTildeToken:
		return "number"
	case ast.KindMinusToken:
		if isZeroLiteral(pe.Operand) {
			return "double"
		}
	}
	return e.inferExprTSType(file, pe.Operand)
}

func (e *nativeEmitter) inferPropertyType(file *ast.SourceFile, expr *ast.Node) string {
	if expr.Name().Text() == "length" {
		return "number"
	}
	recvTy := e.inferExprTSType(file, expr.Expression())
	prop := expr.Name().Text()
	for _, f := range e.structTypes[recvTy] {
		if f.Name == prop && f.TypeText != "" {
			return f.TypeText
		}
	}
	return "number"
}

func (e *nativeEmitter) inferBinaryType(file *ast.SourceFile, be *ast.BinaryExpression) string {
	op := be.OperatorToken.Kind
	switch {
	case isComparison(op) || op == ast.KindAmpersandAmpersandToken || op == ast.KindBarBarToken:
		return "boolean"
	case isInt32Operator(op):
		return "number"
	case op == ast.KindEqualsToken:
		return e.inferExprTSType(file, be.Left)
	}
	lt, rt := e.inferExprTSType(file, be.Left), e.inferExprTSType(file, be.Right)
	switch {
	case (op == ast.KindPlusToken || op == ast.KindPlusEqualsToken) && (lt == "string" || rt == "string"):
		return "string"
	case lt == "double" || rt == "double":
		return "double"
	}
	return "number"
}

func (e *nativeEmitter) inferCallType(file *ast.SourceFile, expr *ast.Node) string {
	q := vibelangaot.QualifiedCallee(expr.Expression())
	if pf := e.prog.PlainFnByName[q]; pf != nil && pf.ReturnType != "" {
		return pf.ReturnType
	}
	switch {
	case q == "performance.now" && !e.isUserBinding(expr.Expression()):
		return "double"
	case q == "Number" && len(expr.Arguments()) == 1 && !e.isUserBinding(expr.Expression()):
		if ty := e.inferExprTSType(file, expr.Arguments()[0]); ty == "double" {
			return "double"
		}
		return "number"
	}
	if callee := expr.Expression(); ast.IsPropertyAccessExpression(callee) && e.inferExprTSType(file, callee.Expression()) == "string" {
		switch callee.Name().Text() {
		case "slice":
			return "string"
		case "startsWith":
			return "boolean"
		}
	}
	name := vibelangaot.CalleeBaseName(expr.Expression())
	if ef := e.prog.EffectFnByName[name]; ef != nil {
		if ef.SuccessTy != "" {
			return ef.SuccessTy
		}
		return vibelangaot.InferReturnType(file, ef.Node)
	}
	for _, pf := range e.prog.PlainFns {
		if pf.Name == name && pf.ReturnType != "" {
			return pf.ReturnType
		}
	}
	if ast.IsPropertyAccessExpression(expr.Expression()) {
		recv := vibelangaot.SourceSlice(file, expr.Expression().Expression())
		if svcName, ok := e.serviceVars[recv]; ok {
			if sig := vibelangaot.FindMethodSig(e.prog.ServiceByName[svcName], expr.Expression().Name().Text()); sig != nil && sig.SuccessTy != "" {
				return sig.SuccessTy
			}
		}
	}
	return "number"
}

// numericLiteralC returns the C spelling of a JavaScript numeric literal and
// whether its value is an integer the int64 representation holds exactly.
func numericLiteralC(text string) (string, bool) {
	clean := strings.ReplaceAll(text, "_", "")
	if v, err := strconv.ParseInt(clean, 0, 64); err == nil && v <= 1<<53 && v >= -(1<<53) {
		return strconv.FormatInt(v, 10), true
	}
	if strings.HasPrefix(clean, "0") && len(clean) > 1 && strings.ContainsAny(clean[1:2], "xXoObB") {
		if u, err := strconv.ParseUint(clean, 0, 64); err == nil {
			return strconv.FormatFloat(float64(u), 'e', -1, 64), false
		}
	}
	v, err := strconv.ParseFloat(clean, 64)
	if err != nil {
		return clean, false
	}
	if v == float64(int64(v)) && v <= 1<<53 && v >= -(1<<53) {
		return strconv.FormatInt(int64(v), 10), true
	}
	return strconv.FormatFloat(v, 'e', -1, 64), false
}

// isComparison reports whether op yields a boolean from two operands.
func isComparison(op ast.Kind) bool {
	switch op {
	case ast.KindEqualsEqualsEqualsToken, ast.KindExclamationEqualsEqualsToken, ast.KindEqualsEqualsToken,
		ast.KindExclamationEqualsToken, ast.KindLessThanToken, ast.KindGreaterThanToken,
		ast.KindLessThanEqualsToken, ast.KindGreaterThanEqualsToken:
		return true
	}
	return false
}

// isInt32Operator reports whether op converts its operands with ToInt32.
func isInt32Operator(op ast.Kind) bool {
	switch op {
	case ast.KindAmpersandToken, ast.KindBarToken, ast.KindCaretToken, ast.KindLessThanLessThanToken,
		ast.KindGreaterThanGreaterThanToken, ast.KindGreaterThanGreaterThanGreaterThanToken:
		return true
	}
	return false
}
