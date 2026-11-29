package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// usesFibers reports whether any concurrency site runs outside the Worker pool.
func (e *bunEmitter) usesFibers() bool {
	found := false
	for _, fn := range e.prog.EffectFns {
		found = found || fn.Node.Body() != nil && hasNode(fn.Node.Body(), func(n *ast.Node) bool {
			return e.concForm(n, false) != "" && e.poolSite(n) == nil ||
				vibelangaot.IsIntrinsicCall(n, "$forConcurrent") && e.poolSite(n) == nil
		})
	}
	return found
}

// concForm classifies n as "fork", "scoped", "detached", "join" or a try.* kind.
// tried admits `sleep(ms)` and the `fiber.join()` spelling, valid only as a `try` operand.
func (e *bunEmitter) concForm(n *ast.Node, tried bool) string {
	switch {
	case n == nil || !ast.IsCallExpression(n):
		return ""
	case vibelangaot.IsNamedCall(n, "fork") && len(n.Arguments()) == 1 && n.Expression().Kind == ast.KindIdentifier:
		return "fork"
	case vibelangaot.IsIntrinsicCall(n, "$forkScoped"):
		return "scoped"
	case vibelangaot.IsIntrinsicCall(n, "$forkDetach"):
		return "detached"
	case vibelangaot.IsIntrinsicCall(n, "$join") && len(n.Arguments()) == 1:
		return "join"
	case tried && len(n.Arguments()) == 0 && ast.IsPropertyAccessExpression(n.Expression()) && n.Expression().Name().Text() == "join":
		return "join"
	case tried && vibelangaot.IsNamedCall(n, "sleep") && len(n.Arguments()) == 1:
		return "sleep"
	}
	return vibelangaot.TryOpKind(n)
}

// emitConc lowers one concurrency form in place and returns its value. With
// propagate, a failure of the form returns from the enclosing function.
func (e *bunEmitter) emitConc(file *ast.SourceFile, n *ast.Node, form string, propagate bool) (v string) {
	args := n.Arguments()
	switch form {
	case "fork", "detached":
		parent := map[string]string{"fork": "$rt.token", "detached": "null"}[form]
		return fmt.Sprintf("new $Fiber(%s, %s)", parent, e.thunk(file, args[0]))
	case "scoped":
		// The enclosing scope owns the fiber: closing it cancels the fiber and waits for its cleanup.
		v = e.fresh("fiber")
		e.line(fmt.Sprintf("const %s = new $Fiber(null, %s);", v, e.thunk(file, args[0])))
		e.line(fmt.Sprintf("$rt.scopes.push(() => %s.close($rt.fiberId));", v))
		return v
	case "sleep":
		if v = "undefined"; !e.fibers {
			e.line(fmt.Sprintf("await $sleepMs(%s);", e.emitExpr(file, args[0])))
			return v
		}
		e.line(fmt.Sprintf("await $sleep($rt, %s);", e.emitExpr(file, args[0])))
	case "join":
		if v = e.fresh("v"); len(args) == 0 {
			args = []*ast.Node{n.Expression().Expression()}
		}
		e.line(fmt.Sprintf("const %s = await (%s).join($rt);", v, e.emitExpr(file, args[0])))
	default:
		if site := e.poolSite(n); site != nil {
			return e.emitPoolAll(file, site)
		}
		v = e.fresh("v")
		e.line(fmt.Sprintf("const %s = await $%s($rt, %s);", v, form, e.thunks(file, args[0])))
	}
	if propagate {
		e.failCheck()
	}
	return v
}

// thunk lowers effect op to a `$Run` closure executing on the fiber's own $rt.
func (e *bunEmitter) thunk(file *ast.SourceFile, op *ast.Node) string {
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.async, s.masks = false, true, nil
		s.line(fmt.Sprintf("return %s;", s.emitRun(file, op, true)))
	})
	return fmt.Sprintf("async ($rt: $EffectRT) => {\n%s%s}", s.buf.String(), strings.Repeat("  ", e.indent))
}

// thunks lowers the operand of a try.* form to a `$Run[]` expression.
func (e *bunEmitter) thunks(file *ast.SourceFile, arg *ast.Node) string {
	arg = ast.SkipParentheses(arg)
	spread := func(n *ast.Node) bool { return n.Kind == ast.KindSpreadElement }
	if arg.Kind != ast.KindArrayLiteralExpression || hasNode(arg, spread) {
		return fmt.Sprintf("Array.from(%s, (eff) => ($rt: $EffectRT) => $force($rt, %s, eff))", e.emitExpr(file, arg), e.env)
	}
	var runs []string
	for _, el := range arg.AsArrayLiteralExpression().Elements.Nodes {
		runs = append(runs, e.thunk(file, el))
	}
	return "[" + strings.Join(runs, ", ") + "]"
}

// forConcurrentCall returns the `$forConcurrent(items, limit, body)` call the
// parser wraps in a labeled block for `for concurrent`, else nil.
func forConcurrentCall(st *ast.Node) (call *ast.Node) {
	if st.Kind == ast.KindLabeledStatement {
		hasNode(st, func(n *ast.Node) bool {
			if vibelangaot.IsIntrinsicCall(n, "$forConcurrent") && len(n.Arguments()) == 3 {
				call = n
			}
			return call != nil
		})
	}
	return call
}

// emitForConcurrent lowers `for concurrent(N)`: a Sendable CPU kernel body runs on the Worker
// pool, any other through $forEach, which resolves the limit: sequential on this fiber at 1,
// else on child fibers with at most N active (safe for captured mutable state).
func (e *bunEmitter) emitForConcurrent(file *ast.SourceFile, call *ast.Node) {
	args := call.Arguments()
	if site := e.poolSite(call); site != nil {
		e.emitPoolFor(file, site, call)
		return
	}
	limit, item := "undefined", e.text(file, args[2].Parameters()[0].Name())
	if args[1].Kind != ast.KindVoidExpression {
		limit = e.emitExpr(file, args[1])
	}
	items := e.emitExpr(file, args[0])
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.async, s.masks = false, true, nil
		s.emitStmts(file, args[2].Body())
	})
	e.line(fmt.Sprintf("await $forEach($rt, %s, %s, async ($rt: $EffectRT, %s) => {", items, limit, item))
	e.buf.WriteString(s.buf.String())
	e.line("});")
	e.failCheck()
}
