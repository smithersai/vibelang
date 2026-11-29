package bunemit

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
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
	tmpSeq         int
	curFn          *vibelangaot.EffectFn
	curZero        string
	serviceVars    map[string]string // local var name -> service name (from `const u = try Users`)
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
		serviceVars:    map[string]string{},
	}
	e.emitRuntimeHeader()
	e.emitTypeAndHelperDecls()
	e.emitTopLevelVars()
	e.emitPlainFunctions()
	e.emitEffectFunctions()
	e.emitTopLevelStatements()
	if prog.UsesParallelPool && opts.Threads != 1 {
		e.line("$POOL.shutdown();")
	}
	out := Output{MainTS: e.buf.String()}
	if prog.UsesParallelPool && opts.Threads != 1 {
		out.WorkerTS = emitBunWorker(prog)
	}
	return out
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
	e.tmpSeq++
	return fmt.Sprintf("$%s_%d", prefix, e.tmpSeq)
}

func (e *bunEmitter) emitTypeAndHelperDecls() {
	for _, stmt := range e.prog.TopLevelStmts {
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration, ast.KindTypeAliasDeclaration, ast.KindClassDeclaration:
			file := ast.GetSourceFileOfNode(stmt)
			e.line(vibelangaot.SourceSlice(file, stmt))
			e.line("")
		}
	}
}

func (e *bunEmitter) emitTopLevelVars() {
	for _, stmt := range e.prog.TopLevelStmts {
		if stmt.Kind == ast.KindVariableStatement {
			file := ast.GetSourceFileOfNode(stmt)
			e.line(e.rewriteTopExprText(file, stmt))
		}
	}
	e.line("")
}

func (e *bunEmitter) emitPlainFunctions() {
	for _, pf := range e.prog.PlainFns {
		file := ast.GetSourceFileOfNode(pf.Node)
		e.line(vibelangaot.SourceSlice(file, pf.Node))
		e.line("")
	}
}

func (e *bunEmitter) emitServiceImplClass(svc *vibelangaot.ServiceDecl) {
	impl := e.prog.ServiceImpls[svc.Name]
	e.line(fmt.Sprintf("class $SvcImpl_%s {", svc.Name))
	if impl != nil && impl.ImplExpr != nil && impl.ImplExpr.Kind == ast.KindObjectLiteralExpression {
		e.indent++
		for _, prop := range impl.ImplExpr.AsObjectLiteralExpression().Properties.Nodes {
			e.emitServiceProp(svc, prop)
		}
		e.indent--
	}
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
		e.line(fmt.Sprintf("%s = %s;", name, vibelangaot.SourceSlice(file, init)))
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
		for _, st := range body.AsBlock().Statements.Nodes {
			e.emitEffectStmt(file, st)
		}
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
				for _, st := range thunk.Body().AsBlock().Statements.Nodes {
					e.line(vibelangaot.SourceSlice(file, st))
				}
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

func (e *bunEmitter) emitEffectFn(fn *vibelangaot.EffectFn) {
	file := ast.GetSourceFileOfNode(fn.Node)
	e.curFn = fn
	e.serviceVars = map[string]string{}
	retTy := fn.SuccessTy
	if retTy == "" {
		retTy = vibelangaot.InferReturnType(file, fn.Node)
	}
	e.curZero = zeroValueForType(retTy)

	var sigParams []string
	if fn.UsesRT || fn.Tier != vibelangaot.TierPure {
		sigParams = append(sigParams, "$rt: $EffectRT")
	}
	if fn.NeedsEnv && len(e.prog.Services) > 0 {
		sigParams = append(sigParams, "$env: $AppEnv")
	}
	for _, pr := range fn.Params {
		pstr := pr.Name
		if pr.Optional {
			pstr += "?"
		}
		if pr.TypeText != "" {
			pstr += ": " + pr.TypeText
		}
		sigParams = append(sigParams, pstr)
	}

	prefix := ""
	if fn.Exported {
		prefix = "export "
	}
	asyncKw := ""
	fullRet := retTy
	if fn.Tier == vibelangaot.TierAsync {
		asyncKw = "async "
		fullRet = fmt.Sprintf("Promise<%s>", retTy)
	}
	e.line(fmt.Sprintf("// [vibelang-aot] tier=%s fail=%v env=%v scope=%v",
		fn.Tier, fn.CanFail, fn.NeedsEnv, fn.UsesScope))
	e.line(fmt.Sprintf("%s%sfunction %s(%s): %s {",
		prefix, asyncKw, fn.Name, strings.Join(sigParams, ", "), fullRet))
	e.indent++
	body := fn.Node.Body()
	if body != nil {
		if body.Kind == ast.KindBlock {
			for _, st := range body.AsBlock().Statements.Nodes {
				e.emitEffectStmt(file, st)
			}
		} else {
			v := e.emitExpr(file, body)
			e.line(fmt.Sprintf("return %s;", v))
		}
	}
	e.indent--
	e.line("}")
	e.line("")
	e.curFn = nil
}

func (e *bunEmitter) emitTopLevelStatements() {
	for _, stmt := range e.prog.TopLevelStmts {
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration, ast.KindTypeAliasDeclaration, ast.KindClassDeclaration, ast.KindVariableStatement:
			continue
		}
		file := ast.GetSourceFileOfNode(stmt)
		e.emitTopStmt(file, stmt)
	}
}

func (e *bunEmitter) emitTopStmt(file *ast.SourceFile, stmt *ast.Node) {
	if stmt.Kind == ast.KindVariableStatement {
		e.line(e.rewriteTopExprText(file, stmt))
		return
	}
	if stmt.Kind == ast.KindExpressionStatement {
		e.line(e.emitExpr(file, stmt.Expression()) + ";")
		return
	}
	e.line(e.rewriteTopExprText(file, stmt))
}

func (e *bunEmitter) rewriteTopExprText(file *ast.SourceFile, node *ast.Node) string {
	raw := vibelangaot.SourceSlice(file, node)
	// Rewrite runSync(fn(...)) and runPromise(fn(...)) top-level entry calls.
	if node.Kind == ast.KindVariableStatement {
		declList := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
		if len(declList.Declarations.Nodes) == 1 {
			vd := declList.Declarations.Nodes[0].AsVariableDeclaration()
			if vd.Initializer != nil {
				kw := "const"
				if declList.Flags&ast.NodeFlagsLet != 0 {
					kw = "let"
				} else if declList.Flags&ast.NodeFlagsConst == 0 {
					kw = "var"
				}
				tyPart := ""
				if vd.Type != nil {
					tyPart = ": " + vibelangaot.SourceSlice(file, vd.Type)
				}
				return fmt.Sprintf("%s %s%s = %s;", kw, vibelangaot.SourceSlice(file, vd.Name()), tyPart, e.emitExpr(file, vd.Initializer))
			}
		}
	}
	return raw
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
	case "void", "":
		return "undefined as any"
	default:
		return fmt.Sprintf("null as unknown as %s", ty)
	}
}
