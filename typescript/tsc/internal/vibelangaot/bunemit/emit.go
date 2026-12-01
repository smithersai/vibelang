package bunemit

import (
	"cmp"
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit/rtlib"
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
	layerInit      map[string]*ast.Node                     // top-level Layer const name -> initializer
	cold           map[*ast.Node]vibelangaot.ColdEscapeSite // effect values that escape `try` position
	variants       map[string]bool                          // data variant names
	matchSubj      map[string]string                        // match temp -> the identifier it aliases
	plan           *workerPlan                              // Worker-pool sites and kernels
	fibers         bool                                     // the program needs the $Fiber runtime
	subst          map[*ast.Node]string                     // expression -> the temp that already holds its value
	facts          *facts                                   // lowering facts shared by every emission pass
	async          bool                                     // the code being written may `await`
	plain          bool                                     // lowering non-effect code: only effect values change
	coldFns        map[string]bool                          // effect functions that need a cold-thunk factory
}

// facts are whole-program facts that only lowering reveals. Emit repeats the
// emission until a pass adds none, so every call site agrees with its callee.
type facts struct {
	rtFns      map[string]bool // effect functions whose lowered body uses $rt
	envMethods map[string]bool // "Service.method" whose lowered body reads $env
	syncFns    map[string]bool // async-tier effect functions whose lowered body never awaits
	changed    bool
}

// Emit generates 100%-typed, Effect-runtime-free TypeScript (plus an
// optional Worker file for multi-core parallel Effects) targeting `bun compile`.
func Emit(prog *vibelangaot.Program, opts Options) Output {
	f := &facts{rtFns: map[string]bool{}, envMethods: map[string]bool{}, syncFns: map[string]bool{}}
	for {
		f.changed = false
		if out := newEmitter(prog, opts, f).run(); !f.changed {
			return out
		}
	}
}

func newEmitter(prog *vibelangaot.Program, opts Options, f *facts) *bunEmitter {
	workerBase := opts.WorkerBaseName
	if workerBase == "" {
		workerBase = "aot.worker.ts"
	}
	return &bunEmitter{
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
		facts:          f,
		coldFns:        map[string]bool{},
	}
}

// run writes one complete emission pass.
func (e *bunEmitter) run() Output {
	e.indexProgram()
	e.planPool()
	e.fibers = e.usesFibers()
	e.emitRuntimeHeader()
	e.emitTypeAndHelperDecls()
	e.emitTopLevelStatements()
	e.emitPlainFunctions()
	e.emitEffectFunctions()
	e.emitColdFactories()
	if len(e.plan.sites) == 0 {
		return Output{MainTS: e.buf.String()}
	}
	e.line("$POOL.shutdown();")
	return Output{MainTS: e.buf.String(), WorkerTS: e.emitBunWorker()}
}

// needsRT reports whether compiled effect function ef takes the $rt parameter.
func (e *bunEmitter) needsRT(ef *vibelangaot.EffectFn) bool {
	return ef.UsesRT || ef.Tier != vibelangaot.TierPure || e.facts.rtFns[ef.Name]
}

// suspends reports whether ef is emitted as an async function. The analyzer's
// async tier is an upper bound: a body that lowers without one await, such as
// a `try.all` the Worker pool runs, is emitted and called synchronously.
func (e *bunEmitter) suspends(ef *vibelangaot.EffectFn) bool {
	return ef.Tier == vibelangaot.TierAsync && !e.facts.syncFns[ef.Name]
}

// retType returns the success type ef is emitted with.
func (e *bunEmitter) retType(ef *vibelangaot.EffectFn) string {
	return cmp.Or(ef.SuccessTy, vibelangaot.InferReturnType(ast.GetSourceFileOfNode(ef.Node), ef.Node), "unknown")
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
		e.line(e.plainText(ast.GetSourceFileOfNode(pf.Node), pf.Node))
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
			// A real method, not a field: a field would shadow the method a provide site defines.
			e.line(fmt.Sprintf("%s(%s): %s { throw new Error(%q); }", m.Name, e.methodParams(svc, m, formatParamsWithTypes(nil, m.Params, nil)), cmp.Or(m.SuccessTy, "unknown"), "service "+svc.Name+" is not provided"))
		}
	}
	e.indent--
	e.line("}")
	e.line("")
}

// methodParams leads a service method's parameter list with the runtime
// context a failing method takes and the environment a method that reads
// services takes. The caller passes its active environment, so an overridden
// service stays visible to whatever the method calls.
func (e *bunEmitter) methodParams(svc *vibelangaot.ServiceDecl, sig *vibelangaot.MethodSig, params string) string {
	var lead []string
	if sig != nil && sig.CanFail {
		lead = append(lead, "$rt: $EffectRT")
	}
	if sig != nil && e.facts.envMethods[svc.Name+"."+sig.Name] {
		lead = append(lead, "$env: $AppEnv")
	}
	if params != "" {
		lead = append(lead, params)
	}
	return strings.Join(lead, ", ")
}

func (e *bunEmitter) emitServiceProp(svc *vibelangaot.ServiceDecl, prop *ast.Node) {
	file := ast.GetSourceFileOfNode(prop)
	switch prop.Kind {
	case ast.KindPropertyAssignment:
		pa := prop.AsPropertyAssignment()
		name := pa.Name().Text()
		init := ast.SkipParentheses(pa.Initializer)
		if init.Kind == ast.KindArrowFunction || init.Kind == ast.KindFunctionExpression {
			e.emitServiceMethod(file, svc, name, init)
			return
		}
		e.line(fmt.Sprintf("%s = %s;", name, e.text(file, init)))
	case ast.KindMethodDeclaration:
		e.emitServiceMethod(file, svc, prop.Name().Text(), prop)
	}
}

func (e *bunEmitter) emitServiceMethod(file *ast.SourceFile, svc *vibelangaot.ServiceDecl, name string, fn *ast.Node) {
	sig := vibelangaot.FindMethodSig(svc, name)
	canFail := sig != nil && sig.CanFail
	retTy := "unknown"
	if sig != nil && sig.SuccessTy != "" {
		retTy = sig.SuccessTy
	}
	s := e.sub()
	s.curZero, s.env = rtlib.ZeroValue(retTy), "$env"
	s.emitServiceMethodBody(file, fn.Body(), canFail, retTy)
	if key := svc.Name + "." + name; sig != nil && !e.facts.envMethods[key] && strings.Contains(s.buf.String(), "$env") {
		e.facts.envMethods[key], e.facts.changed = true, true
	}
	params := e.methodParams(svc, sig, formatParamsWithTypes(file, vibelangaot.ExtractParams(file, fn.Parameters()), sig))
	e.line(fmt.Sprintf("%s(%s): %s {", name, params, retTy))
	e.buf.WriteString(s.buf.String())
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
	case vibelangaot.IsEffectBlock(expr) && expr.Body().Kind == ast.KindBlock:
		// The method runs the effect block it returns.
		e.emitStmts(file, expr.Body())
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
	retTy := e.retType(fn)
	e.curZero = rtlib.ZeroValue(retTy)
	hasRT := e.needsRT(fn)
	var sig []string
	if hasRT {
		sig = append(sig, "$rt: $EffectRT")
	}
	if fn.NeedsEnv && len(e.prog.Services) > 0 {
		sig, e.env = append(sig, "$env: $AppEnv"), "$env"
	}
	for _, pr := range fn.Params {
		sig = append(sig, paramText(file, pr))
	}
	isAsync := e.suspends(fn)
	head := fmt.Sprintf("function %s(%s): %s {", fn.Name, strings.Join(sig, ", "), retTy)
	if isAsync {
		head = fmt.Sprintf("async function %s(%s): Promise<%s> {", fn.Name, strings.Join(sig, ", "), retTy)
	}
	if fn.Exported {
		head = "export " + head
	}
	recursive := !isAsync && e.reaches(fn.Name, fn.Name, map[string]bool{})
	e.line(fmt.Sprintf("// [vibelang-aot] tier=%s fail=%v env=%v scope=%v", fn.Tier, fn.CanFail, fn.NeedsEnv, fn.UsesScope))
	for _, gen := range []bool{false, true} {
		if e.gen = gen; gen && !recursive {
			break
		}
		e.async = isAsync && !gen
		s := e.sub()
		if body := fn.Node.Body(); body != nil && body.Kind == ast.KindBlock {
			s.emitStmts(file, body)
		} else if body != nil {
			s.line(fmt.Sprintf("return %s;", s.emitExpr(file, body)))
		}
		if gen {
			head = fmt.Sprintf("function* %s$t(%s): $Gen<%s> {", fn.Name, strings.Join(sig, ", "), retTy)
		}
		// A body that turned out to use $rt gains the parameter in the next pass,
		// and one that never awaits loses `async`.
		if !hasRT && strings.Contains(s.buf.String(), "$rt") {
			e.facts.rtFns[fn.Name], e.facts.changed = true, true
		}
		if isAsync && !strings.Contains(s.buf.String(), "await ") {
			e.facts.syncFns[fn.Name], e.facts.changed = true, true
		}
		e.line(head)
		e.buf.WriteString(s.buf.String())
		e.line("}")
	}
	e.line("")
	e.curFn, e.gen, e.async, e.env = nil, false, false, "$ENV"
}

// paramText renders one declared parameter, keeping its default value.
func paramText(file *ast.SourceFile, pr vibelangaot.ParamDecl) string {
	out := pr.Name
	if pr.Rest {
		out = "..." + out
	}
	if pr.Optional && pr.Default == nil {
		out += "?"
	}
	if pr.TypeText != "" {
		out += ": " + pr.TypeText
	}
	if pr.Default != nil {
		out += " = " + vibelangaot.SourceSlice(file, pr.Default)
	}
	return out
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
		case ast.KindVariableStatement:
			// A Layer constant has no runtime value: each provide site builds its services.
			first := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
			if !e.declaredByForm(stmt) && (first.Name().Kind != ast.KindIdentifier || e.layerInit[first.Name().Text()] == nil) {
				e.line(e.rewriteTopExprText(file, stmt))
			}
		default:
			e.line(e.plainText(file, stmt))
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
	return e.plainText(file, node)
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

// formatParamsWithTypes renders a parameter list, taking a missing type from
// sig and keeping rest, optional and default markers. A nil file drops
// defaults, which only a declaration's source can render.
func formatParamsWithTypes(file *ast.SourceFile, params []vibelangaot.ParamDecl, sig *vibelangaot.MethodSig) string {
	parts := make([]string, 0, len(params))
	for i, pr := range params {
		if pr.TypeText == "" && sig != nil && i < len(sig.Params) {
			pr.TypeText = sig.Params[i].TypeText
		}
		if file == nil {
			pr.Default = nil
		}
		parts = append(parts, paramText(file, pr))
	}
	return strings.Join(parts, ", ")
}
