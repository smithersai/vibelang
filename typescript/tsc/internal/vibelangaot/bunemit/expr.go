package bunemit

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// emitExpr lowers an expression inside Effect or top-level code, emitting any
// prerequisite statements (such as error checks after `try`) into the current
// block and returning the expression string for the result value.
func (e *bunEmitter) emitExpr(file *ast.SourceFile, expr *ast.Node) string {
	if expr == nil {
		return ""
	}
	if left, handler := vibelangaot.CatchExprParts(expr); left != nil {
		return e.emitCatchExpr(file, left, handler)
	}
	if throwArg := vibelangaot.IsThrowExprIIFE(expr); throwArg != nil {
		e.line(fmt.Sprintf("$rt.fail(%s);", e.emitExpr(file, throwArg)))
		e.line(fmt.Sprintf("return %s;", e.curZero))
		return e.curZero
	}
	if op := vibelangaot.TryOpKind(expr); op != "" {
		return e.emitTryOp(file, op, expr)
	}
	if vibelangaot.IsTryExpr(expr) {
		return e.emitTryCallOrValue(file, vibelangaot.TryOperandOf(expr))
	}
	if vibelangaot.IsIntrinsicCall(expr, "$is") && len(expr.Arguments()) == 2 {
		return e.emitIsCheck(file, expr.Arguments()[0], expr.Arguments()[1])
	}
	if vibelangaot.IsIntrinsicCall(expr, "$noMatch") {
		return "(() => { throw new Error(\"non-exhaustive match\"); })()"
	}
	if vibelangaot.IsNamedCall(expr, "runSync") || vibelangaot.IsNamedCall(expr, "runPromise") {
		return e.emitRunEntry(file, expr)
	}
	if vibelangaot.IsNamedCall(expr, "succeed") && len(expr.Arguments()) == 1 {
		return e.emitExpr(file, expr.Arguments()[0])
	}
	if ast.IsCallExpression(expr) {
		return e.emitOrdinaryCall(file, expr)
	}
	if expr.Kind == ast.KindAwaitExpression {
		return "await " + e.emitExpr(file, expr.Expression())
	}
	if expr.Kind == ast.KindBinaryExpression {
		be := expr.AsBinaryExpression()
		return fmt.Sprintf("%s %s %s",
			e.emitExpr(file, be.Left),
			vibelangaot.SourceSlice(file, be.OperatorToken),
			e.emitExpr(file, be.Right))
	}
	if expr.Kind == ast.KindParenthesizedExpression {
		return "(" + e.emitExpr(file, expr.Expression()) + ")"
	}
	if expr.Kind == ast.KindArrowFunction && expr.Body() != nil {
		return e.emitNestedArrow(file, expr)
	}
	return vibelangaot.SourceSlice(file, expr)
}

func (e *bunEmitter) emitTryCallOrValue(file *ast.SourceFile, op *ast.Node) string {
	if op == nil {
		return "undefined"
	}
	op = ast.SkipParentheses(op)
	if op.Kind == ast.KindIdentifier {
		if _, isSvc := e.prog.ServiceByName[op.Text()]; isSvc {
			return "$env." + op.Text()
		}
	}
	if vibelangaot.IsNamedCall(op, "sleep") && len(op.Arguments()) == 1 {
		e.line(fmt.Sprintf("await $sleepMs(%s);", e.emitExpr(file, op.Arguments()[0])))
		return "undefined"
	}
	if vibelangaot.IsNamedCall(op, "sync") && len(op.Arguments()) == 1 {
		return e.emitEffectArgInline(file, op)
	}
	if vibelangaot.IsNamedCall(op, "succeed") && len(op.Arguments()) == 1 {
		return e.emitExpr(file, op.Arguments()[0])
	}
	if vibelangaot.IsNamedCall(op, "fail") && len(op.Arguments()) == 1 {
		e.line(fmt.Sprintf("$rt.fail(%s);", e.emitExpr(file, op.Arguments()[0])))
		e.line(fmt.Sprintf("return %s;", e.curZero))
		return e.curZero
	}
	if ast.IsCallExpression(op) {
		return e.emitTriedCall(file, op, false)
	}
	return e.emitExpr(file, op)
}

func (e *bunEmitter) emitTriedCall(file *ast.SourceFile, call *ast.Node, insideCatch bool) string {
	calleeName := vibelangaot.CalleeBaseName(call.Expression())
	// Direct call to a compiled Effect function
	if ef := e.prog.EffectFnByName[calleeName]; ef != nil {
		var args []string
		if ef.UsesRT || ef.Tier != vibelangaot.TierPure {
			args = append(args, "$rt")
		}
		if ef.NeedsEnv && len(e.prog.Services) > 0 {
			args = append(args, "$env")
		}
		for _, a := range call.Arguments() {
			args = append(args, e.emitExpr(file, a))
		}
		callExpr := fmt.Sprintf("%s(%s)", ef.Name, strings.Join(args, ", "))
		if ef.Tier == vibelangaot.TierAsync {
			callExpr = "await " + callExpr
		}
		if !ef.CanFail || insideCatch {
			return callExpr
		}
		tmp := e.fresh("v")
		e.line(fmt.Sprintf("const %s = %s;", tmp, callExpr))
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
		return tmp
	}
	// Service method call (e.g. `users.find(id)` or `audit.record(msg)`)
	if ast.IsPropertyAccessExpression(call.Expression()) {
		recv := e.emitExpr(file, call.Expression().Expression())
		method := call.Expression().Name().Text()
		svcName := e.serviceVars[recv]
		var sig *vibelangaot.MethodSig
		if svc := e.prog.ServiceByName[svcName]; svc != nil {
			sig = vibelangaot.FindMethodSig(svc, method)
		}
		var args []string
		if sig != nil && sig.CanFail {
			args = append(args, "$rt")
		}
		for _, a := range call.Arguments() {
			args = append(args, e.emitExpr(file, a))
		}
		callExpr := fmt.Sprintf("%s.%s(%s)", recv, method, strings.Join(args, ", "))
		if sig == nil || !sig.CanFail || insideCatch {
			return callExpr
		}
		tmp := e.fresh("v")
		e.line(fmt.Sprintf("const %s = %s;", tmp, callExpr))
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
		return tmp
	}
	return e.emitOrdinaryCall(file, call)
}

func (e *bunEmitter) emitCatchExpr(file *ast.SourceFile, left *ast.Node, handler *ast.Node) string {
	left = ast.SkipParentheses(left)
	resVar := e.fresh("c")
	var valExpr string
	if ast.IsCallExpression(left) {
		valExpr = e.emitTriedCall(file, left, true)
	} else {
		valExpr = e.emitExpr(file, left)
	}
	e.line(fmt.Sprintf("let %s = %s;", resVar, valExpr))
	e.line("if ($rt.failed !== 0) {")
	e.indent++
	e.line("const $errTag = $rt.errTag;")
	e.line("$rt.clear();")
	e.emitCatchHandlerBody(file, handler, resVar)
	e.indent--
	e.line("}")
	return resVar
}

func (e *bunEmitter) emitCatchHandlerBody(file *ast.SourceFile, handler *ast.Node, resVar string) {
	if handler == nil || handler.Body() == nil {
		return
	}
	errVar := "e"
	if len(handler.Parameters()) > 0 {
		errVar = vibelangaot.SourceSlice(file, handler.Parameters()[0].AsParameterDeclaration().Name())
	}
	body := ast.SkipParentheses(handler.Body())
	if body.Kind == ast.KindBlock {
		for _, st := range body.AsBlock().Statements.Nodes {
			if st.Kind == ast.KindReturnStatement && st.Expression() != nil {
				e.line(fmt.Sprintf("%s = %s;", resVar, e.emitExpr(file, st.Expression())))
				continue
			}
			e.emitEffectStmt(file, st)
		}
		return
	}
	// Direct match IIFE on the caught error -> inline flat `if ($errTag === $ERR_X)` chain
	// for zero closure allocation, zero error object boxing, and 100% free field loads!
	if ast.IsCallExpression(body) && len(body.Arguments()) == 0 {
		fn := ast.SkipParentheses(body.Expression())
		if fn != nil && fn.Kind == ast.KindArrowFunction && fn.Body() != nil && fn.Body().Kind == ast.KindBlock {
			if e.tryEmitInlineErrorMatch(file, fn.Body(), errVar, resVar) {
				return
			}
		}
	}
	e.line(fmt.Sprintf("const %s = $rt.errObj;", errVar))
	e.line(fmt.Sprintf("%s = %s;", resVar, e.emitExpr(file, body)))
}

func (e *bunEmitter) tryEmitInlineErrorMatch(file *ast.SourceFile, block *ast.Node, errVar, resVar string) bool {
	type arm struct {
		errName string
		valExpr *ast.Node
	}
	var arms []arm
	for _, st := range block.AsBlock().Statements.Nodes {
		if st.Kind != ast.KindBlock || len(st.AsBlock().Statements.Nodes) == 0 {
			continue
		}
		inner := st.AsBlock().Statements.Nodes[0]
		if inner.Kind != ast.KindIfStatement {
			continue
		}
		ifs := inner.AsIfStatement()
		matchedErr := vibelangaot.MatchErrorTarget(ifs.Expression)
		if _, ok := e.prog.ErrorByName[matchedErr]; !ok {
			continue
		}
		if ifs.ThenStatement.Kind != ast.KindBlock {
			continue
		}
		for _, armStmt := range ifs.ThenStatement.AsBlock().Statements.Nodes {
			if armStmt.Kind == ast.KindBlock {
				for _, innerArm := range armStmt.AsBlock().Statements.Nodes {
					if innerArm.Kind == ast.KindReturnStatement && innerArm.Expression() != nil {
						arms = append(arms, arm{errName: matchedErr, valExpr: innerArm.Expression()})
					}
				}
			} else if armStmt.Kind == ast.KindReturnStatement && armStmt.Expression() != nil {
				arms = append(arms, arm{errName: matchedErr, valExpr: armStmt.Expression()})
			}
		}
	}
	if len(arms) == 0 {
		return false
	}
	for i, a := range arms {
		kw := "if"
		if i > 0 {
			kw = "} else if"
		}
		e.line(fmt.Sprintf("%s ($errTag === $ERR_%s) {", kw, a.errName))
		e.indent++
		valText := e.emitExpr(file, a.valExpr)
		if ed := e.prog.ErrorByName[a.errName]; ed != nil {
			for _, f := range ed.Fields {
				valText = strings.ReplaceAll(valText, errVar+"."+f.Name, fmt.Sprintf("$rt.err_%s_%s", ed.Name, f.Name))
			}
		}
		e.line(fmt.Sprintf("%s = %s;", resVar, valText))
		e.indent--
	}
	e.line("}")
	return true
}

func (e *bunEmitter) emitTryOp(file *ast.SourceFile, op string, call *ast.Node) string {
	if k := e.prog.KernelByCallNode[call]; k != nil && op == "all" && e.opts.Threads != 1 {
		return e.emitParallelAllDispatch(file, k, call)
	}
	arg := ast.SkipParentheses(call.Arguments()[0])
	if arg.Kind == ast.KindArrayLiteralExpression {
		var elems []string
		for _, el := range arg.AsArrayLiteralExpression().Elements.Nodes {
			elems = append(elems, e.emitConcurrentElem(file, el))
		}
		switch op {
		case "all":
			return fmt.Sprintf("await Promise.all([%s])", strings.Join(elems, ", "))
		case "race":
			return fmt.Sprintf("await Promise.race([%s])", strings.Join(elems, ", "))
		case "any":
			return fmt.Sprintf("await Promise.any([%s])", strings.Join(elems, ", "))
		}
	}
	return fmt.Sprintf("await Promise.all(%s)", e.emitExpr(file, arg))
}

func (e *bunEmitter) emitParallelAllDispatch(file *ast.SourceFile, k *vibelangaot.ParallelKernel, call *ast.Node) string {
	arr := ast.SkipParentheses(call.Arguments()[0]).AsArrayLiteralExpression()
	count := len(arr.Elements.Nodes)
	for i, el := range arr.Elements.Nodes {
		el = ast.SkipParentheses(el)
		if ast.IsCallExpression(el) {
			if len(el.Arguments()) >= 1 {
				e.line(fmt.Sprintf("$POOL.taskArgsA[%d] = (%s) | 0;", i, e.emitExpr(file, el.Arguments()[0])))
			}
			if len(el.Arguments()) >= 2 {
				e.line(fmt.Sprintf("$POOL.taskArgsB[%d] = (%s) | 0;", i, e.emitExpr(file, el.Arguments()[1])))
			}
		}
	}
	resVar := e.fresh("par")
	e.line(fmt.Sprintf("const %s = $POOL.runBatch(%d, %d);", resVar, k.ID, count))
	return resVar
}

func (e *bunEmitter) emitConcurrentElem(file *ast.SourceFile, el *ast.Node) string {
	el = ast.SkipParentheses(el)
	if ast.IsCallExpression(el) {
		name := vibelangaot.CalleeBaseName(el.Expression())
		if ef := e.prog.EffectFnByName[name]; ef != nil {
			var args []string
			if ef.Tier != vibelangaot.TierPure {
				args = append(args, "new $EffectRT()")
			}
			if ef.NeedsEnv && len(e.prog.Services) > 0 {
				args = append(args, "$env")
			}
			for _, a := range el.Arguments() {
				args = append(args, e.emitExpr(file, a))
			}
			return fmt.Sprintf("Promise.resolve(%s(%s))", ef.Name, strings.Join(args, ", "))
		}
	}
	return fmt.Sprintf("Promise.resolve(%s)", e.emitExpr(file, el))
}

func (e *bunEmitter) emitIsCheck(file *ast.SourceFile, target, subject *ast.Node) string {
	subj := e.emitExpr(file, subject)
	if target.Kind == ast.KindIdentifier {
		if ed := e.prog.ErrorByName[target.Text()]; ed != nil {
			return fmt.Sprintf("(%s.$tag === $ERR_%s)", subj, ed.Name)
		}
	}
	return fmt.Sprintf("(%s instanceof %s)", subj, vibelangaot.SourceSlice(file, target))
}

func (e *bunEmitter) emitRunEntry(file *ast.SourceFile, call *ast.Node) string {
	if len(call.Arguments()) == 0 {
		return "undefined"
	}
	inner := ast.SkipParentheses(call.Arguments()[0])
	if ast.IsCallExpression(inner) {
		name := vibelangaot.CalleeBaseName(inner.Expression())
		if ef := e.prog.EffectFnByName[name]; ef != nil {
			var args []string
			if ef.UsesRT || ef.Tier != vibelangaot.TierPure {
				args = append(args, "$RT")
			}
			if ef.NeedsEnv && len(e.prog.Services) > 0 {
				args = append(args, "$ENV")
			}
			for _, a := range inner.Arguments() {
				args = append(args, e.emitExpr(file, a))
			}
			callStr := fmt.Sprintf("%s(%s)", ef.Name, strings.Join(args, ", "))
			if vibelangaot.IsNamedCall(call, "runPromise") && ef.Tier != vibelangaot.TierAsync {
				return fmt.Sprintf("Promise.resolve(%s)", callStr)
			}
			return callStr
		}
	}
	return e.emitExpr(file, inner)
}

func (e *bunEmitter) emitOrdinaryCall(file *ast.SourceFile, call *ast.Node) string {
	// Recognize match IIFE `(() => { ... })()` and rewrite `$is(...)` inside!
	fn := ast.SkipParentheses(call.Expression())
	if fn != nil && fn.Kind == ast.KindArrowFunction && len(call.Arguments()) == 0 && fn.Body() != nil && fn.Body().Kind == ast.KindBlock {
		return e.emitInlineMatchIIFE(file, fn)
	}
	callee := e.emitExpr(file, call.Expression())
	var args []string
	for _, a := range call.Arguments() {
		args = append(args, e.emitExpr(file, a))
	}
	return fmt.Sprintf("%s(%s)", callee, strings.Join(args, ", "))
}

func (e *bunEmitter) emitInlineMatchIIFE(file *ast.SourceFile, fn *ast.Node) string {
	var b strings.Builder
	b.WriteString("(() => {\n")
	sub := &bunEmitter{
		prog:        e.prog,
		opts:        e.opts,
		indent:      e.indent + 1,
		tmpSeq:      e.tmpSeq,
		curFn:       e.curFn,
		curZero:     e.curZero,
		serviceVars: e.serviceVars,
	}
	for _, st := range fn.Body().AsBlock().Statements.Nodes {
		sub.emitEffectStmt(file, st)
	}
	e.tmpSeq = sub.tmpSeq
	b.WriteString(sub.buf.String())
	for range e.indent {
		b.WriteString("  ")
	}
	b.WriteString("})()")
	return b.String()
}

func (e *bunEmitter) emitNestedArrow(file *ast.SourceFile, arrow *ast.Node) string {
	ar := arrow.AsArrowFunction()
	params := formatParamsWithTypes(vibelangaot.ExtractParams(file, arrow.Parameters()), nil)
	asyncPrefix := ""
	if ast.GetFunctionFlags(arrow)&ast.FunctionFlagsAsync != 0 {
		asyncPrefix = "async "
	}
	if ar.Body.Kind != ast.KindBlock {
		return fmt.Sprintf("%s(%s) => %s", asyncPrefix, params, e.emitExpr(file, ar.Body))
	}
	sub := &bunEmitter{
		prog:        e.prog,
		opts:        e.opts,
		indent:      e.indent + 1,
		tmpSeq:      e.tmpSeq,
		curFn:       e.curFn,
		curZero:     e.curZero,
		serviceVars: e.serviceVars,
	}
	for _, st := range ar.Body.AsBlock().Statements.Nodes {
		sub.emitEffectStmt(file, st)
	}
	e.tmpSeq = sub.tmpSeq
	return fmt.Sprintf("%s(%s) => {\n%s}", asyncPrefix, params, sub.buf.String())
}
