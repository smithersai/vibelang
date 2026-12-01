package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit/rtlib"
)

// emitExpr lowers an expression inside Effect or top-level code, emitting any
// prerequisite statements (such as error checks after `try`) into the current
// block and returning the expression string for the result value.
func (e *bunEmitter) emitExpr(file *ast.SourceFile, expr *ast.Node) string {
	if expr == nil {
		return ""
	}
	if e.plain {
		return e.emitPlain(file, expr)
	}
	if left, handler := vibelangaot.CatchExprParts(expr); left != nil {
		return e.emitCatchExpr(file, left, handler, true)
	}
	if throwArg := vibelangaot.IsThrowExprIIFE(expr); throwArg != nil {
		e.emitThrowStmt(file, throwArg)
		return e.curZero
	}
	if sub, ok := e.subst[expr]; ok {
		return sub
	}
	switch {
	case e.concForm(expr, false) != "":
		return e.emitRun(file, expr, true)
	case vibelangaot.IsTryExpr(expr):
		return e.emitRun(file, vibelangaot.TryOperandOf(expr), true)
	case vibelangaot.IsEffectBlock(expr):
		return e.emitCold(file, expr)
	case vibelangaot.IsIntrinsicCall(expr, "$is") && len(expr.Arguments()) == 2:
		return e.emitIsCheck(file, expr.Arguments()[0], expr.Arguments()[1])
	case vibelangaot.IsIntrinsicCall(expr, "$noMatch"):
		return "(() => { throw new Error(\"non-exhaustive match\"); })()"
	case isRunEntry(expr):
		return e.emitRunEntry(file, expr)
	case vibelangaot.IsNamedCall(expr, "succeed") && len(expr.Arguments()) == 1 && !vibelangaot.DeclaresName(expr.Expression()):
		return e.emitExpr(file, expr.Arguments()[0])
	case ast.IsCallExpression(expr):
		return e.emitOrdinaryCall(file, expr)
	case expr.Kind == ast.KindAwaitExpression:
		return "await " + e.emitExpr(file, expr.Expression())
	case expr.Kind == ast.KindBinaryExpression:
		return e.emitBinary(file, expr.AsBinaryExpression())
	case expr.Kind == ast.KindConditionalExpression && hasNode(expr, e.lowers):
		return e.emitConditional(file, expr.AsConditionalExpression())
	case expr.Kind == ast.KindParenthesizedExpression:
		return "(" + e.emitExpr(file, expr.Expression()) + ")"
	case expr.Kind == ast.KindArrowFunction && expr.Body() != nil:
		return e.emitNestedArrow(file, expr)
	case expr.Flags&ast.NodeFlagsReparsed == 0 && hasNode(expr, e.lowers):
		return e.splice(file, expr)
	}
	return e.text(file, expr)
}

// lowers reports whether n must pass through emitExpr: it runs an effect, is
// a root entry call, or has a precomputed value.
func (e *bunEmitter) lowers(n *ast.Node) bool {
	_, sub := e.subst[n]
	return sub || runsEffect(n) || isRunEntry(n)
}

// isRunEntry reports whether n is a runSync(..) or runPromise(..) root entry.
func isRunEntry(n *ast.Node) bool {
	return (vibelangaot.IsNamedCall(n, "runSync") || vibelangaot.IsNamedCall(n, "runPromise")) && n.Expression().Kind == ast.KindIdentifier
}

// emitRunEntry lowers a root entry call. The runtime's runSync and runPromise
// take an effect value, so a direct call to an effect function becomes its
// cold thunk: arguments evaluate here, the body runs inside the runner.
func (e *bunEmitter) emitRunEntry(file *ast.SourceFile, call *ast.Node) string {
	args := make([]string, 0, len(call.Arguments()))
	for i, a := range call.Arguments() {
		if inner := ast.SkipParentheses(a); i == 0 && e.effectFnCall(inner) != nil {
			args = append(args, e.emitCold(file, inner))
			continue
		}
		args = append(args, e.emitExpr(file, a))
	}
	return fmt.Sprintf("%s(%s)", call.Expression().Text(), strings.Join(args, ", "))
}

// effectFnCall returns the compiled effect function n calls by its bare name, else nil.
func (e *bunEmitter) effectFnCall(n *ast.Node) *vibelangaot.EffectFn {
	if n == nil || !ast.IsCallExpression(n) || ast.SkipParentheses(n.Expression()).Kind != ast.KindIdentifier {
		return nil
	}
	return e.prog.EffectFnByName[vibelangaot.CalleeBaseName(n.Expression())]
}

// emitPlain lowers non-effect code. Nothing runs there, so the only change is
// that an effect value becomes its cold thunk.
func (e *bunEmitter) emitPlain(file *ast.SourceFile, n *ast.Node) string {
	isCold := func(c *ast.Node) bool { return vibelangaot.IsEffectBlock(c) || e.effectFnCall(c) != nil }
	switch {
	case isCold(n):
		return e.emitCold(file, n)
	case n.Flags&ast.NodeFlagsReparsed == 0 && hasNode(n, isCold):
		return e.splice(file, n)
	}
	return e.text(file, n)
}

// plainText lowers a statement or function of non-effect code.
func (e *bunEmitter) plainText(file *ast.SourceFile, n *ast.Node) string {
	s := *e
	s.plain, s.buf = true, strings.Builder{}
	return s.buf.String() + s.emitPlain(file, n)
}

// emitSeq lowers nodes left to right. A value computed before a later node's
// prerequisite statements moves into a temp, so evaluation keeps source order.
func (e *bunEmitter) emitSeq(file *ast.SourceFile, nodes []*ast.Node) []string {
	out := make([]string, len(nodes))
	for i, n := range nodes {
		s := e.sub()
		s.indent = e.indent
		out[i] = s.emitExpr(file, n)
		if s.buf.Len() == 0 {
			continue
		}
		for j, prior := range nodes[:i] {
			if !isLiteral(prior) && prior.Kind != ast.KindSpreadElement && !strings.HasPrefix(out[j], "$hold_") {
				tmp := e.fresh("hold")
				e.line(fmt.Sprintf("const %s = %s;", tmp, out[j]))
				out[j] = tmp
			}
		}
		e.buf.WriteString(s.buf.String())
	}
	return out
}

// isLiteral reports whether n is a literal, whose value no statement can change.
func isLiteral(n *ast.Node) bool {
	switch ast.SkipParentheses(n).Kind {
	case ast.KindNumericLiteral, ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword:
		return true
	}
	return false
}

// emitBinary lowers `left op right`. The right operand of `&&`, `||` and `??`
// runs only when the operator reaches it, so its prerequisite statements stay
// inside the branch.
func (e *bunEmitter) emitBinary(file *ast.SourceFile, be *ast.BinaryExpression) string {
	op := be.OperatorToken.Kind
	opText := scanner.TokenToString(op)
	if !ast.IsLogicalOrCoalescingBinaryOperator(op) {
		if ast.IsAssignmentOperator(op) {
			return e.emitAssign(file, be)
		}
		v := e.emitSeq(file, []*ast.Node{be.Left, be.Right})
		return fmt.Sprintf("%s %s %s", v[0], opText, v[1])
	}
	left := e.emitExpr(file, be.Left)
	r := e.sub()
	right := r.emitExpr(file, be.Right)
	if r.buf.Len() == 0 {
		return fmt.Sprintf("%s %s %s", left, opText, right)
	}
	tmp := e.fresh("t")
	test := map[ast.Kind]string{ast.KindAmpersandAmpersandToken: tmp, ast.KindBarBarToken: "!" + tmp}[op]
	if test == "" {
		test = fmt.Sprintf("%s === null || %s === undefined", tmp, tmp)
	}
	e.line(fmt.Sprintf("let %s;", tmp))
	e.line(fmt.Sprintf("%s = %s;", tmp, left))
	e.line(fmt.Sprintf("if (%s) {", test))
	e.buf.WriteString(r.buf.String())
	e.line(fmt.Sprintf("  %s = %s;", tmp, right))
	e.line("}")
	return tmp
}

// emitConditional lowers `c ? a : b` whose arms run effects to an if/else, so
// only the taken arm runs.
func (e *bunEmitter) emitConditional(file *ast.SourceFile, c *ast.ConditionalExpression) string {
	cond := e.emitExpr(file, c.Condition)
	a, b := e.sub(), e.sub()
	va, vb := a.emitExpr(file, c.WhenTrue), b.emitExpr(file, c.WhenFalse)
	if a.buf.Len() == 0 && b.buf.Len() == 0 {
		return fmt.Sprintf("%s ? %s : %s", cond, va, vb)
	}
	tmp := e.fresh("t")
	e.line(fmt.Sprintf("let %s;", tmp))
	e.line(fmt.Sprintf("if (%s) {", cond))
	e.buf.WriteString(a.buf.String())
	e.line(fmt.Sprintf("  %s = %s;", tmp, va))
	e.line("} else {")
	e.buf.WriteString(b.buf.String())
	e.line(fmt.Sprintf("  %s = %s;", tmp, vb))
	e.line("}")
	return tmp
}

// failCheck returns from the enclosing function when the error slot is set.
func (e *bunEmitter) failCheck() {
	e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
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
		// A function the program declares is not the intrinsic of the same name.
		if vibelangaot.DeclaresName(op.Expression()) {
			name = ""
		}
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
		v = e.emitCatchExpr(file, left, handler, false)
	case e.concForm(op, true) != "":
		return e.emitConc(file, op, e.concForm(op, true), propagate)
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
		v = e.emitProvideExpr(file, args[0], args[1])
	case (name == "uninterruptible" || name == "interruptible" || name == "restore") && len(args) == 1:
		v = e.iife(func(s *bunEmitter) { s.emitMask(name, func() { ret(s, args[0]) }) })
	case escaped && site.FnName != "effect" && e.prog.EffectFnByName[site.FnName] == nil:
		v = e.fresh("fx")
		run := "$bridgeSync"
		if e.async {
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
		v = e.emitForce(file, op)
	}
	if propagate {
		e.failCheck()
	}
	return v
}

// emitForce runs an effect value of unknown shape. Code that may suspend
// awaits it before it reads the error slot.
func (e *bunEmitter) emitForce(file *ast.SourceFile, op *ast.Node) string {
	v, force := e.fresh("v"), "$forceSync"
	if e.async {
		force = "await $force"
	}
	e.line(fmt.Sprintf("const %s = %s($rt, %s, %s);", v, force, e.env, e.emitExpr(file, op)))
	return v
}

// effectArgs renders the argument list of a call to compiled effect function
// ef, led by the runtime context and environment it takes.
func (e *bunEmitter) effectArgs(ef *vibelangaot.EffectFn, rt, env string, values []string) string {
	var args []string
	if e.needsRT(ef) {
		args = append(args, rt)
	}
	if ef.NeedsEnv && len(e.prog.Services) > 0 {
		args = append(args, env)
	}
	return strings.Join(append(args, values...), ", ")
}

// emitTriedCall lowers a call in `try` position. A callee that takes $rt can
// fail, so its result is checked unless bare leaves the check to the caller.
func (e *bunEmitter) emitTriedCall(file *ast.SourceFile, call *ast.Node, bare bool) string {
	callExpr, canFail := "", false
	if ef := e.effectFnCall(call); ef != nil {
		args := e.effectArgs(ef, "$rt", e.env, e.emitSeq(file, call.Arguments()))
		callExpr, canFail = e.emitEffectCall(ef, args), e.needsRT(ef)
	} else if ast.IsPropertyAccessExpression(call.Expression()) {
		// Service method call (e.g. `users.find(id)` or `audit.record(msg)`).
		recv := e.emitExpr(file, call.Expression().Expression())
		method := call.Expression().Name().Text()
		svc := e.prog.ServiceByName[e.serviceVars[recv]]
		sig := vibelangaot.FindMethodSig(svc, method)
		var args []string
		if canFail = sig != nil && sig.CanFail; canFail {
			args = append(args, "$rt")
		}
		if svc != nil && e.facts.envMethods[svc.Name+"."+method] {
			args = append(args, e.env)
		}
		args = append(args, e.emitSeq(file, call.Arguments())...)
		callExpr = fmt.Sprintf("%s.%s(%s)", recv, method, strings.Join(args, ", "))
	} else {
		return e.emitOrdinaryCall(file, call)
	}
	if !canFail || bare {
		return callExpr
	}
	tmp := e.fresh("v")
	e.line(fmt.Sprintf("const %s = %s;", tmp, callExpr))
	e.failCheck()
	return tmp
}

// emitEffectCall returns the expression that calls ef with args. A recursive
// call bounds the native stack (Theorem 4): the sync tier recurses natively
// below $MAX_SYNC_DEPTH and bounces to the heap above it, restoring the depth
// on every exit. The async tier yields to the event loop every 256 frames.
func (e *bunEmitter) emitEffectCall(ef *vibelangaot.EffectFn, args string) string {
	call := fmt.Sprintf("%s(%s)", ef.Name, args)
	cyclic := e.curFn != nil && e.reaches(ef.Name, e.curFn.Name, map[string]bool{})
	switch {
	case e.suspends(ef):
		if cyclic {
			e.line("if ((($rt.asyncDepth = ($rt.asyncDepth + 1) | 0) & 255) === 0) await Promise.resolve();")
		}
		return "await " + call
	case cyclic && e.gen:
		return fmt.Sprintf("((yield %s$t(%s)) as %s)", ef.Name, args, e.retType(ef))
	case cyclic:
		depth, tmp, bounce := e.fresh("d"), e.fresh("r"), "$Trampoline"
		if rtlib.ZeroValue(ef.SuccessTy) == "0" {
			bounce = "$TrampolineNum"
		}
		e.line(fmt.Sprintf("const %s = $rt.syncDepth;", depth))
		e.line(fmt.Sprintf("let %s: %s;", tmp, e.retType(ef)))
		e.line(fmt.Sprintf("if (%s >= $MAX_SYNC_DEPTH) %s = %s($rt, %s$t(%s));", depth, tmp, bounce, ef.Name, args))
		e.line(fmt.Sprintf("else { $rt.syncDepth = (%s + 1) | 0; try { %s = %s; } finally { $rt.syncDepth = %s; } }", depth, tmp, call, depth))
		return tmp
	}
	return call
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

func (e *bunEmitter) emitOrdinaryCall(file *ast.SourceFile, call *ast.Node) string {
	// A match IIFE `(() => { ... })()` lowers its `$is(...)` tests in place.
	fn := ast.SkipParentheses(call.Expression())
	if fn.Kind == ast.KindArrowFunction && len(call.Arguments()) == 0 && fn.Body() != nil && fn.Body().Kind == ast.KindBlock {
		return e.iife(func(s *bunEmitter) { s.emitStmts(file, fn.Body()) })
	}
	// An effect function called outside `try` position stays cold.
	if _, escaped := e.cold[call]; escaped && e.effectFnCall(call) != nil {
		return e.emitCold(file, call)
	}
	callee := e.emitExpr(file, call.Expression())
	return fmt.Sprintf("%s(%s)", callee, strings.Join(e.emitSeq(file, call.Arguments()), ", "))
}

func (e *bunEmitter) emitNestedArrow(file *ast.SourceFile, arrow *ast.Node) string {
	decls := vibelangaot.ExtractParams(file, arrow.Parameters())
	parts := make([]string, len(decls))
	for i, pr := range decls {
		parts[i] = paramText(file, pr)
	}
	params := strings.Join(parts, ", ")
	isAsync := ast.GetFunctionFlags(arrow)&ast.FunctionFlagsAsync != 0
	asyncPrefix := ""
	if isAsync {
		asyncPrefix = "async "
	}
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.async = false, isAsync
		if arrow.Body().Kind == ast.KindBlock {
			s.emitStmts(file, arrow.Body())
		} else {
			s.line(fmt.Sprintf("return %s;", s.emitExpr(file, arrow.Body())))
		}
	})
	if body := strings.TrimSpace(s.buf.String()); arrow.Body().Kind != ast.KindBlock && !strings.Contains(body, "\n") {
		return fmt.Sprintf("%s(%s) => %s", asyncPrefix, params, strings.TrimSuffix(strings.TrimPrefix(body, "return "), ";"))
	}
	return fmt.Sprintf("%s(%s) => {\n%s%s}", asyncPrefix, params, s.buf.String(), strings.Repeat("  ", e.indent))
}
