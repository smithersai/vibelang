package nativeemit

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

func (e *nativeEmitter) emitExpr(file *ast.SourceFile, expr *ast.Node) string {
	if expr == nil {
		return ""
	}
	expr = ast.SkipParentheses(expr)
	if left, handler := vibelangaot.CatchExprParts(expr); left != nil {
		return e.emitCatchExprC(file, left, handler)
	}
	if op := vibelangaot.TryOpKind(expr); op == "all" {
		return e.emitParallelAllC(file, expr)
	}
	if vibelangaot.IsTryExpr(expr) {
		return e.emitTryExprC(file, vibelangaot.TryOperandOf(expr), false)
	}
	switch expr.Kind {
	case ast.KindConditionalExpression:
		ce := expr.AsConditionalExpression()
		return fmt.Sprintf("(%s ? %s : %s)", e.emitExpr(file, ce.Condition), e.emitExpr(file, ce.WhenTrue), e.emitExpr(file, ce.WhenFalse))
	case ast.KindTemplateExpression:
		return e.emitTemplateC(file, expr.AsTemplateExpression())
	case ast.KindNewExpression:
		return e.emitNewStructC(file, expr.AsNewExpression())
	case ast.KindBinaryExpression:
		return e.emitBinaryC(file, expr.AsBinaryExpression())
	case ast.KindPrefixUnaryExpression:
		pe := expr.AsPrefixUnaryExpression()
		return fmt.Sprintf("%s(%s)", vibelangaot.SourceSlice(file, expr)[:len(vibelangaot.SourceSlice(file, expr))-len(vibelangaot.SourceSlice(file, pe.Operand))], e.emitExpr(file, pe.Operand))
	case ast.KindCallExpression:
		return e.emitCallC(file, expr)
	case ast.KindPropertyAccessExpression:
		if expr.Name().Text() == "length" && e.inferExprTSType(file, expr.Expression()) == "string" {
			return fmt.Sprintf("((int64_t)strlen(%s))", e.emitExpr(file, expr.Expression()))
		}
		return fmt.Sprintf("%s.%s", e.emitExpr(file, expr.Expression()), expr.Name().Text())
	case ast.KindStringLiteral:
		return fmt.Sprintf("%q", expr.Text())
	}
	return vibelangaot.SourceSlice(file, expr)
}

func (e *nativeEmitter) emitBinaryC(file *ast.SourceFile, be *ast.BinaryExpression) string {
	op := vibelangaot.SourceSlice(file, be.OperatorToken)
	lhs := e.emitExpr(file, be.Left)
	rhs := e.emitExpr(file, be.Right)
	// Match JavaScript's `x | 0` signed 32-bit integer truncation bit-for-bit!
	if op == "|" && strings.TrimSpace(rhs) == "0" {
		return fmt.Sprintf("((int64_t)(int32_t)(%s))", lhs)
	}
	isStr := e.inferExprTSType(file, be.Left) == "string" || e.inferExprTSType(file, be.Right) == "string"
	switch op {
	case "===":
		if isStr {
			return fmt.Sprintf("(strcmp(%s, %s) == 0)", lhs, rhs)
		}
		return fmt.Sprintf("(%s == %s)", lhs, rhs)
	case "!==":
		if isStr {
			return fmt.Sprintf("(strcmp(%s, %s) != 0)", lhs, rhs)
		}
		return fmt.Sprintf("(%s != %s)", lhs, rhs)
	default:
		return fmt.Sprintf("(%s %s %s)", lhs, op, rhs)
	}
}

// emitTemplateC lowers a template literal to a freshly allocated string
// that holds every part, so its length is never bounded and no later
// template overwrites it.
func (e *nativeEmitter) emitTemplateC(file *ast.SourceFile, te *ast.TemplateExpression) string {
	parts := e.fresh("tp")
	var items []string
	if head := te.Head.Text(); head != "" {
		items = append(items, cQuote(head))
	}
	for _, span := range te.TemplateSpans.Nodes {
		ts := span.AsTemplateSpan()
		items = append(items, e.cString(file, ts.Expression))
		if lit := ts.Literal.Text(); lit != "" {
			items = append(items, cQuote(lit))
		}
	}
	if len(items) == 0 {
		return `""`
	}
	e.line(fmt.Sprintf("const char *%s[%d] = { %s };", parts, len(items), strings.Join(items, ", ")))
	return fmt.Sprintf("vibe_concat(%d, %s)", len(items), parts)
}

// cString returns a C expression for the JavaScript string form of expr,
// declaring any scratch buffer it formats into.
func (e *nativeEmitter) cString(file *ast.SourceFile, expr *ast.Node) string {
	ty := e.inferExprTSType(file, expr)
	val := e.emitExpr(file, expr)
	switch ty {
	case "string":
		return val
	case "boolean":
		return fmt.Sprintf("((%s) ? \"true\" : \"false\")", val)
	case "double":
		buf := e.fresh("db")
		e.line(fmt.Sprintf("char %s[32];", buf))
		return fmt.Sprintf("vibe_double_str(%s, %s)", buf, val)
	}
	buf := e.fresh("ib")
	e.line(fmt.Sprintf("char %s[24];", buf))
	return fmt.Sprintf("vibe_i64_str(%s, (int64_t)(%s))", buf, val)
}

// cQuote renders s as a C string literal.
func cQuote(s string) string {
	return strconv.Quote(s)
}

func (e *nativeEmitter) emitTryExprC(file *ast.SourceFile, op *ast.Node, insideCatch bool) string {
	if op == nil {
		return "0"
	}
	op = ast.SkipParentheses(op)
	if !ast.IsCallExpression(op) {
		return e.emitExpr(file, op)
	}
	calleeName := vibelangaot.CalleeBaseName(op.Expression())
	if ef := e.prog.EffectFnByName[calleeName]; ef != nil {
		var args []string
		if ef.UsesRT || ef.Tier != vibelangaot.TierPure {
			args = append(args, "rt")
		}
		if ef.NeedsEnv {
			args = append(args, "env")
		}
		for _, a := range op.Arguments() {
			args = append(args, e.emitExpr(file, a))
		}
		callStr := fmt.Sprintf("%s(%s)", ef.Name, strings.Join(args, ", "))
		if !ef.CanFail || insideCatch {
			return callStr
		}
		retTS := ef.SuccessTy
		if retTS == "" {
			retTS = vibelangaot.InferReturnType(file, ef.Node)
		}
		tmp := e.fresh("v")
		if cTypeFor(retTS) == "void" {
			e.line(callStr + ";")
		} else {
			e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(retTS), tmp, callStr))
		}
		e.emitFailurePropagateC()
		return tmp
	}
	if ast.IsPropertyAccessExpression(op.Expression()) {
		recv := vibelangaot.SourceSlice(file, op.Expression().Expression())
		method := op.Expression().Name().Text()
		if svcName, ok := e.serviceVars[recv]; ok {
			svc := e.prog.ServiceByName[svcName]
			sig := vibelangaot.FindMethodSig(svc, method)
			var args []string
			args = append(args, fmt.Sprintf("&env->%s", svcName))
			if sig != nil && sig.CanFail {
				args = append(args, "rt")
			}
			for _, a := range op.Arguments() {
				args = append(args, e.emitExpr(file, a))
			}
			callStr := fmt.Sprintf("%s_%s(%s)", svcName, method, strings.Join(args, ", "))
			if sig == nil || !sig.CanFail || insideCatch {
				return callStr
			}
			tmp := e.fresh("v")
			e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(sig.SuccessTy), tmp, callStr))
			e.emitFailurePropagateC()
			return tmp
		}
	}
	return e.emitCallC(file, op)
}

func (e *nativeEmitter) emitFailurePropagateC() {
	z := cZeroFor(e.curRetTy)
	if z == "" {
		e.line("if (__builtin_expect(rt->failed != 0, 0)) return;")
	} else {
		e.line(fmt.Sprintf("if (__builtin_expect(rt->failed != 0, 0)) return %s;", z))
	}
}

func (e *nativeEmitter) emitCatchExprC(file *ast.SourceFile, left *ast.Node, handler *ast.Node) string {
	left = ast.SkipParentheses(left)
	resTy := e.inferExprTSType(file, left)
	resVar := e.fresh("c")
	var valExpr string
	if ast.IsCallExpression(left) {
		valExpr = e.emitTryExprC(file, left, true)
	} else {
		valExpr = e.emitExpr(file, left)
	}
	e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(resTy), resVar, valExpr))
	e.line("if (__builtin_expect(rt->failed != 0, 0)) {")
	e.indent++
	e.line("VibeError _err = rt->err;")
	e.line("vibe_rt_clear(rt);")
	e.emitCatchHandlerC(file, handler, resVar, resTy)
	e.indent--
	e.line("}")
	return resVar
}

func (e *nativeEmitter) emitCatchHandlerC(file *ast.SourceFile, handler *ast.Node, resVar, resTy string) {
	if handler == nil || handler.Body() == nil {
		return
	}
	body := ast.SkipParentheses(handler.Body())
	// Direct match expression inside catch: inspect `$is(ErrorClass, ...)` branches!
	if ast.IsCallExpression(body) && len(body.Arguments()) == 0 {
		fn := ast.SkipParentheses(body.Expression())
		if fn != nil && fn.Kind == ast.KindArrowFunction && fn.Body() != nil && fn.Body().Kind == ast.KindBlock {
			e.emitMatchSwitchC(file, fn.Body(), resVar, resTy)
			return
		}
	}
	e.line(fmt.Sprintf("%s = %s;", resVar, e.emitTypedValueC(file, body, resTy)))
}

func (e *nativeEmitter) emitMatchSwitchC(file *ast.SourceFile, block *ast.Node, resVar, resTy string) {
	first := true
	for _, st := range block.AsBlock().Statements.Nodes {
		if st.Kind != ast.KindBlock || len(st.AsBlock().Statements.Nodes) == 0 {
			continue
		}
		inner := st.AsBlock().Statements.Nodes[0]
		if inner.Kind != ast.KindIfStatement {
			continue
		}
		ifs := inner.AsIfStatement()
		errName := vibelangaot.MatchErrorTarget(ifs.Expression)
		ed := e.prog.ErrorByName[errName]
		if ed == nil {
			continue
		}
		kw := "if"
		if !first {
			kw = "} else if"
		}
		first = false
		e.line(fmt.Sprintf("%s (_err.tag == ERR_%s) {", kw, ed.Name))
		e.indent++
		e.emitMatchArmBodyC(file, ifs.ThenStatement, ed, resVar, resTy)
		e.indent--
	}
	if !first {
		e.line("}")
	}
}

func (e *nativeEmitter) emitMatchArmBodyC(file *ast.SourceFile, stmt *ast.Node, ed *vibelangaot.ErrorDecl, resVar, resTy string) {
	if stmt.Kind == ast.KindBlock {
		for _, s := range stmt.AsBlock().Statements.Nodes {
			if s.Kind == ast.KindBlock {
				e.emitMatchArmBodyC(file, s, ed, resVar, resTy)
				continue
			}
			if s.Kind == ast.KindReturnStatement && s.Expression() != nil {
				raw := e.emitTypedValueC(file, s.Expression(), resTy)
				for _, f := range ed.Fields {
					raw = strings.ReplaceAll(raw, "e."+f.Name, fmt.Sprintf("_err.u.err_%s.%s", ed.Name, f.Name))
				}
				e.line(fmt.Sprintf("%s = %s;", resVar, raw))
			}
		}
	}
}

func (e *nativeEmitter) emitParallelAllC(file *ast.SourceFile, call *ast.Node) string {
	k := e.prog.KernelByCallNode[call]
	if k == nil || len(call.Arguments()) == 0 {
		return "0"
	}
	arr := ast.SkipParentheses(call.Arguments()[0]).AsArrayLiteralExpression()
	count := len(arr.Elements.Nodes)
	tasksVar := e.fresh("tasks")
	e.line(fmt.Sprintf("VibeTask %s[%d];", tasksVar, count))
	for i, el := range arr.Elements.Nodes {
		el = ast.SkipParentheses(el)
		a0, a1 := "0", "0"
		if ast.IsCallExpression(el) {
			if len(el.Arguments()) >= 1 {
				a0 = fmt.Sprintf("(int32_t)(%s)", e.emitExpr(file, el.Arguments()[0]))
			}
			if len(el.Arguments()) >= 2 {
				a1 = fmt.Sprintf("(int32_t)(%s)", e.emitExpr(file, el.Arguments()[1]))
			}
		}
		e.line(fmt.Sprintf("%s[%d] = (VibeTask){ .kernel_id = %d, .a0 = %s, .a1 = %s, .result = 0 };",
			tasksVar, i, k.ID, a0, a1))
	}
	e.line(fmt.Sprintf("vibe_pool_run(&g_pool, %s, %d);", tasksVar, count))
	resArr := e.fresh("par_res")
	e.line(fmt.Sprintf("int64_t %s[%d];", resArr, count))
	e.line(fmt.Sprintf("for (int _pi = 0; _pi < %d; _pi++) %s[_pi] = (int64_t)%s[_pi].result;", count, resArr, tasksVar))
	return resArr
}

func (e *nativeEmitter) emitCallC(file *ast.SourceFile, call *ast.Node) string {
	q := vibelangaot.QualifiedCallee(call.Expression())
	switch {
	case q == "performance.now" && len(call.Arguments()) == 0:
		return "vibe_now_ms()"
	case q == "Number" && len(call.Arguments()) == 1:
		return fmt.Sprintf("vibe_number(%s)", e.emitExpr(file, call.Arguments()[0]))
	case strings.HasSuffix(q, ".startsWith") && len(call.Arguments()) == 1:
		recv := e.emitExpr(file, call.Expression().Expression())
		return fmt.Sprintf("vibe_starts_with(%s, %s)", recv, e.emitExpr(file, call.Arguments()[0]))
	case strings.HasSuffix(q, ".slice") && len(call.Arguments()) == 1:
		recv := e.emitExpr(file, call.Expression().Expression())
		return fmt.Sprintf("(%s + (%s))", recv, e.emitExpr(file, call.Arguments()[0]))
	case q == "console.log":
		return e.emitConsoleLog(file, call.Arguments())
	}
	callee := e.emitExpr(file, call.Expression())
	var args []string
	for _, a := range call.Arguments() {
		args = append(args, e.emitExpr(file, a))
	}
	return fmt.Sprintf("%s(%s)", callee, strings.Join(args, ", "))
}

// emitConsoleLog prints args separated by spaces, each in its JavaScript
// string form, then a newline.
func (e *nativeEmitter) emitConsoleLog(file *ast.SourceFile, args []*ast.Node) string {
	if len(args) == 0 {
		return "putchar('\\n')"
	}
	fmts, vals := make([]string, 0, len(args)), make([]string, 0, len(args))
	for _, a := range args {
		fmts, vals = append(fmts, "%s"), append(vals, e.cString(file, a))
	}
	return fmt.Sprintf("printf(%q, %s)", strings.Join(fmts, " ")+"\n", strings.Join(vals, ", "))
}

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
		return e.inferExprTSType(file, expr.AsConditionalExpression().WhenTrue)
	case ast.KindStringLiteral, ast.KindTemplateExpression, ast.KindNoSubstitutionTemplateLiteral:
		return "string"
	case ast.KindTrueKeyword, ast.KindFalseKeyword:
		return "boolean"
	case ast.KindIdentifier:
		if ty, ok := e.localTypes[expr.Text()]; ok && ty != "" {
			return ty
		}
	case ast.KindPropertyAccessExpression:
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
	case ast.KindBinaryExpression:
		be := expr.AsBinaryExpression()
		if e.inferExprTSType(file, be.Left) == "double" || e.inferExprTSType(file, be.Right) == "double" {
			return "double"
		}
	case ast.KindCallExpression:
		if vibelangaot.QualifiedCallee(expr.Expression()) == "performance.now" {
			return "double"
		}
		name := vibelangaot.CalleeBaseName(expr.Expression())
		if ef := e.prog.EffectFnByName[name]; ef != nil {
			if ef.SuccessTy != "" {
				return ef.SuccessTy
			}
			return vibelangaot.InferReturnType(file, ef.Node)
		}
		if ast.IsPropertyAccessExpression(expr.Expression()) {
			recv := vibelangaot.SourceSlice(file, expr.Expression().Expression())
			if svcName, ok := e.serviceVars[recv]; ok {
				if sig := vibelangaot.FindMethodSig(e.prog.ServiceByName[svcName], expr.Expression().Name().Text()); sig != nil && sig.SuccessTy != "" {
					return sig.SuccessTy
				}
			}
		}
	}
	return "number"
}
