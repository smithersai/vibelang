package bunemit

import (
	"cmp"
	"fmt"
	"regexp"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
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
		e.emitThrowStmt(file, throwArg)
		return e.curZero
	}
	if op := vibelangaot.TryOpKind(expr); op != "" {
		return e.emitTryOp(file, op, expr)
	}
	switch {
	case vibelangaot.IsTryExpr(expr):
		return e.emitRun(file, vibelangaot.TryOperandOf(expr), true)
	case vibelangaot.IsEffectBlock(expr):
		return e.emitCold(file, expr)
	case vibelangaot.IsIntrinsicCall(expr, "$is") && len(expr.Arguments()) == 2:
		return e.emitIsCheck(file, expr.Arguments()[0], expr.Arguments()[1])
	case vibelangaot.IsIntrinsicCall(expr, "$noMatch"):
		return "(() => { throw new Error(\"non-exhaustive match\"); })()"
	case vibelangaot.IsNamedCall(expr, "runSync") || vibelangaot.IsNamedCall(expr, "runPromise"):
		return e.emitRunEntry(file, expr)
	case vibelangaot.IsNamedCall(expr, "succeed") && len(expr.Arguments()) == 1:
		return e.emitExpr(file, expr.Arguments()[0])
	case ast.IsCallExpression(expr):
		return e.emitOrdinaryCall(file, expr)
	case expr.Kind == ast.KindAwaitExpression:
		return "await " + e.emitExpr(file, expr.Expression())
	case expr.Kind == ast.KindBinaryExpression:
		be := expr.AsBinaryExpression()
		left := e.emitExpr(file, be.Left)
		return fmt.Sprintf("%s %s %s", left, scanner.TokenToString(be.OperatorToken.Kind), e.emitExpr(file, be.Right))
	case expr.Kind == ast.KindParenthesizedExpression:
		return "(" + e.emitExpr(file, expr.Expression()) + ")"
	case expr.Kind == ast.KindArrowFunction && expr.Body() != nil:
		return e.emitNestedArrow(file, expr)
	case expr.Flags&ast.NodeFlagsReparsed == 0 && hasNode(expr, runsEffect):
		return e.splice(file, expr)
	}
	return e.text(file, expr)
}

// emitRun lowers the effect op so that it executes in place and returns the
// expression naming its value. With propagate, a failure returns from the
// enclosing function. Without it, the caller inspects $rt.failed itself.
func (e *bunEmitter) emitRun(file *ast.SourceFile, op *ast.Node, propagate bool) string {
	if op == nil {
		return "undefined"
	}
	op = ast.SkipParentheses(op)
	var args []*ast.Node
	name, v := "", ""
	if ast.IsCallExpression(op) {
		args, name = op.Arguments(), vibelangaot.CalleeBaseName(op.Expression())
	}
	site, escaped := e.cold[op]
	left, handler := vibelangaot.CatchExprParts(op)
	ret := func(s *bunEmitter, arg *ast.Node) { s.line(fmt.Sprintf("return %s;", s.emitRun(file, arg, true))) }
	switch {
	case op.Kind == ast.KindIdentifier && e.prog.ServiceByName[op.Text()] != nil:
		return e.env + "." + op.Text()
	case vibelangaot.IsEffectBlock(op):
		v = e.iife(func(s *bunEmitter) { s.emitStmts(file, op.Body()) })
	case left != nil:
		v = e.emitCatchExpr(file, left, handler)
	case name == "sleep" && len(args) == 1:
		e.line(fmt.Sprintf("await $sleepMs(%s);", e.emitExpr(file, args[0])))
		return "undefined"
	case (name == "sync" || name == "succeed") && len(args) == 1:
		return e.emitEffectArgInline(file, op)
	case name == "fail" && len(args) == 1:
		e.emitZeroAllocFail(file, args[0])
		v = e.curZero
	case name == "scoped" && len(args) == 1:
		v = e.iife(func(s *bunEmitter) { s.emitScopedBody(file, args[0]) })
	case name == "acquireRelease" && len(args) == 2:
		return e.emitAcquireRelease(file, args[0], args[1], propagate)
	case name == "ensuring" && len(args) == 2:
		v = e.iife(func(s *bunEmitter) {
			s.emitScopeFrame(func() { s.emitFinalizer(file, args[1], "", ""); ret(s, args[0]) })
		})
	case name == "provide" && len(args) == 2:
		eff, layer, saved := args[0], args[1], e.env
		if q := vibelangaot.QualifiedCallee(eff); strings.HasPrefix(q, "Layer.") || e.layerInit[q] != nil {
			eff, layer = layer, eff
		}
		e.env = e.emitEnvOverride(file, layer)
		v = e.emitRun(file, eff, false)
		e.env = saved
	case (name == "uninterruptible" || name == "interruptible" || name == "restore") && len(args) == 1:
		v = e.iife(func(s *bunEmitter) { s.emitMask(name, func() { ret(s, args[0]) }) })
	case escaped && site.FnName != "effect" && e.prog.EffectFnByName[site.FnName] == nil:
		v = e.fresh("fx")
		run := "$bridgeSync"
		if e.curFn != nil && e.curFn.Tier == vibelangaot.TierAsync {
			run = "await $bridgeAsync"
		}
		raw := make([]string, 0, len(args))
		for _, a := range args {
			raw = append(raw, e.text(file, a))
		}
		e.line(fmt.Sprintf("const %s = %s($rt, %s(%s));", v, run, e.text(file, op.Expression()), strings.Join(raw, ", ")))
	case ast.IsCallExpression(op):
		return e.emitTriedCall(file, op, !propagate)
	case op.Flags&ast.NodeFlagsVibeLangTry != 0:
		return strings.TrimPrefix(e.text(file, op), "try ")
	default:
		v = e.fresh("v")
		e.line(fmt.Sprintf("const %s = $force($rt, %s, %s);", v, e.env, e.emitExpr(file, op)))
	}
	if propagate {
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
	}
	return v
}

// effectArgs renders the argument list of a call to compiled effect function
// ef, led by the runtime context and environment it takes.
func (e *bunEmitter) effectArgs(file *ast.SourceFile, ef *vibelangaot.EffectFn, rt, env string, nodes []*ast.Node) string {
	var args []string
	if ef.UsesRT || ef.Tier != vibelangaot.TierPure {
		args = append(args, rt)
	}
	if ef.NeedsEnv && len(e.prog.Services) > 0 {
		args = append(args, env)
	}
	for _, a := range nodes {
		args = append(args, e.emitExpr(file, a))
	}
	return strings.Join(args, ", ")
}

func (e *bunEmitter) emitTriedCall(file *ast.SourceFile, call *ast.Node, insideCatch bool) string {
	callExpr, canFail := "", false
	if ef := e.prog.EffectFnByName[vibelangaot.CalleeBaseName(call.Expression())]; ef != nil {
		// Direct call to a compiled Effect function.
		args := e.effectArgs(file, ef, "$rt", e.env, call.Arguments())
		callExpr, canFail = fmt.Sprintf("%s(%s)", ef.Name, args), ef.CanFail
		cyclic := e.curFn != nil && e.reaches(ef.Name, e.curFn.Name, map[string]bool{})
		switch {
		case ef.Tier == vibelangaot.TierAsync:
			callExpr = "await " + callExpr
		case cyclic && e.gen:
			callExpr = fmt.Sprintf("((yield %s$t(%s)) as %s)", ef.Name, args, cmp.Or(ef.SuccessTy, "never"))
		case cyclic:
			// Recurse natively below $MAX_SYNC_DEPTH, else bounce to the heap.
			depth, tmp, bounce := e.fresh("d"), e.fresh("r"), "$Trampoline"
			if zeroValueForType(ef.SuccessTy) == "0" {
				bounce = "$TrampolineNum"
			}
			e.line(fmt.Sprintf("const %s = $rt.syncDepth;", depth))
			e.line(fmt.Sprintf("const %s = %s >= $MAX_SYNC_DEPTH ? %s($rt, %s$t(%s)) : ($rt.syncDepth = (%s + 1) | 0, %s);", tmp, depth, bounce, ef.Name, args, depth, callExpr))
			e.line(fmt.Sprintf("$rt.syncDepth = %s;", depth))
			callExpr = tmp
		}
	} else if ast.IsPropertyAccessExpression(call.Expression()) {
		// Service method call (e.g. `users.find(id)` or `audit.record(msg)`).
		recv := e.emitExpr(file, call.Expression().Expression())
		method := call.Expression().Name().Text()
		sig := vibelangaot.FindMethodSig(e.prog.ServiceByName[e.serviceVars[recv]], method)
		var args []string
		if canFail = sig != nil && sig.CanFail; canFail {
			args = append(args, "$rt")
		}
		for _, a := range call.Arguments() {
			args = append(args, e.emitExpr(file, a))
		}
		callExpr = fmt.Sprintf("%s.%s(%s)", recv, method, strings.Join(args, ", "))
	} else {
		return e.emitOrdinaryCall(file, call)
	}
	if !canFail || insideCatch {
		return callExpr
	}
	tmp := e.fresh("v")
	e.line(fmt.Sprintf("const %s = %s;", tmp, callExpr))
	e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
	return tmp
}

// emitCatchExpr lowers `left catch handler`. The handler sees a boxed snapshot
// of the failure, so nested failures cannot clobber it (Theorem 1A).
func (e *bunEmitter) emitCatchExpr(file *ast.SourceFile, left *ast.Node, handler *ast.Node) string {
	resVar := e.fresh("c")
	e.line(fmt.Sprintf("let %s = %s;", resVar, e.emitRun(file, left, false)))
	e.line("if ($rt.failed !== 0) {")
	e.indent++
	e.line("const $errTag = $rt.errTag;")
	s := e.sub()
	s.indent = e.indent
	errVar := s.emitCatchHandlerBody(file, handler, resVar)
	if errVar != "" && regexp.MustCompile(`(^|[^\w$.])`+regexp.QuoteMeta(errVar)+`($|[^\w$])`).MatchString(s.buf.String()) {
		e.line(fmt.Sprintf("const %s = $rt.error();", errVar))
	}
	e.line("$rt.clear();")
	e.buf.WriteString(s.buf.String())
	e.indent--
	e.line("}")
	return resVar
}

// emitCatchHandlerBody lowers the handler into resVar and returns the name
// the handler binds the error to.
func (e *bunEmitter) emitCatchHandlerBody(file *ast.SourceFile, handler *ast.Node, resVar string) string {
	if handler == nil || handler.Body() == nil {
		return ""
	}
	errVar := ""
	if len(handler.Parameters()) > 0 {
		errVar = e.text(file, handler.Parameters()[0].Name())
	}
	body := ast.SkipParentheses(handler.Body())
	if body.Kind == ast.KindBlock {
		e.line(fmt.Sprintf("%s = %s;", resVar, e.iife(func(s *bunEmitter) { s.emitStmts(file, body) })))
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
		return errVar
	}
	// Direct match IIFE on the caught error -> inline flat `if ($errTag === $ERR_X)` chain
	// for zero closure allocation, zero error object boxing, and free field loads.
	if ast.IsCallExpression(body) && len(body.Arguments()) == 0 {
		fn := ast.SkipParentheses(body.Expression())
		if fn.Kind == ast.KindArrowFunction && fn.Body() != nil && fn.Body().Kind == ast.KindBlock && e.tryEmitInlineErrorMatch(file, fn.Body(), errVar, resVar) {
			return errVar
		}
	}
	if e.prog.EffectFnByName[vibelangaot.CalleeBaseName(body)] != nil && ast.IsCallExpression(body) {
		e.line(fmt.Sprintf("%s = %s;", resVar, e.emitRun(file, body, true)))
		return errVar
	}
	e.line(fmt.Sprintf("%s = %s;", resVar, e.emitExpr(file, body)))
	return errVar
}

func (e *bunEmitter) tryEmitInlineErrorMatch(file *ast.SourceFile, block *ast.Node, errVar, resVar string) bool {
	type arm struct {
		errName string
		valExpr *ast.Node
	}
	var arms []arm
	blocks := 0
	for _, st := range block.AsBlock().Statements.Nodes {
		if st.Kind == ast.KindBlock {
			blocks++
		}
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
	// Every arm must be a single-value error arm; a default or guarded arm
	// takes the general lowering.
	if len(arms) == 0 || len(arms) != blocks {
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
		if ef := e.prog.EffectFnByName[vibelangaot.CalleeBaseName(el.Expression())]; ef != nil {
			return fmt.Sprintf("Promise.resolve(%s(%s))", ef.Name, e.effectArgs(file, ef, "new $EffectRT()", e.env, el.Arguments()))
		}
	}
	return fmt.Sprintf("Promise.resolve(%s)", e.emitExpr(file, el))
}

func (e *bunEmitter) emitIsCheck(file *ast.SourceFile, target, subject *ast.Node) string {
	subj := e.emitExpr(file, subject)
	// Testing the aliased identifier narrows it for arms that read its fields.
	if orig := e.matchSubj[subj]; orig != "" {
		subj = orig
	}
	if target.Kind == ast.KindIdentifier && (e.prog.ErrorByName[target.Text()] != nil || e.variants[target.Text()]) {
		return fmt.Sprintf("(%s._tag === %q)", subj, target.Text())
	}
	return fmt.Sprintf("$is(%s, %s)", e.text(file, target), subj)
}

func (e *bunEmitter) emitRunEntry(file *ast.SourceFile, call *ast.Node) string {
	if len(call.Arguments()) == 0 {
		return "undefined"
	}
	inner := ast.SkipParentheses(call.Arguments()[0])
	callStr := fmt.Sprintf("$force($RT, $ENV, %s)", e.emitExpr(file, inner))
	tier := vibelangaot.TierPure
	if ast.IsCallExpression(inner) {
		if ef := e.prog.EffectFnByName[vibelangaot.CalleeBaseName(inner.Expression())]; ef != nil {
			callStr, tier = fmt.Sprintf("%s(%s)", ef.Name, e.effectArgs(file, ef, "$RT", "$ENV", inner.Arguments())), ef.Tier
		}
	}
	if vibelangaot.IsNamedCall(call, "runPromise") && tier != vibelangaot.TierAsync {
		return fmt.Sprintf("Promise.resolve(%s)", callStr)
	}
	return callStr
}

func (e *bunEmitter) emitOrdinaryCall(file *ast.SourceFile, call *ast.Node) string {
	// A match IIFE `(() => { ... })()` lowers its `$is(...)` tests in place.
	fn := ast.SkipParentheses(call.Expression())
	if fn.Kind == ast.KindArrowFunction && len(call.Arguments()) == 0 && fn.Body() != nil && fn.Body().Kind == ast.KindBlock {
		return e.iife(func(s *bunEmitter) { s.emitStmts(file, fn.Body()) })
	}
	// An effect function called outside `try` position stays cold.
	if _, escaped := e.cold[call]; escaped && e.prog.EffectFnByName[vibelangaot.CalleeBaseName(fn)] != nil {
		return e.emitCold(file, call)
	}
	args := make([]string, 0, len(call.Arguments()))
	for _, a := range call.Arguments() {
		args = append(args, e.emitExpr(file, a))
	}
	return fmt.Sprintf("%s(%s)", e.emitExpr(file, call.Expression()), strings.Join(args, ", "))
}

func (e *bunEmitter) emitNestedArrow(file *ast.SourceFile, arrow *ast.Node) string {
	params := formatParamsWithTypes(vibelangaot.ExtractParams(file, arrow.Parameters()), nil)
	asyncPrefix := ""
	if ast.GetFunctionFlags(arrow)&ast.FunctionFlagsAsync != 0 {
		asyncPrefix = "async "
	}
	if arrow.Body().Kind != ast.KindBlock {
		return fmt.Sprintf("%s(%s) => %s", asyncPrefix, params, e.emitExpr(file, arrow.Body()))
	}
	s := e.closure(func(s *bunEmitter) {
		s.gen = false
		s.emitStmts(file, arrow.Body())
	})
	return fmt.Sprintf("%s(%s) => {\n%s%s}", asyncPrefix, params, s.buf.String(), strings.Repeat("  ", e.indent))
}
