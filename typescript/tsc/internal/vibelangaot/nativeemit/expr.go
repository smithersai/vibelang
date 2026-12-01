package nativeemit

import (
	"fmt"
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
		return e.emitConditionalC(file, expr)
	case ast.KindTemplateExpression:
		return e.emitTemplateC(file, expr.AsTemplateExpression())
	case ast.KindNewExpression:
		return e.emitNewStructC(file, expr.AsNewExpression())
	case ast.KindBinaryExpression:
		return e.emitBinaryC(file, expr)
	case ast.KindPrefixUnaryExpression:
		return e.emitPrefixC(file, expr)
	case ast.KindPostfixUnaryExpression:
		return e.emitPostfixC(file, expr)
	case ast.KindCallExpression:
		return e.emitCallC(file, expr)
	case ast.KindPropertyAccessExpression:
		return e.emitPropertyC(file, expr)
	case ast.KindElementAccessExpression:
		return e.emitIndexC(file, expr)
	case ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral:
		if hasNUL(expr.Text()) {
			return e.refuse(file, expr, refuseNUL)
		}
		return cQuote(expr.Text())
	case ast.KindNumericLiteral:
		c, _ := numericLiteralC(expr.Text())
		return c
	case ast.KindIdentifier, ast.KindTrueKeyword, ast.KindFalseKeyword:
		return vibelangaot.SourceSlice(file, expr)
	}
	return e.refuse(file, expr, "the native preview has no lowering for this expression; compile this program with --target=bun")
}

// emitPropertyC lowers a string's length in UTF-16 code units, as
// JavaScript counts it, and a field of a struct value.
func (e *nativeEmitter) emitPropertyC(file *ast.SourceFile, expr *ast.Node) string {
	recvTy := e.inferExprTSType(file, expr.Expression())
	if expr.Name().Text() == "length" && recvTy == "string" {
		return fmt.Sprintf("vibe_utf16_len(%s)", e.emitExpr(file, expr.Expression()))
	}
	if _, isStruct := e.structTypes[recvTy]; !isStruct {
		return e.refuse(file, expr, "the native preview reads properties only of strings and data structs")
	}
	return fmt.Sprintf("%s.%s", e.emitExpr(file, expr.Expression()), expr.Name().Text())
}

// emitTemplateC lowers a template literal to a freshly allocated string
// that holds every part, so its length is never bounded and no later
// template overwrites it.
func (e *nativeEmitter) emitTemplateC(file *ast.SourceFile, te *ast.TemplateExpression) string {
	var parts []*ast.Node
	var items []string
	head := te.Head.Text()
	nul := hasNUL(head)
	for _, span := range te.TemplateSpans.Nodes {
		parts = append(parts, span.AsTemplateSpan().Expression)
		nul = nul || hasNUL(span.AsTemplateSpan().Literal.Text())
	}
	if nul {
		return e.refuse(file, te.AsNode(), refuseNUL)
	}
	strs := e.emitOrdered(file, parts, true)
	if head != "" {
		items = append(items, cQuote(head))
	}
	for i, span := range te.TemplateSpans.Nodes {
		items = append(items, strs[i])
		if lit := span.AsTemplateSpan().Literal.Text(); lit != "" {
			items = append(items, cQuote(lit))
		}
	}
	return fmt.Sprintf("vibe_concat(%d, (const char *[]){ %s })", len(items), strings.Join(items, ", "))
}

// cString returns a C expression for the JavaScript string form of expr.
// Numbers format into a compound-literal buffer, so no setup line is needed.
func (e *nativeEmitter) cString(file *ast.SourceFile, expr *ast.Node) string {
	return e.stringOf(file, expr, e.inferExprTSType(file, expr), e.emitExpr(file, expr), false)
}

// stringOf returns the string form of val, the emitted value of expr of
// kind ty. forLog selects console.log's form, which alone spells a negative
// zero double as -0.
func (e *nativeEmitter) stringOf(file *ast.SourceFile, expr *ast.Node, ty, val string, forLog bool) string {
	switch ty {
	case "string":
		return val
	case "boolean":
		return fmt.Sprintf("((%s) ? \"true\" : \"false\")", val)
	case "double":
		if forLog {
			return fmt.Sprintf("vibe_double_log_str((char[40]){0}, %s)", val)
		}
		return fmt.Sprintf("vibe_double_str((char[40]){0}, %s)", val)
	case "number":
		return fmt.Sprintf("vibe_i64_str((char[24]){0}, (int64_t)(%s))", val)
	}
	return e.refuse(file, expr, "the native preview prints only strings, numbers and booleans")
}

// emitConditionalC lowers c ? a : b with c tested for truthiness. Integer
// and double branches meet as a double; other mixed kinds are refused.
func (e *nativeEmitter) emitConditionalC(file *ast.SourceFile, expr *ast.Node) string {
	ce := expr.AsConditionalExpression()
	cond := e.condC(file, ce.Condition, "a conditional expression", false)
	lt, rt := e.inferExprTSType(file, ce.WhenTrue), e.inferExprTSType(file, ce.WhenFalse)
	l := e.pureExpr(file, ce.WhenTrue, "a conditional branch")
	r := e.pureExpr(file, ce.WhenFalse, "a conditional branch")
	switch {
	case lt == rt:
	case isNumeric(lt) && isNumeric(rt):
		l, r = fmt.Sprintf("((double)(%s))", l), fmt.Sprintf("((double)(%s))", r)
	default:
		return e.refuse(file, expr, "the native preview lowers a conditional expression only when both branches have the same kind")
	}
	return fmt.Sprintf("(%s ? %s : %s)", cond, l, r)
}

// cQuote renders s as a C string literal. Every byte outside printable
// ASCII, and every quote, backslash and question mark, is a three-digit
// octal escape, which C never extends into the following characters.
func cQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 0x20 && c < 0x7f && c != '"' && c != '\\' && c != '?' {
			b.WriteByte(c)
			continue
		}
		fmt.Fprintf(&b, "\\%03o", c)
	}
	b.WriteByte('"')
	return b.String()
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
		args = append(args, e.coercedArgs(file, op, ef.Params)...)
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
			if sig != nil {
				args = append(args, e.coercedArgs(file, op, sig.Params)...)
			} else {
				args = append(args, e.emitOrdered(file, op.Arguments(), false)...)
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
			errVar := ""
			if params := handler.Parameters(); len(params) == 1 && params[0].Name().Kind == ast.KindIdentifier {
				errVar = params[0].Name().Text()
			}
			e.emitMatchSwitchC(file, fn.Body(), errVar, resVar, resTy)
			return
		}
	}
	e.line(fmt.Sprintf("%s = %s;", resVar, e.emitTypedValueC(file, body, resTy)))
}

func (e *nativeEmitter) emitMatchSwitchC(file *ast.SourceFile, block *ast.Node, errVar, resVar, resTy string) {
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
		if errVar != "" {
			e.localTypes[errVar] = ed.Name
			e.line(fmt.Sprintf("%s %s = _err.u.err_%s;", ed.Name, errVar, ed.Name))
			e.line(fmt.Sprintf("(void)%s;", errVar))
		}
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
				e.line(fmt.Sprintf("%s = %s;", resVar, e.emitTypedValueC(file, s.Expression(), resTy)))
			}
		}
	}
}

func (e *nativeEmitter) emitParallelAllC(file *ast.SourceFile, call *ast.Node) string {
	k := e.prog.KernelByCallNode[call]
	if k == nil || len(call.Arguments()) == 0 {
		return e.refuse(file, call, "the native preview runs try.all only over calls proven to be a parallel kernel")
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
				a0 = fmt.Sprintf("vibe_exact_i32(%s)", e.coerceC(file, el.Arguments()[0], "number"))
			}
			if len(el.Arguments()) >= 2 {
				a1 = fmt.Sprintf("vibe_exact_i32(%s)", e.coerceC(file, el.Arguments()[1], "number"))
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
