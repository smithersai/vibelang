package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit/rtlib"
)

// text returns TypeScript for n: its source slice when the parser read it
// verbatim, else the printed AST of a parser-synthesized VibeLang form. The
// printer cannot print a node the parser built during error recovery, so a
// subtree holding one keeps its source text.
func (e *bunEmitter) text(file *ast.SourceFile, n *ast.Node) string {
	if n == nil || !hasNode(n, func(c *ast.Node) bool { return c.Flags&ast.NodeFlagsReparsed != 0 }) || hasNode(n, unprintable) {
		return vibelangaot.SourceSlice(file, n)
	}
	p := printer.NewPrinter(printer.PrinterOptions{RemoveComments: true, NewLine: core.NewLineKindLF}, printer.PrintHandlers{}, printer.NewEmitContext())
	return strings.TrimSpace(p.Emit(n, file))
}

// unprintable reports whether n is a recovery-only node: a missing
// declaration, or an identifier the parser invented for absent source text.
func unprintable(n *ast.Node) bool {
	return n.Kind == ast.KindMissingDeclaration || n.Kind == ast.KindUnknown ||
		n.Kind == ast.KindIdentifier && n.Text() == "" && n.Flags&ast.NodeFlagsReparsed == 0
}

func hasNode(n *ast.Node, pred func(*ast.Node) bool) bool {
	return pred(n) || n.ForEachChild(func(c *ast.Node) bool { return hasNode(c, pred) })
}

// runsEffect reports whether n is an effect the emitter must lower: a `try`,
// a catch expression, or an `effect { }` block.
func runsEffect(n *ast.Node) bool {
	left, _ := vibelangaot.CatchExprParts(n)
	return vibelangaot.IsTryExpr(n) || vibelangaot.TryOpKind(n) != "" || left != nil || vibelangaot.IsEffectBlock(n)
}

// splice lowers a composite source expression by replacing each child span
// with its lowered form, so a nested `try` keeps its error check.
func (e *bunEmitter) splice(file *ast.SourceFile, n *ast.Node) string {
	src, pos := file.Text(), n.Pos()
	var b strings.Builder
	n.ForEachChild(func(c *ast.Node) bool {
		if c.Pos() >= pos && c.End() <= n.End() {
			b.WriteString(src[pos:c.Pos()] + " " + e.emitExpr(file, c))
			pos = c.End()
		}
		return false
	})
	return strings.TrimSpace(b.String() + src[pos:n.End()])
}

// sub returns a child emitter that writes one level deeper into its own buffer.
func (e *bunEmitter) sub() *bunEmitter {
	s := *e
	s.buf, s.indent = strings.Builder{}, e.indent+1
	return &s
}

// closure emits body into a nested function scope where a failure returns
// from the closure instead of the enclosing function.
func (e *bunEmitter) closure(body func(s *bunEmitter)) *bunEmitter {
	s := e.sub()
	s.curZero, s.implSvc, s.plain = "undefined as never", nil, false
	body(s)
	return s
}

// autoClosure emits body as a closure that suspends only when it must. It
// lowers the body as synchronous code first. A body that awaits, or that
// forces an effect value inside code that may itself suspend, is lowered
// again as an async closure.
func (e *bunEmitter) autoClosure(body func(s *bunEmitter)) (s *bunEmitter, async bool) {
	run := func(async bool) *bunEmitter {
		return e.closure(func(s *bunEmitter) { s.async = async; body(s) })
	}
	s = run(false)
	if text := s.buf.String(); !e.gen && (strings.Contains(text, "await ") || e.async && strings.Contains(text, "$forceSync(")) {
		return run(true), true
	}
	return s, false
}

// iife runs body in an immediately invoked closure and returns the temp
// holding its value. A trampolined function delegates with yield*.
func (e *bunEmitter) iife(body func(s *bunEmitter)) string {
	s, async := e.autoClosure(body)
	open, end := "(() => {", "})();"
	if e.gen {
		open, end = "(yield* (function* () {", "})());"
	} else if async {
		open = "await (async () => {"
	}
	tmp := e.fresh("b")
	e.line(fmt.Sprintf("const %s = %s", tmp, open))
	e.buf.WriteString(s.buf.String())
	e.line(end)
	return tmp
}

// emitCold returns the re-runnable $ColdEffect of an escaped effect. A call
// to an effect function evaluates its arguments here, once, and defers only
// the body, through the function's cold factory.
func (e *bunEmitter) emitCold(file *ast.SourceFile, n *ast.Node) string {
	if ef := e.effectFnCall(n); ef != nil {
		e.coldFns[ef.Name] = true
		return fmt.Sprintf("%s$cold(%s)", ef.Name, strings.Join(e.emitSeq(file, n.Arguments()), ", "))
	}
	saved := e.gen
	e.gen = false
	s, async := e.autoClosure(func(s *bunEmitter) {
		s.env = "$env"
		s.emitStmts(file, n.Body())
	})
	e.gen = saved
	prefix := ""
	if async {
		prefix = "async "
	}
	return fmt.Sprintf("new $ColdEffect(%s($rt: $EffectRT, $env: $Env) => {\n%s%s})", prefix, s.buf.String(), strings.Repeat("  ", e.indent))
}

// declaredByForm reports whether stmt is the Effect lowering the parser wrote
// for a `data` or `schema` declaration, which rtlib.DataAndSchemas replaces.
func (e *bunEmitter) declaredByForm(stmt *ast.Node) bool {
	name := stmt
	if stmt.Kind == ast.KindVariableStatement {
		name = stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
	} else if stmt.Kind != ast.KindTypeAliasDeclaration && stmt.Kind != ast.KindInterfaceDeclaration {
		return false
	}
	if name.Name() == nil || name.Name().Kind != ast.KindIdentifier {
		return false
	}
	text := strings.TrimSuffix(strings.TrimPrefix(name.Name().Text(), "$"), "$Definition")
	return e.prog.DataByName[text] != nil || e.prog.SchemaByName[text] != nil
}

// emitBridgeGlue writes the Effect 4 interop adapter. Emit calls it only when
// the program uses a foreign Effect value.
func (e *bunEmitter) emitBridgeGlue() {
	e.buf.WriteString(rtlib.AdoptHead)
	for _, ed := range e.prog.Errors {
		e.line(fmt.Sprintf("  if (tag === %q) return new %s(e as %s);", ed.Name, ed.Name, rtlib.FieldsType(ed.Fields)))
	}
	e.buf.WriteString(rtlib.Bridge)
}

// layerImpls resolves a Layer expression to one implementation expression per
// provided service.
func (e *bunEmitter) layerImpls(file *ast.SourceFile, expr *ast.Node, top bool, out map[string]string) {
	expr = ast.SkipParentheses(expr)
	var args []*ast.Node
	q := ""
	if ast.IsCallExpression(expr) {
		args, q = expr.Arguments(), vibelangaot.QualifiedCallee(expr.Expression())
	}
	if len(args) > 0 && args[0].Kind != ast.KindIdentifier && !strings.HasPrefix(q, "Layer.merge") {
		return // a service named by a qualified path has no static $AppEnv slot
	}
	switch {
	case expr.Kind == ast.KindIdentifier:
		if init := e.layerInit[expr.Text()]; init != nil {
			e.layerImpls(ast.GetSourceFileOfNode(init), init, true, out)
		}
	case expr.Kind == ast.KindArrayLiteralExpression:
		for _, el := range expr.AsArrayLiteralExpression().Elements.Nodes {
			e.layerImpls(file, el, top, out)
		}
	case q == "$provideService" && len(args) == 3:
		out[args[0].Text()] = e.implObject(file, args[0].Text(), args[2], top)
	case q == "Layer.succeed" && len(args) == 2:
		out[args[0].Text()] = e.implObject(file, args[0].Text(), args[1], top)
	case (q == "Layer.effect" || q == "Layer.scoped") && len(args) == 2:
		// The effect builds the implementation object it returns, inside its own closure.
		svc := e.prog.ServiceByName[args[0].Text()]
		if blk := ast.SkipParentheses(args[1]); vibelangaot.IsEffectBlock(blk) && blk.Body().Kind == ast.KindBlock {
			out[args[0].Text()] = e.iife(func(s *bunEmitter) { s.implSvc = svc; s.emitStmts(file, blk.Body()) })
			e.failCheck()
			return
		}
		saved := e.implSvc
		e.implSvc = svc
		out[args[0].Text()] = e.emitRun(file, args[1], true)
		e.implSvc = saved
	case strings.HasPrefix(q, "Layer."):
		for _, a := range args {
			e.layerImpls(file, a, top, out)
		}
	}
}

// implObject lowers a service implementation object to an instance whose
// methods take the direct-style $rt parameter.
func (e *bunEmitter) implObject(file *ast.SourceFile, svcName string, obj *ast.Node, top bool) string {
	obj = ast.SkipParentheses(obj)
	svc := e.prog.ServiceByName[svcName]
	if impl := e.prog.ServiceImpls[svcName]; top && impl != nil && impl.ImplExpr == obj && impl.LayerName != "" {
		return "$ENV." + svcName
	}
	if svc == nil || obj.Kind != ast.KindObjectLiteralExpression {
		return e.emitExpr(file, obj)
	}
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.async = false, false
		for _, prop := range obj.AsObjectLiteralExpression().Properties.Nodes {
			s.emitServiceProp(svc, prop)
		}
	})
	return fmt.Sprintf("new (class extends $SvcImpl_%s {\n%s%s})()", svcName, s.buf.String(), strings.Repeat("  ", e.indent))
}

// emitEnvOverride declares a scoped $AppEnv holding the services of layer over
// the current environment, which it leaves untouched, and returns its name.
func (e *bunEmitter) emitEnvOverride(file *ast.SourceFile, layer *ast.Node) string {
	impls := map[string]string{}
	e.layerImpls(file, layer, false, impls)
	args, defaults := make([]string, 0, len(e.prog.Services)), 0
	for _, svc := range e.prog.Services {
		v, ok := impls[svc.Name]
		if !ok {
			v = e.env + "." + svc.Name
		}
		if v == "$ENV."+svc.Name {
			defaults++
		}
		args = append(args, v)
	}
	if len(args) == 0 || defaults == len(args) {
		return "$ENV"
	}
	name := e.fresh("env")
	e.line(fmt.Sprintf("const %s = new $AppEnv(%s);", name, strings.Join(args, ", ")))
	return name
}

// layerScoped reports whether layer builds a Layer.scoped, whose finalizers
// need a scope frame around the provided region.
func (e *bunEmitter) layerScoped(layer *ast.Node, depth int) bool {
	return depth < 16 && hasNode(layer, func(n *ast.Node) bool {
		if n.Kind == ast.KindIdentifier && e.layerInit[n.Text()] != nil {
			return e.layerScoped(e.layerInit[n.Text()], depth+1)
		}
		return ast.IsCallExpression(n) && vibelangaot.QualifiedCallee(n.Expression()) == "Layer.scoped"
	})
}

// emitProvided builds the environment of layer and runs body under it. A
// scoped layer brackets both in a scope frame, so its finalizers run when the
// provided region ends.
func (e *bunEmitter) emitProvided(file *ast.SourceFile, layer *ast.Node, body func()) {
	saved := e.env
	run := func() {
		e.env = e.emitEnvOverride(file, layer)
		body()
	}
	if e.layerScoped(layer, 0) {
		e.emitScopeFrame(run)
	} else {
		run()
	}
	e.env = saved
}

// emitProvideExpr lowers `provide(effect, layer)` in either argument order.
func (e *bunEmitter) emitProvideExpr(file *ast.SourceFile, eff, layer *ast.Node) string {
	if q := vibelangaot.QualifiedCallee(eff); strings.HasPrefix(q, "Layer.") || e.layerInit[q] != nil {
		eff, layer = layer, eff
	}
	if !e.layerScoped(layer, 0) {
		v := ""
		e.emitProvided(file, layer, func() { v = e.emitRun(file, eff, false) })
		return v
	}
	return e.iife(func(s *bunEmitter) {
		s.emitProvided(file, layer, func() { s.line(fmt.Sprintf("return %s;", s.emitRun(file, eff, false))) })
	})
}

func (e *bunEmitter) emitProvideBlock(file *ast.SourceFile, block *ast.Node) {
	stmts := block.AsBlock().Statements.Nodes
	e.line("{")
	e.indent++
	e.emitProvided(file, stmts[0].Expression(), func() {
		for _, inner := range stmts[1:] {
			e.emitEffectStmt(file, inner)
		}
	})
	e.indent--
	e.line("}")
}

// emitScopeFrame brackets body with a $ScopeStack mark and a LIFO close that
// runs on every exit path (Theorem 2A). Code that may suspend awaits a close
// whose finalizer suspended; other code treats one as a defect.
func (e *bunEmitter) emitScopeFrame(body func()) {
	mark := e.fresh("mark")
	e.line(fmt.Sprintf("const %s = $rt.scopes.mark();", mark))
	e.line("try {")
	e.indent++
	body()
	e.indent--
	if e.async {
		closing := e.fresh("closing")
		e.line(fmt.Sprintf("} finally { const %s = $rt.scopes.closeTo($rt, %s); if (%s !== undefined) await %s; }", closing, mark, closing, closing))
		return
	}
	e.line(fmt.Sprintf("} finally { $rt.scopes.closeSync($rt, %s); }", mark))
}

// emitMask brackets body with the interruption-mask transition of kind. The
// transition and its delivery check sit inside the try, so the previous mask
// returns on every exit. A deferred interrupt is delivered when the mask
// returns to zero (Theorem 2C).
func (e *bunEmitter) emitMask(kind string, body func()) {
	prev, saved := e.fresh("mask"), e.masks
	e.line(fmt.Sprintf("const %s = $rt.uninterruptible;", prev))
	e.line("try {")
	e.indent++
	exit := fmt.Sprintf("$rt.uninterruptible = %s;", prev)
	if kind == "uninterruptible" {
		e.line("$rt.enterUninterruptible();")
		e.masks = append(e.masks[:len(e.masks):len(e.masks)], prev)
		exit = fmt.Sprintf("$rt.restoreMask(%s);", prev)
	} else {
		target := "0"
		if kind == "restore" && len(e.masks) > 0 {
			target = e.masks[len(e.masks)-1]
		}
		e.line(fmt.Sprintf("if ($rt.restoreMask(%s)) return %s;", target, e.curZero))
	}
	body()
	e.indent--
	e.line(fmt.Sprintf("} finally { %s }", exit))
	e.failCheck()
	e.masks = saved
}

// emitAcquireRelease runs acquire uninterruptibly and registers release on the
// scope stack as soon as the acquire succeeded. The mask returns in a finally,
// so a throwing acquire cannot leave the fiber uninterruptible.
func (e *bunEmitter) emitAcquireRelease(file *ast.SourceFile, acquire, release *ast.Node, propagate bool) string {
	v := e.iife(func(s *bunEmitter) {
		prev, res := s.fresh("mask"), s.fresh("res")
		s.line(fmt.Sprintf("const %s = $rt.enterUninterruptible();", prev))
		s.line("try {")
		s.indent++
		s.line(fmt.Sprintf("const %s = %s;", res, s.emitRun(file, acquire, false)))
		s.emitFinalizer(file, release, res, "if ($rt.failed === 0) ")
		s.line(fmt.Sprintf("return %s;", res))
		s.indent--
		s.line(fmt.Sprintf("} finally { $rt.restoreMask(%s); }", prev))
	})
	if propagate {
		e.failCheck()
	}
	return v
}

// emitFinalizer pushes release, an effect or a function of the resource arg,
// onto the scope stack. The function's parameter is bound lexically to the
// resource. A release that suspends becomes an async finalizer.
func (e *bunEmitter) emitFinalizer(file *ast.SourceFile, release *ast.Node, arg, guard string) {
	release = ast.SkipParentheses(release)
	saved := e.gen
	e.gen = false
	s, async := e.autoClosure(func(s *bunEmitter) {
		if release.Kind != ast.KindArrowFunction || vibelangaot.IsEffectBlock(release) {
			s.line(s.emitRun(file, release, false) + ";")
			return
		}
		if ps := release.Parameters(); len(ps) == 1 && arg != "" {
			s.line(fmt.Sprintf("const %s = %s;", s.text(file, ps[0].Name()), arg))
		}
		if release.Body().Kind == ast.KindBlock {
			s.emitStmts(file, release.Body())
		} else {
			s.line(s.emitRun(file, release.Body(), false) + ";")
		}
	})
	e.gen = saved
	prefix := ""
	if async {
		prefix = "async "
	}
	e.line(fmt.Sprintf("%s$rt.scopes.push(%s() => {", guard, prefix))
	e.buf.WriteString(s.buf.String())
	e.line("});")
}
