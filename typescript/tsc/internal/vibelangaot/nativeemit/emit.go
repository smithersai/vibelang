package nativeemit

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Options configures native C23 code emission.
type Options struct {
	Threads int
}

type nativeEmitter struct {
	prog        *vibelangaot.Program
	opts        Options
	buf         strings.Builder
	indent      int
	tmpSeq      int
	curFn       *vibelangaot.EffectFn
	curRetTy    string
	serviceVars map[string]string
	structTypes map[string][]vibelangaot.FieldDecl
	localTypes  map[string]string
	arrayLens   map[string]int
	unsupported []Unsupported
}

// Emit compiles the analyzed VibeLang vibelangaot.Program IR directly to typed C23
// source code linked with the embedded M:N work-stealing pthread Effect runtime.
// It also returns every form it could not lower faithfully; the C is only
// usable when that list is empty.
func Emit(prog *vibelangaot.Program, opts Options) (string, []Unsupported) {
	e := &nativeEmitter{
		prog:        prog,
		opts:        opts,
		serviceVars: map[string]string{},
		structTypes: map[string][]vibelangaot.FieldDecl{},
		localTypes:  map[string]string{},
		arrayLens:   map[string]int{},
	}
	e.collectStructs()
	for _, ed := range prog.Errors {
		e.structTypes[ed.Name] = ed.Fields
	}
	e.structTypes["VibeAcquired"] = []vibelangaot.FieldDecl{{Name: "handle", TypeText: "number"}, {Name: "active", TypeText: "boolean"}}
	e.emitRuntimeHeader()
	e.emitStructTypedefs()
	e.emitGlobals()
	e.emitPlainFunctions()
	e.emitServiceStructsAndMethods()
	e.emitEffectPrototypes()
	e.emitEffectFunctions()
	e.emitKernelDispatcher()
	e.emitMainFunction()
	return e.buf.String(), e.unsupported
}

func (e *nativeEmitter) line(s string) {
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

func (e *nativeEmitter) fresh(prefix string) string {
	e.tmpSeq++
	return fmt.Sprintf("v_%s_%d", prefix, e.tmpSeq)
}

func (e *nativeEmitter) collectStructs() {
	for _, stmt := range e.prog.TopLevelStmts {
		file := ast.GetSourceFileOfNode(stmt)
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration:
			id := stmt.AsInterfaceDeclaration()
			var fields []vibelangaot.FieldDecl
			for _, m := range id.Members.Nodes {
				if m.Kind == ast.KindPropertySignature && m.Name() != nil {
					fields = append(fields, vibelangaot.FieldDecl{
						Name:     m.Name().Text(),
						TypeText: vibelangaot.CleanTypeText(file, m.Type()),
					})
				}
			}
			e.structTypes[id.Name().Text()] = fields
		case ast.KindClassDeclaration:
			cd := stmt.AsClassDeclaration()
			if cd.Name() == nil {
				continue
			}
			var fields []vibelangaot.FieldDecl
			for _, m := range cd.Members.Nodes {
				if m.Kind == ast.KindPropertyDeclaration && m.Name() != nil {
					pd := m.AsPropertyDeclaration()
					fields = append(fields, vibelangaot.FieldDecl{
						Name:     pd.Name().Text(),
						TypeText: vibelangaot.CleanTypeText(file, pd.Type),
					})
				}
			}
			e.structTypes[cd.Name().Text()] = fields
		}
	}
}

func (e *nativeEmitter) emitStructTypedefs() {
	for _, stmt := range e.prog.TopLevelStmts {
		var name string
		switch stmt.Kind {
		case ast.KindInterfaceDeclaration:
			name = stmt.AsInterfaceDeclaration().Name().Text()
		case ast.KindClassDeclaration:
			if stmt.Name() != nil {
				name = stmt.Name().Text()
			}
		default:
			continue
		}
		fields := e.structTypes[name]
		e.line(fmt.Sprintf("typedef struct %s {", name))
		for _, f := range fields {
			e.line(fmt.Sprintf("  %s %s;", cTypeFor(f.TypeText), f.Name))
		}
		if len(fields) == 0 {
			e.line("  int32_t _pad;")
		}
		e.line(fmt.Sprintf("} %s;", name))
		e.line("")
	}
}

func (e *nativeEmitter) emitGlobals() {
	for _, stmt := range e.prog.TopLevelStmts {
		if stmt.Kind != ast.KindVariableStatement {
			continue
		}
		file := ast.GetSourceFileOfNode(stmt)
		dl := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
		for _, d := range dl.Declarations.Nodes {
			vd := d.AsVariableDeclaration()
			if vd.Name() == nil || vd.Initializer == nil {
				continue
			}
			name := vd.Name().Text()
			init := ast.SkipParentheses(vd.Initializer)
			if init.Kind == ast.KindNumericLiteral {
				e.line(fmt.Sprintf("static int64_t %s = %s;", name, vibelangaot.SourceSlice(file, init)))
			} else if init.Kind == ast.KindStringLiteral {
				e.line(fmt.Sprintf("static const char *%s = %s;", name, vibelangaot.SourceSlice(file, init)))
			}
		}
	}
	e.line("")
}

func (e *nativeEmitter) emitPlainFunctions() {
	for _, pf := range e.prog.PlainFns {
		file := ast.GetSourceFileOfNode(pf.Node)
		retTy := cTypeFor(pf.ReturnType)
		if retTy == "void" {
			retTy = "int64_t"
		}
		var params []string
		for _, pr := range pf.Params {
			ty := pr.TypeText
			if ty == "" {
				ty = "number"
			}
			params = append(params, fmt.Sprintf("%s %s", cTypeFor(ty), pr.Name))
		}
		if len(params) == 0 {
			params = append(params, "void")
		}
		e.line(fmt.Sprintf("static %s %s(%s) {", retTy, pf.Name, strings.Join(params, ", ")))
		e.indent++
		if pf.Node.Body() != nil && pf.Node.Body().Kind == ast.KindBlock {
			for _, st := range pf.Node.Body().AsBlock().Statements.Nodes {
				e.emitStmt(file, st)
			}
		}
		e.indent--
		e.line("}")
		e.line("")
	}
}

func (e *nativeEmitter) emitServiceStructsAndMethods() {
	if len(e.prog.Services) == 0 {
		e.line("typedef struct AppEnv { int32_t _empty; } AppEnv;")
		e.line("static AppEnv g_env = {0};")
		e.line("")
		return
	}
	for _, svc := range e.prog.Services {
		e.line(fmt.Sprintf("typedef struct Svc_%s { int64_t seq; } Svc_%s;", svc.Name, svc.Name))
		e.emitServiceCMethods(svc)
	}
	e.line("typedef struct AppEnv {")
	for _, svc := range e.prog.Services {
		e.line(fmt.Sprintf("  Svc_%s %s;", svc.Name, svc.Name))
	}
	e.line("} AppEnv;")
	e.line("static AppEnv g_env;")
	e.line("")
}

func (e *nativeEmitter) emitServiceCMethods(svc *vibelangaot.ServiceDecl) {
	impl := e.prog.ServiceImpls[svc.Name]
	if impl == nil || impl.ImplExpr == nil || impl.ImplExpr.Kind != ast.KindObjectLiteralExpression {
		return
	}
	for _, prop := range impl.ImplExpr.AsObjectLiteralExpression().Properties.Nodes {
		file := ast.GetSourceFileOfNode(prop)
		var name string
		var fn *ast.Node
		switch prop.Kind {
		case ast.KindPropertyAssignment:
			pa := prop.AsPropertyAssignment()
			name = pa.Name().Text()
			fn = ast.SkipParentheses(pa.Initializer)
		case ast.KindMethodDeclaration:
			name = prop.Name().Text()
			fn = prop
		default:
			continue
		}
		sig := vibelangaot.FindMethodSig(svc, name)
		retTS := "number"
		canFail := false
		if sig != nil {
			if sig.SuccessTy != "" {
				retTS = sig.SuccessTy
			}
			canFail = sig.CanFail
		}
		var params []string
		params = append(params, fmt.Sprintf("Svc_%s *self", svc.Name))
		if canFail {
			params = append(params, "VibeRT *rt")
		}
		for i, pr := range vibelangaot.ExtractParams(file, fn.Parameters()) {
			ty := pr.TypeText
			if ty == "" && sig != nil && i < len(sig.Params) {
				ty = sig.Params[i].TypeText
			}
			if ty == "" {
				ty = "number"
			}
			params = append(params, fmt.Sprintf("%s %s", cTypeFor(ty), pr.Name))
		}
		e.line(fmt.Sprintf("static inline %s %s_%s(%s) {", cTypeFor(retTS), svc.Name, name, strings.Join(params, ", ")))
		e.indent++
		e.line("(void)self;")
		e.curRetTy = retTS
		e.emitServiceCBody(file, fn.Body(), retTS)
		e.indent--
		e.line("}")
		e.line("")
	}
}

func (e *nativeEmitter) emitServiceCBody(file *ast.SourceFile, body *ast.Node, retTS string) {
	if body == nil {
		return
	}
	if body.Kind == ast.KindBlock {
		for _, st := range body.AsBlock().Statements.Nodes {
			e.emitStmt(file, st)
		}
		return
	}
	e.emitEffectReturnC(file, body, retTS)
}

func (e *nativeEmitter) emitEffectReturnC(file *ast.SourceFile, expr *ast.Node, retTS string) {
	expr = ast.SkipParentheses(expr)
	switch {
	case expr.Kind == ast.KindConditionalExpression:
		c := expr.AsConditionalExpression()
		e.line(fmt.Sprintf("if (%s) {", e.emitExpr(file, c.Condition)))
		e.indent++
		e.emitEffectReturnC(file, c.WhenTrue, retTS)
		e.indent--
		e.line("} else {")
		e.indent++
		e.emitEffectReturnC(file, c.WhenFalse, retTS)
		e.indent--
		e.line("}")
	case vibelangaot.IsNamedCall(expr, "fail") && len(expr.Arguments()) == 1:
		e.emitFailC(file, expr.Arguments()[0])
	case vibelangaot.IsNamedCall(expr, "succeed") && len(expr.Arguments()) == 1:
		e.line(fmt.Sprintf("return %s;", e.emitTypedValueC(file, expr.Arguments()[0], retTS)))
	case vibelangaot.IsNamedCall(expr, "sync") && len(expr.Arguments()) == 1:
		thunk := ast.SkipParentheses(expr.Arguments()[0])
		if thunk.Kind == ast.KindArrowFunction && thunk.Body() != nil {
			if thunk.Body().Kind == ast.KindBlock {
				for _, st := range thunk.Body().AsBlock().Statements.Nodes {
					e.emitStmt(file, st)
				}
				return
			}
			e.line(fmt.Sprintf("return %s;", e.emitExpr(file, thunk.Body())))
			return
		}
	default:
		e.line(fmt.Sprintf("return %s;", e.emitTypedValueC(file, expr, retTS)))
	}
}

func (e *nativeEmitter) emitEffectPrototypes() {
	for _, fn := range e.prog.EffectFns {
		e.line(e.effectFnSignature(fn) + ";")
	}
	e.line("")
}

func cFnName(name string) string {
	if name == "main" {
		return "vibe_main"
	}
	return name
}

func (e *nativeEmitter) effectFnSignature(fn *vibelangaot.EffectFn) string {
	file := ast.GetSourceFileOfNode(fn.Node)
	retTS := fn.SuccessTy
	if retTS == "" {
		retTS = vibelangaot.InferReturnType(file, fn.Node)
	}
	var params []string
	if fn.UsesRT || fn.Tier != vibelangaot.TierPure {
		params = append(params, "VibeRT *rt")
	}
	if fn.NeedsEnv {
		params = append(params, "AppEnv *env")
	}
	for _, pr := range fn.Params {
		ty := pr.TypeText
		if ty == "" {
			ty = "number"
		}
		params = append(params, fmt.Sprintf("%s %s", cTypeFor(ty), pr.Name))
	}
	if len(params) == 0 {
		params = append(params, "void")
	}
	return fmt.Sprintf("static %s %s(%s)", cTypeFor(retTS), cFnName(fn.Name), strings.Join(params, ", "))
}

func (e *nativeEmitter) emitEffectFunctions() {
	for _, fn := range e.prog.EffectFns {
		file := ast.GetSourceFileOfNode(fn.Node)
		e.curFn = fn
		e.serviceVars = map[string]string{}
		e.localTypes = map[string]string{}
		for _, pr := range fn.Params {
			e.localTypes[pr.Name] = pr.TypeText
		}
		retTS := fn.SuccessTy
		if retTS == "" {
			retTS = vibelangaot.InferReturnType(file, fn.Node)
		}
		e.curRetTy = retTS
		e.line(fmt.Sprintf("/* [vibelang-aot native] tier=%s fail=%v env=%v scope=%v */",
			fn.Tier, fn.CanFail, fn.NeedsEnv, fn.UsesScope))
		e.line(e.effectFnSignature(fn) + " {")
		e.indent++
		if fn.Node.Body() != nil && fn.Node.Body().Kind == ast.KindBlock {
			for _, st := range fn.Node.Body().AsBlock().Statements.Nodes {
				e.emitStmt(file, st)
			}
		}
		e.indent--
		e.line("}")
		e.line("")
		e.curFn = nil
	}
}

func (e *nativeEmitter) emitKernelDispatcher() {
	e.line("static int32_t vibe_dispatch_kernel(int32_t kernel_id, int32_t a0, int32_t a1, _Atomic int32_t *cancel) {")
	e.indent++
	e.line("(void)a0; (void)a1; (void)cancel;")
	for _, k := range e.prog.ParallelKernels {
		ef := e.prog.EffectFnByName[k.CalleeName]
		if ef != nil && len(ef.Params) >= 2 {
			e.line(fmt.Sprintf("if (kernel_id == %d) return vibe_exact_i32(%s((int64_t)a0, (int64_t)a1));", k.ID, k.CalleeName))
		} else {
			e.line(fmt.Sprintf("if (kernel_id == %d) return vibe_exact_i32(%s((int64_t)a0));", k.ID, k.CalleeName))
		}
	}
	e.line("return 0;")
	e.indent--
	e.line("}")
	e.line("")
}

func (e *nativeEmitter) emitMainFunction() {
	e.line("int main(void) {")
	e.indent++
	e.line("_Atomic int32_t root_cancel = 0;")
	e.line("VibeRT rt_val;")
	e.line("VibeRT *rt = &rt_val;")
	e.line("AppEnv *env = &g_env;")
	e.line("vibe_rt_init(rt, &root_cancel);")
	e.line("(void)env;")
	if mainFn := e.prog.EffectFnByName["main"]; mainFn != nil {
		var args []string
		if mainFn.UsesRT || mainFn.Tier != vibelangaot.TierPure {
			args = append(args, "rt")
		}
		if mainFn.NeedsEnv {
			args = append(args, "env")
		}
		e.line(fmt.Sprintf("%s(%s);", cFnName(mainFn.Name), strings.Join(args, ", ")))
	}
	e.line("vibe_pool_shutdown(&g_pool);")
	e.line("return rt->failed ? 1 : 0;")
	e.indent--
	e.line("}")
}
