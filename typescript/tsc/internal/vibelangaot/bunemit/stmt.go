package bunemit

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// emitEffectStmt lowers a single statement inside an Effect function or block
// directly to zero-overhead imperative TypeScript without Effect.gen.
func (e *bunEmitter) emitEffectStmt(file *ast.SourceFile, st *ast.Node) {
	if st == nil {
		return
	}
	switch {
	case st.Kind == ast.KindThrowStatement:
		e.emitThrowStmt(file, st.Expression())
	case vibelangaot.IsProvideBlock(st):
		e.emitProvideBlock(file, st)
	case vibelangaot.MaskBlockKind(st) != "":
		e.emitMaskBlock(file, st, vibelangaot.MaskBlockKind(st))
	case st.Kind == ast.KindVariableStatement:
		e.emitVarStmt(file, st)
	case st.Kind == ast.KindReturnStatement:
		e.emitReturnStmt(file, st)
	case st.Kind == ast.KindIfStatement:
		e.emitIfStmt(file, st)
	case st.Kind == ast.KindForStatement:
		e.emitForStmt(file, st)
	case st.Kind == ast.KindForOfStatement:
		e.emitForOfStmt(file, st)
	case st.Kind == ast.KindBlock:
		e.line("{")
		e.indent++
		for _, inner := range st.AsBlock().Statements.Nodes {
			e.emitEffectStmt(file, inner)
		}
		e.indent--
		e.line("}")
	case st.Kind == ast.KindExpressionStatement:
		e.emitExprStmt(file, st.Expression())
	default:
		e.line(vibelangaot.SourceSlice(file, st))
	}
}

func (e *bunEmitter) emitThrowStmt(file *ast.SourceFile, expr *ast.Node) {
	e.emitZeroAllocFail(file, expr)
	e.line(fmt.Sprintf("return %s;", e.curZero))
}

// emitZeroAllocFail writes a tagged error directly into $rt's unboxed inline
// register fields when failing with `new KnownError({ ... })`, avoiding ANY
// heap allocation on the throw path!
func (e *bunEmitter) emitZeroAllocFail(file *ast.SourceFile, expr *ast.Node) {
	expr = ast.SkipParentheses(expr)
	if expr != nil && expr.Kind == ast.KindNewExpression {
		ne := expr.AsNewExpression()
		errName := vibelangaot.CalleeBaseName(ne.Expression)
		if ed := e.prog.ErrorByName[errName]; ed != nil {
			e.line("$rt.failed = 1;")
			e.line(fmt.Sprintf("$rt.errTag = $ERR_%s;", ed.Name))
			if ne.Arguments != nil && len(ne.Arguments.Nodes) == 1 && ne.Arguments.Nodes[0].Kind == ast.KindObjectLiteralExpression {
				for _, prop := range ne.Arguments.Nodes[0].AsObjectLiteralExpression().Properties.Nodes {
					k, v := vibelangaot.ExtractObjPropKV(file, prop)
					if k != "" {
						e.line(fmt.Sprintf("$rt.err_%s_%s = %s;", ed.Name, k, e.emitExpr(file, v)))
					}
				}
			}
			return
		}
	}
	e.line(fmt.Sprintf("$rt.fail(%s);", e.emitExpr(file, expr)))
}

func (e *bunEmitter) emitProvideBlock(file *ast.SourceFile, block *ast.Node) {
	// Statements[0] is the provide layer expression; Statements[1:] is the body.
	// Services are statically monomorphized into $AppEnv ($ENV).
	for _, inner := range block.AsBlock().Statements.Nodes[1:] {
		e.emitEffectStmt(file, inner)
	}
}

func (e *bunEmitter) emitMaskBlock(file *ast.SourceFile, block *ast.Node, kind string) {
	delta := 1
	if kind == "restore" || kind == "interruptible" {
		delta = -1
	}
	e.line(fmt.Sprintf("$rt.uninterruptible = ($rt.uninterruptible + (%d)) | 0;", delta))
	e.line("try {")
	e.indent++
	for _, inner := range block.AsBlock().Statements.Nodes[1:] {
		e.emitEffectStmt(file, inner)
	}
	e.indent--
	e.line("} finally {")
	e.indent++
	e.line(fmt.Sprintf("$rt.uninterruptible = ($rt.uninterruptible - (%d)) | 0;", delta))
	e.indent--
	e.line("}")
}

func (e *bunEmitter) emitVarStmt(file *ast.SourceFile, st *ast.Node) {
	dl := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	kw := "const"
	if dl.Flags&ast.NodeFlagsLet != 0 {
		kw = "let"
	} else if dl.Flags&ast.NodeFlagsConst == 0 {
		kw = "var"
	}
	for _, d := range dl.Declarations.Nodes {
		vd := d.AsVariableDeclaration()
		name := vibelangaot.SourceSlice(file, vd.Name())
		tyPart := ""
		if vd.Type != nil {
			tyPart = ": " + vibelangaot.SourceSlice(file, vd.Type)
		}
		if vd.Initializer == nil {
			e.line(fmt.Sprintf("%s %s%s;", kw, name, tyPart))
			continue
		}
		// Recognize `const users = try Users` -> record alias, emit zero-cost field read!
		if vibelangaot.IsTryExpr(vd.Initializer) {
			op := vibelangaot.TryOperandOf(vd.Initializer)
			if op != nil && op.Kind == ast.KindIdentifier {
				if _, isSvc := e.prog.ServiceByName[op.Text()]; isSvc {
					e.serviceVars[name] = op.Text()
					e.line(fmt.Sprintf("%s %s = $env.%s;", kw, name, op.Text()))
					continue
				}
			}
		}
		val := e.emitExpr(file, vd.Initializer)
		e.line(fmt.Sprintf("%s %s%s = %s;", kw, name, tyPart, val))
	}
}

func (e *bunEmitter) emitReturnStmt(file *ast.SourceFile, st *ast.Node) {
	if st.Expression() == nil {
		e.line("return;")
		return
	}
	// Check for `return try scoped(effect { ... })` pattern for zero-alloc try/finally!
	if vibelangaot.IsTryExpr(st.Expression()) {
		op := vibelangaot.TryOperandOf(st.Expression())
		if vibelangaot.IsNamedCall(op, "scoped") && len(op.Arguments()) == 1 {
			e.emitZeroAllocScoped(file, op.Arguments()[0], true)
			return
		}
	}
	val := e.emitExpr(file, st.Expression())
	e.line(fmt.Sprintf("return %s;", val))
}

// emitZeroAllocScoped lowers `scoped(effect { const r = try acquireRelease(acq, rel); ... })`
// directly to a native `try { ... } finally { ... }` block with ZERO Scope/Map/closure allocations!
func (e *bunEmitter) emitZeroAllocScoped(file *ast.SourceFile, arg *ast.Node, isReturn bool) {
	blkFn := ast.SkipParentheses(arg)
	if blkFn == nil || blkFn.Body() == nil || blkFn.Body().Kind != ast.KindBlock {
		v := e.emitExpr(file, arg)
		if isReturn {
			e.line(fmt.Sprintf("return %s;", v))
		}
		return
	}
	stmts := blkFn.Body().AsBlock().Statements.Nodes
	var releases []string
	var bodyStmts []*ast.Node
	for _, st := range stmts {
		if rel, ok := e.tryLowerAcquireReleaseStmt(file, st); ok {
			releases = append(releases, rel)
			continue
		}
		bodyStmts = append(bodyStmts, st)
	}
	if len(releases) == 0 {
		for _, st := range bodyStmts {
			e.emitEffectStmt(file, st)
		}
		return
	}
	e.line("try {")
	e.indent++
	for _, st := range bodyStmts {
		e.emitEffectStmt(file, st)
	}
	e.indent--
	e.line("} finally {")
	e.indent++
	// Reverse order finalization (Effect Scope LIFO guarantee!)
	for i := len(releases) - 1; i >= 0; i-- {
		e.line(releases[i])
	}
	e.indent--
	e.line("}")
}

func (e *bunEmitter) tryLowerAcquireReleaseStmt(file *ast.SourceFile, st *ast.Node) (string, bool) {
	if st.Kind != ast.KindVariableStatement {
		return "", false
	}
	dl := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	if len(dl.Declarations.Nodes) != 1 {
		return "", false
	}
	vd := dl.Declarations.Nodes[0].AsVariableDeclaration()
	if vd.Initializer == nil || !vibelangaot.IsTryExpr(vd.Initializer) {
		return "", false
	}
	op := vibelangaot.TryOperandOf(vd.Initializer)
	if !vibelangaot.IsNamedCall(op, "acquireRelease") || len(op.Arguments()) != 2 {
		return "", false
	}
	varName := vibelangaot.SourceSlice(file, vd.Name())
	acqVal := e.emitEffectArgInline(file, op.Arguments()[0])
	e.line(fmt.Sprintf("const %s = %s;", varName, acqVal))
	relExpr := e.buildReleaseStmt(file, op.Arguments()[1], varName)
	return relExpr, true
}

func (e *bunEmitter) emitEffectArgInline(file *ast.SourceFile, arg *ast.Node) string {
	arg = ast.SkipParentheses(arg)
	if vibelangaot.IsNamedCall(arg, "sync") && len(arg.Arguments()) == 1 {
		thunk := ast.SkipParentheses(arg.Arguments()[0])
		if thunk.Kind == ast.KindArrowFunction && thunk.Body() != nil && thunk.Body().Kind != ast.KindBlock {
			return e.emitExpr(file, thunk.Body())
		}
	}
	if vibelangaot.IsNamedCall(arg, "succeed") && len(arg.Arguments()) == 1 {
		return e.emitExpr(file, arg.Arguments()[0])
	}
	return e.emitExpr(file, arg)
}

func (e *bunEmitter) buildReleaseStmt(file *ast.SourceFile, relFn *ast.Node, varName string) string {
	relFn = ast.SkipParentheses(relFn)
	if relFn.Kind == ast.KindArrowFunction && relFn.Body() != nil {
		paramName := varName
		if len(relFn.Parameters()) == 1 {
			paramName = vibelangaot.SourceSlice(file, relFn.Parameters()[0].AsParameterDeclaration().Name())
		}
		body := ast.SkipParentheses(relFn.Body())
		// Unwrap `Effect.sync(() => { ... })` or `sync(() => { ... })`
		if vibelangaot.IsNamedCall(body, "sync") && len(body.Arguments()) == 1 {
			inner := ast.SkipParentheses(body.Arguments()[0])
			if inner.Kind == ast.KindArrowFunction && inner.Body() != nil {
				txt := vibelangaot.SourceSlice(file, inner.Body())
				if paramName != varName {
					txt = strings.ReplaceAll(txt, paramName+".", varName+".")
				}
				return txt
			}
		}
		txt := vibelangaot.SourceSlice(file, body)
		if paramName != varName {
			txt = strings.ReplaceAll(txt, paramName+".", varName+".")
		}
		return txt + ";"
	}
	return fmt.Sprintf("(%s)(%s);", vibelangaot.SourceSlice(file, relFn), varName)
}

func (e *bunEmitter) emitIfStmt(file *ast.SourceFile, st *ast.Node) {
	ifs := st.AsIfStatement()
	cond := e.emitExpr(file, ifs.Expression)
	e.line(fmt.Sprintf("if (%s) {", cond))
	e.indent++
	e.emitEffectStmt(file, ifs.ThenStatement)
	e.indent--
	if ifs.ElseStatement != nil {
		e.line("} else {")
		e.indent++
		e.emitEffectStmt(file, ifs.ElseStatement)
		e.indent--
	}
	e.line("}")
}

func (e *bunEmitter) emitForStmt(file *ast.SourceFile, st *ast.Node) {
	fs := st.AsForStatement()
	initStr := ""
	if fs.Initializer != nil {
		initStr = vibelangaot.SourceSlice(file, fs.Initializer)
	}
	condStr := ""
	if fs.Condition != nil {
		condStr = e.emitExpr(file, fs.Condition)
	}
	incStr := ""
	if fs.Incrementor != nil {
		incStr = e.emitExpr(file, fs.Incrementor)
	}
	e.line(fmt.Sprintf("for (%s; %s; %s) {", initStr, condStr, incStr))
	e.indent++
	e.emitEffectStmt(file, fs.Statement)
	e.indent--
	e.line("}")
}

func (e *bunEmitter) emitForOfStmt(file *ast.SourceFile, st *ast.Node) {
	fo := st.AsForInOrOfStatement()
	e.line(fmt.Sprintf("for (%s of %s) {", vibelangaot.SourceSlice(file, fo.Initializer), e.emitExpr(file, fo.Expression)))
	e.indent++
	e.emitEffectStmt(file, fo.Statement)
	e.indent--
	e.line("}")
}

func (e *bunEmitter) emitExprStmt(file *ast.SourceFile, expr *ast.Node) {
	if vibelangaot.IsIntrinsicCall(expr, "$forConcurrent") {
		e.emitForConcurrentStmt(file, expr)
		return
	}
	val := e.emitExpr(file, expr)
	if val != "" {
		e.line(val + ";")
	}
}

func (e *bunEmitter) emitForConcurrentStmt(file *ast.SourceFile, call *ast.Node) {
	if k := e.prog.KernelByCallNode[call]; k != nil && e.opts.Threads != 1 {
		items := e.emitExpr(file, call.Arguments()[0])
		tmpItems := e.fresh("items")
		e.line(fmt.Sprintf("const %s = %s;", tmpItems, items))
		e.line(fmt.Sprintf("for (let $i: int32 = 0; $i < %s.length; $i = ($i + 1) | 0) {", tmpItems))
		e.line(fmt.Sprintf("  $POOL.taskArgsA[$i] = (%s[$i]!) | 0;", tmpItems))
		e.line("}")
		e.line(fmt.Sprintf("$POOL.runBatch(%d, %s.length | 0);", k.ID, tmpItems))
		return
	}
	items := e.emitExpr(file, call.Arguments()[0])
	bodyFn := call.Arguments()[2]
	e.line(fmt.Sprintf("await Promise.all((%s).map(async %s));", items, vibelangaot.SourceSlice(file, bodyFn)))
}
