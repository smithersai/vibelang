package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// text returns TypeScript for n: its source slice when the parser read it
// verbatim, else the printed AST of a parser-synthesized VibeLang form.
func (e *bunEmitter) text(file *ast.SourceFile, n *ast.Node) (out string) {
	if n == nil || !hasNode(n, func(c *ast.Node) bool { return c.Flags&ast.NodeFlagsReparsed != 0 }) {
		return vibelangaot.SourceSlice(file, n)
	}
	// The printer rejects a few recovery-only AST shapes: keep the source text.
	defer func() {
		if recover() != nil {
			out = vibelangaot.SourceSlice(file, n)
		}
	}()
	p := printer.NewPrinter(printer.PrinterOptions{RemoveComments: true, NewLine: core.NewLineKindLF}, printer.PrintHandlers{}, printer.NewEmitContext())
	return strings.TrimSpace(p.Emit(n, file))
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
	s.curZero, s.implSvc = "undefined as never", nil
	body(s)
	return s
}

// iife runs body in an immediately invoked closure and returns the temp
// holding its value. A trampolined function delegates with yield*.
func (e *bunEmitter) iife(body func(s *bunEmitter)) string {
	s := e.closure(body)
	open, end := "(() => {", "})();"
	if e.gen {
		open, end = "(yield* (function* () {", "})());"
	} else if strings.Contains(s.buf.String(), "await ") {
		open = "await (async () => {"
	}
	tmp := e.fresh("b")
	e.line(fmt.Sprintf("const %s = %s", tmp, open))
	e.buf.WriteString(s.buf.String())
	e.line(end)
	return tmp
}

// emitCold wraps an escaped effect in a re-runnable $ColdEffect thunk.
func (e *bunEmitter) emitCold(file *ast.SourceFile, n *ast.Node) string {
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.env = false, "$env"
		if vibelangaot.IsEffectBlock(n) {
			s.emitStmts(file, n.Body())
		} else {
			s.line(fmt.Sprintf("return %s;", s.emitTriedCall(file, n, true)))
		}
	})
	async := ""
	if strings.Contains(s.buf.String(), "await ") {
		async = "async "
	}
	return fmt.Sprintf("new $ColdEffect(%s($rt: $EffectRT, $env: $Env) => {\n%s%s})", async, s.buf.String(), strings.Repeat("  ", e.indent))
}

// emitDataAndSchemas writes monomorphic variant classes with constructors for
// `data` declarations and field validators for `schema` declarations.
func (e *bunEmitter) emitDataAndSchemas() {
	for _, d := range e.prog.DataDecls {
		var names, ctors []string
		for _, v := range d.Variants {
			cls := d.Name + "_" + v.Name
			e.emitTaggedClass(cls, v.Name, "", v.Fields)
			names = append(names, cls)
			param, arg := "", ""
			if len(v.Fields) > 0 {
				param, arg = "args: "+fieldsType(v.Fields), "args"
			}
			ctors = append(ctors, fmt.Sprintf("%s: (%s): %s => new %s(%s)", v.Name, param, d.Name, cls, arg))
		}
		e.line(fmt.Sprintf("type %s = %s;", d.Name, strings.Join(append(names, "never"), " | ")))
		e.line(fmt.Sprintf("const %s = { %s };", d.Name, strings.Join(ctors, ", ")))
	}
	for _, s := range e.prog.SchemaDecls {
		checks := []string{`typeof u === "object"`, "u !== null"}
		for _, f := range s.Fields {
			test := fmt.Sprintf("(u as { %s?: unknown }).%s", f.Name, f.Name)
			if ty := map[string]string{"number": "number", "int32": "number", "string": "string", "boolean": "boolean"}[f.TypeText]; ty != "" {
				test = fmt.Sprintf("typeof %s === %q", test, ty)
			} else {
				test += " !== undefined"
			}
			checks = append(checks, test)
		}
		ty := strings.ReplaceAll(fieldsType(s.Fields), "readonly ", "")
		if len(s.Fields) == 0 {
			ty, checks = "unknown", []string{"u !== undefined"}
		}
		e.line(fmt.Sprintf("type %s = %s;", s.Name, ty))
		e.line(fmt.Sprintf("const %s = { is: (u: unknown): u is %s => %s };", s.Name, s.Name, strings.Join(checks, " && ")))
	}
	e.line("")
}

// declaredByForm reports whether stmt is the Effect lowering the parser wrote
// for a `data` or `schema` declaration, which emitDataAndSchemas replaces.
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
	e.line("function $adopt(e: unknown): $AnyError {")
	e.line("  const tag = (e as { _tag?: unknown })._tag;")
	for _, ed := range e.prog.Errors {
		e.line(fmt.Sprintf("  if (tag === %q) return new %s(e as %s);", ed.Name, ed.Name, fieldsType(ed.Fields)))
	}
	e.buf.WriteString(`  return new $Defect($ERR_TAG_UNTAGGED, e);
}
// Translates a foreign Exit into the direct-style error slot.
function $bridgeExit<A>(rt: $EffectRT, exit: $FX.Exit.Exit<A, unknown>): A {
  if ($FX.Exit.isSuccess(exit)) return exit.value;
  for (const reason of exit.cause.reasons) {
    if (reason._tag === "Fail") rt.fail($adopt(reason.error));
    else if (reason._tag === "Die") rt.die(reason.defect);
    else rt.raiseInterrupt(-1);
  }
  return undefined as never;
}
function $bridgeSync<A>(rt: $EffectRT, eff: $FX.Effect.Effect<A, unknown>): A {
  return $bridgeExit(rt, $FX.Effect.runSyncExit(eff));
}
async function $bridgeAsync<A>(rt: $EffectRT, eff: $FX.Effect.Effect<A, unknown>): Promise<A> {
  return $bridgeExit(rt, await $FX.Effect.runPromiseExit(eff));
}
function $force<A>(rt: $EffectRT, env: $Env, v: A | $ColdEffect<A> | $FX.Effect.Effect<A, unknown>): A {
  if (v instanceof $ColdEffect) return v.run(rt, env);
  return $FX.Effect.isEffect(v) ? $bridgeSync(rt, v) : v;
}
`)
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
		saved := e.implSvc
		e.implSvc = e.prog.ServiceByName[args[0].Text()]
		out[args[0].Text()] = e.emitRun(file, args[1], true)
		e.implSvc, e.scopedLayer = saved, e.scopedLayer || q == "Layer.scoped"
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
		s.gen, s.env = false, "$ENV"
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

func (e *bunEmitter) emitProvideBlock(file *ast.SourceFile, block *ast.Node) {
	stmts := block.AsBlock().Statements.Nodes
	s := e.sub()
	s.scopedLayer = false
	s.env = s.emitEnvOverride(file, stmts[0].Expression())
	body := func() {
		for _, inner := range stmts[1:] {
			s.emitEffectStmt(file, inner)
		}
	}
	e.line("{")
	if s.scopedLayer {
		s.buf.Reset()
		s.env = e.env
		s.emitScopeFrame(func() {
			s.env = s.emitEnvOverride(file, stmts[0].Expression())
			body()
		})
	} else {
		body()
	}
	e.buf.WriteString(s.buf.String())
	e.line("}")
}

// emitScopeFrame brackets body with a $ScopeStack mark and a LIFO close that
// runs on every exit path (Theorem 2A).
func (e *bunEmitter) emitScopeFrame(body func()) {
	mark := e.fresh("mark")
	e.line(fmt.Sprintf("const %s = $rt.scopes.mark();", mark))
	e.line("try {")
	e.indent++
	body()
	e.indent--
	e.line(fmt.Sprintf("} finally { $rt.scopes.closeTo($rt, %s); }", mark))
}

// emitMask brackets body with the interruption-mask transition of kind. A
// deferred interrupt is delivered when the mask returns to zero (Theorem 2C).
func (e *bunEmitter) emitMask(kind string, body func()) {
	prev, saved := e.fresh("mask"), e.masks
	exit := fmt.Sprintf("$rt.uninterruptible = %s;", prev)
	if kind == "uninterruptible" {
		e.line(fmt.Sprintf("const %s = $rt.enterUninterruptible();", prev))
		e.masks = append(e.masks[:len(e.masks):len(e.masks)], prev)
		exit = fmt.Sprintf("$rt.restoreMask(%s);", prev)
	} else {
		target := "0"
		if kind == "restore" && len(e.masks) > 0 {
			target = e.masks[len(e.masks)-1]
		}
		e.line(fmt.Sprintf("const %s = $rt.uninterruptible;", prev))
		e.line(fmt.Sprintf("if ($rt.restoreMask(%s)) return %s;", target, e.curZero))
	}
	e.line("try {")
	e.indent++
	body()
	e.indent--
	e.line(fmt.Sprintf("} finally { %s }", exit))
	e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
	e.masks = saved
}

// emitAcquireRelease runs acquire uninterruptibly and registers release on the
// scope stack only when the acquire succeeded.
func (e *bunEmitter) emitAcquireRelease(file *ast.SourceFile, acquire, release *ast.Node, propagate bool) string {
	prev := e.fresh("mask")
	e.line(fmt.Sprintf("const %s = $rt.enterUninterruptible();", prev))
	res := e.fresh("res")
	e.line(fmt.Sprintf("const %s = %s;", res, e.emitRun(file, acquire, false)))
	e.emitFinalizer(file, release, res, "if ($rt.failed === 0) ")
	e.line(fmt.Sprintf("$rt.restoreMask(%s);", prev))
	if propagate {
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
	}
	return res
}

// emitFinalizer pushes release, an effect or a function of the resource arg,
// onto the scope stack.
func (e *bunEmitter) emitFinalizer(file *ast.SourceFile, release *ast.Node, arg, guard string) {
	release = ast.SkipParentheses(release)
	s := e.closure(func(s *bunEmitter) {
		s.gen = false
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
	e.line(fmt.Sprintf("%s$rt.scopes.push(() => {", guard))
	e.buf.WriteString(s.buf.String())
	e.line("});")
}
