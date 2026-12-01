package vibelang

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// VIP-77 checker rules for `schema` `brand` and `where` refinements:
//   - EK7704: constant literal passed to `.make(...)` provably violates a `where`
//     numeric range, `int` constraint, or regex pattern.
//   - EK7705: `where` refinement predicate performs `try`, `await`, or `throw`.

var (
	EK7704 = message(7704, errorCategory, "Literal {0} violates the `{1}` schema constraint ({2}).")
	EK7705 = message(7705, errorCategory, "`where` refinement predicates must be pure and cannot use `{0}`.")
)

func init() {
	registerDiagnostic(EK7704)
	registerDiagnostic(EK7705)
	fileChecks = append(fileChecks, checkSchemaBrandWhere)
	checker.RegisterDiagnosticsFilterHook(filterImpureWhereDiagnostics)
}

func checkSchemaBrandWhere(c *checker.Checker, file *ast.SourceFile) {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if parser.IsSchemaRefinedPipe(node) {
			checkSchemaFilterPurity(c, node)
		}
		if node.Kind == ast.KindCallExpression {
			checkSchemaMakeLiteral(c, node)
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// checkSchemaFilterPurity checks every synthesized `Schema.makeFilter(...)`
// inside a VIP-77 refined schema pipe for `try`, `await`, or `throw`.
func checkSchemaFilterPurity(c *checker.Checker, pipeCall *ast.Node) {
	for _, arg := range pipeCall.Arguments() {
		if arg.Kind != ast.KindCallExpression || arg.Expression() == nil || arg.Expression().Kind != ast.KindPropertyAccessExpression {
			continue
		}
		if arg.Expression().Name().Text() != "check" {
			continue
		}
		for _, chk := range arg.Arguments() {
			if chk.Kind != ast.KindCallExpression || chk.Expression() == nil || chk.Expression().Kind != ast.KindPropertyAccessExpression {
				continue
			}
			if chk.Expression().Name().Text() == "makeFilter" && len(chk.Arguments()) > 0 {
				checkPureWhereFilter(c, chk.Arguments()[0])
			}
		}
	}
}

func checkPureWhereFilter(c *checker.Checker, fn *ast.Node) {
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		switch {
		case isTry(n):
			report(c, n, EK7705, "try")
			return false
		case n.Kind == ast.KindAwaitExpression || fiberHelper(n) == "$await":
			report(c, n, EK7705, "await")
			return false
		case n.Kind == ast.KindThrowStatement:
			report(c, n, EK7705, "throw")
			return false
		case n.Kind == ast.KindCallExpression && isVibeLangThrowCall(n):
			report(c, n, EK7705, "throw")
			return false
		}
		return n.ForEachChild(visit)
	}
	fn.ForEachChild(visit)
}

func isVibeLangThrowCall(node *ast.Node) bool {
	if node == nil || node.Kind != ast.KindCallExpression {
		return false
	}
	callee := node.Expression()
	return callee != nil && ast.IsIdentifier(callee) && callee.Flags&ast.NodeFlagsReparsed != 0 && callee.Text() == "$throw"
}

// checkSchemaMakeLiteral validates constant literal arguments to `<Schema>.make(lit)`
// or `<Schema>.makeUnsafe(lit)` against declared `int`, range, and regex constraints.
func checkSchemaMakeLiteral(c *checker.Checker, call *ast.Node) {
	callee := call.Expression()
	if callee == nil || callee.Kind != ast.KindPropertyAccessExpression {
		return
	}
	method := callee.Name().Text()
	if (method != "make" && method != "makeUnsafe") || len(call.Arguments()) == 0 {
		return
	}
	arg := unwrapParen(call.Arguments()[0])
	numVal, isNum := staticNumericLiteral(arg)
	strVal, isStr := staticStringLiteral(arg)
	initExpr, schemaName := resolveSchemaInitializer(c, callee.Expression())
	if initExpr == nil {
		return
	}
	if (isNum || isStr) && validateSchemaConstraints(c, arg, schemaName, initExpr, numVal, isNum, strVal, isStr) {
		return
	}
	checkSchemaMakeRuntime(c, call, initExpr, isNum || isStr)
}

func resolveSchemaInitializer(c *checker.Checker, expr *ast.Node) (*ast.Node, string) {
	sym := c.GetSymbolAtLocation(expr)
	if sym == nil {
		return nil, ""
	}
	if sym.Flags()&ast.SymbolFlagsAlias != 0 {
		sym = c.GetAliasedSymbol(sym)
	}
	if sym == nil {
		return nil, ""
	}
	for _, decl := range sym.Declarations() {
		if decl.Kind == ast.KindVariableDeclaration && decl.Initializer() != nil {
			name := ""
			if decl.Name() != nil && ast.IsIdentifier(decl.Name()) {
				name = decl.Name().Text()
			}
			return decl.Initializer(), name
		}
	}
	return nil, ""
}

// validateSchemaConstraints reports EK7704 for the first constraint the
// literal provably violates, and says whether it reported.
func validateSchemaConstraints(c *checker.Checker, arg *ast.Node, schemaName string, initExpr *ast.Node, numVal float64, isNum bool, strVal string, isStr bool) bool {
	base := initExpr
	if parser.IsSchemaRefinedPipe(initExpr) {
		base = initExpr.Expression().Expression()
	}
	if isNum && isSchemaIntExpr(base) && math.Trunc(numVal) != numVal {
		report(c, arg, EK7704, strconv.FormatFloat(numVal, 'f', -1, 64), schemaName, "expected integer")
		return true
	}
	if !parser.IsSchemaRefinedPipe(initExpr) {
		return false
	}
	for _, pipeArg := range initExpr.Arguments() {
		if pipeArg.Kind != ast.KindCallExpression || pipeArg.Expression() == nil || pipeArg.Expression().Kind != ast.KindPropertyAccessExpression {
			continue
		}
		if pipeArg.Expression().Name().Text() != "check" {
			continue
		}
		for _, chk := range pipeArg.Arguments() {
			if validateOneSchemaCheck(c, arg, schemaName, chk, numVal, isNum, strVal, isStr) {
				return true
			}
		}
	}
	return false
}

func validateOneSchemaCheck(c *checker.Checker, arg *ast.Node, schemaName string, chk *ast.Node, numVal float64, isNum bool, strVal string, isStr bool) bool {
	if chk.Kind != ast.KindCallExpression || chk.Expression() == nil || chk.Expression().Kind != ast.KindPropertyAccessExpression || len(chk.Arguments()) == 0 {
		return false
	}
	switch chk.Expression().Name().Text() {
	case "isBetween":
		if !isNum {
			return false
		}
		minVal, maxVal, exclMax, ok := extractBetweenBounds(chk.Arguments()[0])
		if !ok {
			return false
		}
		violates := numVal < minVal || numVal > maxVal || (exclMax && numVal >= maxVal)
		if violates {
			op := ".."
			if exclMax {
				op = "..<"
			}
			desc := strconv.FormatFloat(minVal, 'f', -1, 64) + op + strconv.FormatFloat(maxVal, 'f', -1, 64)
			report(c, arg, EK7704, strconv.FormatFloat(numVal, 'f', -1, 64), schemaName, desc)
			return true
		}
	case "isPattern":
		if !isStr {
			return false
		}
		patText, re, ok := extractRegexPattern(chk.Arguments()[0])
		if ok && !re.MatchString(strVal) {
			report(c, arg, EK7704, strconv.Quote(strVal), schemaName, patText)
			return true
		}
	}
	return false
}

func extractBetweenBounds(obj *ast.Node) (float64, float64, bool, bool) {
	if obj == nil || obj.Kind != ast.KindObjectLiteralExpression {
		return 0, 0, false, false
	}
	var minVal, maxVal float64
	var hasMin, hasMax, exclMax bool
	for _, prop := range obj.AsObjectLiteralExpression().Properties.Nodes {
		if !ast.IsPropertyAssignment(prop) || prop.Name() == nil {
			continue
		}
		switch prop.Name().Text() {
		case "minimum":
			minVal, hasMin = staticNumericLiteral(prop.Initializer())
		case "maximum":
			maxVal, hasMax = staticNumericLiteral(prop.Initializer())
		case "exclusiveMaximum":
			exclMax = prop.Initializer() != nil && prop.Initializer().Kind == ast.KindTrueKeyword
		}
	}
	return minVal, maxVal, exclMax, hasMin && hasMax
}

func extractRegexPattern(node *ast.Node) (string, *regexp.Regexp, bool) {
	if node == nil || node.Kind != ast.KindRegularExpressionLiteral {
		return "", nil, false
	}
	raw := node.Text()
	lastSlash := strings.LastIndexByte(raw, '/')
	if !strings.HasPrefix(raw, "/") || lastSlash <= 0 {
		return "", nil, false
	}
	body := raw[1:lastSlash]
	flags := raw[lastSlash+1:]
	prefix := ""
	if strings.ContainsRune(flags, 'i') {
		prefix += "(?i)"
	}
	if strings.ContainsRune(flags, 'm') {
		prefix += "(?m)"
	}
	if strings.ContainsRune(flags, 's') {
		prefix += "(?s)"
	}
	re, err := regexp.Compile(prefix + body)
	if err != nil {
		return "", nil, false
	}
	return raw, re, true
}

func isSchemaIntExpr(node *ast.Node) bool {
	return node != nil && node.Kind == ast.KindPropertyAccessExpression && node.Name().Text() == "Int"
}

func unwrapParen(node *ast.Node) *ast.Node {
	for node != nil && node.Kind == ast.KindParenthesizedExpression {
		node = node.Expression()
	}
	return node
}

func staticNumericLiteral(node *ast.Node) (float64, bool) {
	node = unwrapParen(node)
	if node == nil {
		return 0, false
	}
	neg := false
	if node.Kind == ast.KindPrefixUnaryExpression && node.AsPrefixUnaryExpression().Operator == ast.KindMinusToken {
		neg = true
		node = unwrapParen(node.AsPrefixUnaryExpression().Operand)
	}
	if node == nil || node.Kind != ast.KindNumericLiteral {
		return 0, false
	}
	v, err := strconv.ParseFloat(strings.ReplaceAll(node.Text(), "_", ""), 64)
	if err != nil {
		return 0, false
	}
	if neg {
		v = -v
	}
	return v, true
}

func staticStringLiteral(node *ast.Node) (string, bool) {
	node = unwrapParen(node)
	if node == nil {
		return "", false
	}
	if node.Kind == ast.KindStringLiteral || node.Kind == ast.KindNoSubstitutionTemplateLiteral {
		return node.Text(), true
	}
	return "", false
}

// filterImpureWhereDiagnostics suppresses redundant secondary errors (EK0401,
// EK0501, EK0502, TS1308, TS2322, TS2345) inside a VIP-77 `where` predicate that
// already reported EK7705.
func filterImpureWhereDiagnostics(c *checker.Checker, file *ast.SourceFile, all []*ast.Diagnostic) []*ast.Diagnostic {
	if !isVibeLangFile(file) {
		return all
	}
	var ek7705 []*ast.Diagnostic
	for _, d := range all {
		if d.Source() == diagnosticSource && d.Code() == 7705 {
			ek7705 = append(ek7705, d)
		}
	}
	if len(ek7705) == 0 {
		return all
	}
	spans := impureWhereFilterSpans(file, ek7705)
	drop := func(d *ast.Diagnostic) bool {
		if d.Source() == diagnosticSource && d.Code() == 7705 {
			return false
		}
		isSecondary := (d.Source() == diagnosticSource && (d.Code() == 102 || d.Code() == 401 || d.Code() == 501 || d.Code() == 502 || d.Code() == 4601 || d.Code() == 4602 || d.Code() == 4603 || d.Code() == 4604)) ||
			(d.Source() == "" && (d.Code() == 1308 || d.Code() == 2322 || d.Code() == 2345))
		if !isSecondary {
			return false
		}
		for _, r := range spans {
			if r.Pos() <= d.Pos() && d.End() <= r.End() {
				return true
			}
		}
		return false
	}
	if !slices.ContainsFunc(all, drop) {
		return all
	}
	return slices.DeleteFunc(slices.Clone(all), drop)
}

func impureWhereFilterSpans(file *ast.SourceFile, ek7705 []*ast.Diagnostic) []core.TextRange {
	var spans []core.TextRange
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if parser.IsSchemaRefinedPipe(node) {
			for _, d := range ek7705 {
				if node.Pos() <= d.Pos() && d.End() <= node.End() {
					spans = append(spans, node.Loc)
					break
				}
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return spans
}
