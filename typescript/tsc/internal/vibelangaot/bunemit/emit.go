package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// Options configures Bun AOT TypeScript emission.
type Options struct {
	Threads        int
	WorkerBaseName string
}

// Output holds the emitted TypeScript files ready for `bun compile`.
type Output struct {
	MainTS   string
	WorkerTS string // non-empty when multi-core ParallelKernels were extracted
}

type bunEmitter struct {
	prog           *vibelangaot.Program
	opts           Options
	workerBaseName string
	buf            strings.Builder
	indent         int
	tmpSeq         *int
	curFn          *vibelangaot.EffectFn
	curZero        string
	serviceVars    map[string]string                        // local var name -> service name (from `const u = try Users`)
	env            string                                   // expression naming the $AppEnv in scope
	gen            bool                                     // emitting the trampolined generator twin of curFn
	masks          []string                                 // saved mask depths of the enclosing uninterruptible regions
	implSvc        *vibelangaot.ServiceDecl                 // service whose Layer.effect implementation is being built
	scopedLayer    bool                                     // a Layer.scoped was built for the current provide
	layerInit      map[string]*ast.Node                     // top-level Layer const name -> initializer
	cold           map[*ast.Node]vibelangaot.ColdEscapeSite // effect values that escape `try` position
	variants       map[string]bool                          // data variant names
	matchSubj      map[string]string                        // match temp -> the identifier it aliases
	plan           *workerPlan                              // Worker-pool sites and kernels
	fibers         bool                                     // the program needs the $Fiber runtime
	subst          map[*ast.Node]string                     // expression -> its precomputed Worker-pool result
}

// Emit generates 100%-typed, Effect-runtime-free TypeScript (plus an
// optional Worker file for multi-core parallel Effects) targeting `bun compile`.
func Emit(prog *vibelangaot.Program, opts Options) Output {
	workerBase := opts.WorkerBaseName
	if workerBase == "" {
		workerBase = "aot.worker.ts"
	}
	e := &bunEmitter{
		prog:           prog,
		opts:           opts,
		workerBaseName: workerBase,
		tmpSeq:         new(int),
		serviceVars:    map[string]string{},
		env:            "$ENV",
		layerInit:      map[string]*ast.Node{},
		cold:           map[*ast.Node]vibelangaot.ColdEscapeSite{},
		variants:       map[string]bool{},
		matchSubj:      map[string]string{},
		subst:          map[*ast.Node]string{},
	}
	e.indexProgram()
	e.planPool()
	e.fibers = e.usesFibers()
	e.emitRuntimeHeader()
	e.emitTypeAndHelperDecls()
	e.emitTopLevelStatements()
	e.emitPlainFunctions()
	e.emitEffectFunctions()
	if len(e.plan.sites) == 0 {
		return Output{MainTS: e.buf.String()}
	}
	e.line("$POOL.shutdown();")
	return Output{MainTS: e.buf.String(), WorkerTS: e.emitBunWorker()}
}

func (e *bunEmitter) line(s string) {
	if s == "" {
		e.buf.WriteByte('\n')
		return
	}
	for range e.indent {
		e.buf.WriteString("  ")
	}
	e.buf.WriteString(s)
	e.buf.WriteByte('\n')
}

func (e *bunEmitter) fresh(prefix string) string {
	*e.tmpSeq++
	return fmt.Sprintf("$%s_%d", prefix, *e.tmpSeq)
}

// indexProgram records top-level Layer initializers, cold escape sites and
// data variant names for the lowering passes.
func (e *bunEmitter) indexProgram() {
	for _, site := range e.prog.ColdEscapes {
		e.cold[site.Node] = site
	}
	for _, d := range e.prog.DataDecls {
		for _, v := range d.Variants {
			e.variants[v.Name] = true
		}
	}
	for _, f := range e.prog.SourceFiles {
		for _, stmt := range f.Statements.Nodes {
			if stmt.Kind != ast.KindVariableStatement {
				continue
			}
			for _, d := range stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
				if init := d.Initializer(); init != nil && ast.IsCallExpression(init) && d.Name().Kind == ast.KindIdentifier &&
					strings.HasPrefix(vibelangaot.QualifiedCallee(init.Expression()), "Layer.") {
					e.layerInit[d.Name().Text()] = init
				}
			}
		}
	}
}

func (e *bunEmitter) emitTypeAndHelperDecls() {
	for _, stmt := range e.prog.TopLevelStmts {
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration, ast.KindTypeAliasDeclaration, ast.KindClassDeclaration:
			if !e.declaredByForm(stmt) {
				e.line(e.text(ast.GetSourceFileOfNode(stmt), stmt))
				e.line("")
			}
		}
	}
}

func (e *bunEmitter) emitPlainFunctions() {
	for _, pf := range e.prog.PlainFns {
		e.line(e.text(ast.GetSourceFileOfNode(pf.Node), pf.Node))
		e.line("")
	}
}

// emitServiceImplClass writes the default implementation class of svc. A
// service built by Layer.effect or Layer.scoped declares only method slots,
// which the provide site fills.
func (e *bunEmitter) emitServiceImplClass(svc *vibelangaot.ServiceDecl) {
	impl := e.prog.ServiceImpls[svc.Name]
	e.line(fmt.Sprintf("class $SvcImpl_%s {", svc.Name))
	e.indent++
	if impl != nil && impl.ImplExpr != nil && impl.ImplExpr.Kind == ast.KindObjectLiteralExpression {
		for _, prop := range impl.ImplExpr.AsObjectLiteralExpression().Properties.Nodes {
			e.emitServiceProp(svc, prop)
		}
	} else {
		for i := range svc.Methods {
			m := &svc.Methods[i]
			params := formatParamsWithTypes(m.Params, nil)
			if m.CanFail {
				params = strings.TrimSuffix("$rt: $EffectRT, "+params, ", ")
			}
			e.line(fmt.Sprintf("%s!: (%s) => %s;", m.Name, params, m.SuccessTy))
		}
	}
	e.indent--
	e.line("}")
	e.line("")
}

func (e *bunEmitter) emitServiceProp(svc *vibelangaot.ServiceDecl, prop *ast.Node) {
	file := ast.GetSourceFileOfNode(prop)
	switch prop.Kind {
	case ast.KindPropertyAssignment:
		pa := prop.AsPropertyAssignment()
		name := pa.Name().Text()
		sig := vibelangaot.FindMethodSig(svc, name)
		init := ast.SkipParentheses(pa.Initializer)
		if init.Kind == ast.KindArrowFunction || init.Kind == ast.KindFunctionExpression {
			e.emitServiceMethod(file, name, sig, init)
			return
		}
		e.line(fmt.Sprintf("%s = %s;", name, e.text(file, init)))
	case ast.KindMethodDeclaration:
		name := prop.Name().Text()
		sig := vibelangaot.FindMethodSig(svc, name)
		e.emitServiceMethod(file, name, sig, prop)
	}
}

func (e *bunEmitter) emitServiceMethod(file *ast.SourceFile, name string, sig *vibelangaot.MethodSig, fn *ast.Node) {
	canFail := sig != nil && sig.CanFail
	retTy := "unknown"
	if sig != nil && sig.SuccessTy != "" {
		retTy = sig.SuccessTy
	}
	params := formatParamsWithTypes(vibelangaot.ExtractParams(file, fn.Parameters()), sig)
	if canFail {
		if params != "" {
			params = "$rt: $EffectRT, " + params
		} else {
			params = "$rt: $EffectRT"
		}
	}
	e.line(fmt.Sprintf("%s(%s): %s {", name, params, retTy))
	e.indent++
	savedZero := e.curZero
	e.curZero = zeroValueForType(retTy)
	e.emitServiceMethodBody(file, fn.Body(), canFail, retTy)
	e.curZero = savedZero
	e.indent--
	e.line("}")
}

func (e *bunEmitter) emitServiceMethodBody(file *ast.SourceFile, body *ast.Node, canFail bool, retTy string) {
	if body == nil {
		return
	}
	if body.Kind == ast.KindBlock {
		e.emitStmts(file, body)
		return
	}
	// Concise arrow body returning an Effect expression (e.g. `id === 999 ? fail(...) : succeed(...)`)
	e.emitEffectReturnExpr(file, body, canFail, retTy)
}

func (e *bunEmitter) emitEffectReturnExpr(file *ast.SourceFile, expr *ast.Node, canFail bool, retTy string) {
	expr = ast.SkipParentheses(expr)
	switch {
	case expr.Kind == ast.KindConditionalExpression:
		c := expr.AsConditionalExpression()
		e.line(fmt.Sprintf("if (%s) {", e.emitExpr(file, c.Condition)))
		e.indent++
		e.emitEffectReturnExpr(file, c.WhenTrue, canFail, retTy)
		e.indent--
		e.line("} else {")
		e.indent++
		e.emitEffectReturnExpr(file, c.WhenFalse, canFail, retTy)
		e.indent--
		e.line("}")
	case vibelangaot.IsNamedCall(expr, "fail") && len(expr.Arguments()) == 1:
		e.emitZeroAllocFail(file, expr.Arguments()[0])
		e.line(fmt.Sprintf("return %s;", e.curZero))
	case vibelangaot.IsNamedCall(expr, "succeed") && len(expr.Arguments()) == 1:
		e.line(fmt.Sprintf("return %s;", e.emitExpr(file, expr.Arguments()[0])))
	case vibelangaot.IsNamedCall(expr, "sync") && len(expr.Arguments()) == 1:
		thunk := ast.SkipParentheses(expr.Arguments()[0])
		if thunk.Kind == ast.KindArrowFunction && thunk.Body() != nil {
			if thunk.Body().Kind == ast.KindBlock {
				e.emitStmts(file, thunk.Body())
				return
			}
			e.line(fmt.Sprintf("return %s;", e.emitExpr(file, thunk.Body())))
			return
		}
		e.line(fmt.Sprintf("return (%s)();", e.emitExpr(file, thunk)))
	default:
		e.line(fmt.Sprintf("return %s;", e.emitExpr(file, expr)))
	}
}

func (e *bunEmitter) emitEffectFunctions() {
	for _, fn := range e.prog.EffectFns {
		e.emitEffectFn(fn)
	}
}

// emitEffectFn writes fn as a direct-style function. A recursive function also
// gets a generator twin, which a recursive call site hands to $Trampoline once
// the native recursion depth reaches $MAX_SYNC_DEPTH (Theorem 4).
func (e *bunEmitter) emitEffectFn(fn *vibelangaot.EffectFn) {
	file := ast.GetSourceFileOfNode(fn.Node)
	e.curFn, e.serviceVars, e.env = fn, map[string]string{}, "$ENV"
	retTy := fn.SuccessTy
	if retTy == "" {
		retTy = vibelangaot.InferReturnType(file, fn.Node)
	}
	e.curZero = zeroValueForType(retTy)
	hasRT := fn.UsesRT || fn.Tier != vibelangaot.TierPure
	var sig []string
	if hasRT {
		sig = append(sig, "$rt: $EffectRT")
	}
	if fn.NeedsEnv && len(e.prog.Services) > 0 {
		sig, e.env = append(sig, "$env: $AppEnv"), "$env"
	}
	for _, pr := range fn.Params {
		pstr := pr.Name
		if pr.Optional {
			pstr += "?"
		}
		if pr.TypeText != "" {
			pstr += ": " + pr.TypeText
		}
		sig = append(sig, pstr)
	}
	head := fmt.Sprintf("function %s(%s): %s {", fn.Name, strings.Join(sig, ", "), retTy)
	if fn.Tier == vibelangaot.TierAsync {
		head = fmt.Sprintf("async function %s(%s): Promise<%s> {", fn.Name, strings.Join(sig, ", "), retTy)
	}
	if fn.Exported {
		head = "export " + head
	}
	recursive := fn.Tier != vibelangaot.TierAsync && e.reaches(fn.Name, fn.Name, map[string]bool{})
	e.line(fmt.Sprintf("// [vibelang-aot] tier=%s fail=%v env=%v scope=%v", fn.Tier, fn.CanFail, fn.NeedsEnv, fn.UsesScope))
	for _, gen := range []bool{false, true} {
		if e.gen = gen; gen && !recursive {
			break
		}
		s := e.sub()
		if body := fn.Node.Body(); body != nil && body.Kind == ast.KindBlock {
			s.emitStmts(file, body)
		} else if body != nil {
			s.line(fmt.Sprintf("return %s;", s.emitExpr(file, body)))
		}
		if gen {
			head = fmt.Sprintf("function* %s$t(%s): $Gen<%s> {", fn.Name, strings.Join(sig, ", "), retTy)
		}
		e.line(head)
		if !hasRT && strings.Contains(s.buf.String(), "$rt") {
			e.line("  const $rt = $RT;")
		}
		e.buf.WriteString(s.buf.String())
		e.line("}")
	}
	e.line("")
	e.curFn, e.gen, e.env = nil, false, "$ENV"
}

// reaches reports whether effect function from can call to, directly or
// through other effect functions.
func (e *bunEmitter) reaches(from, to string, seen map[string]bool) bool {
	ef := e.prog.EffectFnByName[from]
	if ef == nil || seen[from] {
		return false
	}
	seen[from] = true
	for _, c := range ef.Callees {
		if c == to || e.reaches(c, to, seen) {
			return true
		}
	}
	return false
}

// emitTopLevelStatements writes module-level statements in source order, ahead
// of the functions that read module state. Function declarations hoist.
func (e *bunEmitter) emitTopLevelStatements() {
	for _, stmt := range e.prog.TopLevelStmts {
		file := ast.GetSourceFileOfNode(stmt)
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration, ast.KindTypeAliasDeclaration, ast.KindClassDeclaration, ast.KindImportDeclaration:
		case ast.KindExpressionStatement:
			e.line(e.emitExpr(file, stmt.Expression()) + ";")
		default:
			if !e.declaredByForm(stmt) {
				e.line(e.rewriteTopExprText(file, stmt))
			}
		}
	}
}

// rewriteTopExprText lowers the initializer of a single top-level declaration,
// such as runSync(fn(...)) and runPromise(fn(...)) entry calls.
func (e *bunEmitter) rewriteTopExprText(file *ast.SourceFile, node *ast.Node) string {
	if node.Kind == ast.KindVariableStatement {
		declList := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
		if vd := declList.Declarations.Nodes[0].AsVariableDeclaration(); len(declList.Declarations.Nodes) == 1 && vd.Initializer != nil {
			tyPart := ""
			if vd.Type != nil {
				tyPart = ": " + e.text(file, vd.Type)
			}
			return fmt.Sprintf("%s %s%s = %s;", declKeyword(declList), e.text(file, vd.Name()), tyPart, e.emitExpr(file, vd.Initializer))
		}
	}
	return e.text(file, node)
}

// declKeyword returns the const, let or var keyword of a declaration list.
func declKeyword(dl *ast.VariableDeclarationList) string {
	if dl.Flags&ast.NodeFlagsLet != 0 {
		return "let"
	} else if dl.Flags&ast.NodeFlagsConst == 0 {
		return "var"
	}
	return "const"
}

func formatParamsWithTypes(params []vibelangaot.ParamDecl, sig *vibelangaot.MethodSig) string {
	parts := make([]string, 0, len(params))
	for i, pr := range params {
		ty := pr.TypeText
		if ty == "" && sig != nil && i < len(sig.Params) {
			ty = sig.Params[i].TypeText
		}
		if ty != "" {
			parts = append(parts, fmt.Sprintf("%s: %s", pr.Name, ty))
		} else {
			parts = append(parts, pr.Name)
		}
	}
	return strings.Join(parts, ", ")
}

func zeroValueForType(ty string) string {
	switch strings.TrimSpace(ty) {
	case "number", "int32":
		return "0"
	case "string":
		return `""`
	case "boolean":
		return "false"
	case "void":
		return "undefined"
	case "":
		return "undefined as never"
	default:
		return fmt.Sprintf("null as unknown as %s", ty)
	}
}
