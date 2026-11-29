package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// emitStmts lowers every statement of block.
func (e *bunEmitter) emitStmts(file *ast.SourceFile, block *ast.Node) {
	for _, st := range block.AsBlock().Statements.Nodes {
		e.emitEffectStmt(file, st)
	}
}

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
		e.emitMask(vibelangaot.MaskBlockKind(st), func() {
			for _, inner := range st.AsBlock().Statements.Nodes[1:] {
				e.emitEffectStmt(file, inner)
			}
		})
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
		e.emitStmts(file, st)
		e.indent--
		e.line("}")
	case st.Kind == ast.KindExpressionStatement:
		e.emitExprStmt(file, st.Expression())
	default:
		e.line(e.text(file, st))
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
			e.line("$rt.errObj = $NO_ERROR;")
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

func (e *bunEmitter) emitVarStmt(file *ast.SourceFile, st *ast.Node) {
	dl := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	kw := declKeyword(dl)
	for _, d := range dl.Declarations.Nodes {
		vd := d.AsVariableDeclaration()
		name := e.text(file, vd.Name())
		tyPart := ""
		if vd.Type != nil {
			tyPart = ": " + e.text(file, vd.Type)
		}
		if vd.Initializer == nil {
			e.line(fmt.Sprintf("%s %s%s;", kw, name, tyPart))
			continue
		}
		// `const users = try Users` records the alias and reads the env field.
		if op := vibelangaot.TryOperandOf(vd.Initializer); op != nil && op.Kind == ast.KindIdentifier && e.prog.ServiceByName[op.Text()] != nil {
			e.serviceVars[name] = op.Text()
		}
		val := e.emitExpr(file, vd.Initializer)
		if strings.HasPrefix(name, "$match") && vd.Initializer.Kind == ast.KindIdentifier {
			e.matchSubj[name] = val
		}
		e.line(fmt.Sprintf("%s %s%s = %s;", kw, name, tyPart, val))
	}
}

func (e *bunEmitter) emitReturnStmt(file *ast.SourceFile, st *ast.Node) {
	expr := st.Expression()
	if expr == nil {
		e.line("return;")
		return
	}
	// `return try scoped(effect { ... })` inlines the scope into this function.
	if op := vibelangaot.TryOperandOf(expr); vibelangaot.IsNamedCall(op, "scoped") && len(op.Arguments()) == 1 {
		e.emitScopedBody(file, op.Arguments()[0])
		return
	}
	if obj := ast.SkipParentheses(expr); e.implSvc != nil && obj.Kind == ast.KindObjectLiteralExpression {
		e.line(fmt.Sprintf("return %s;", e.implObject(file, e.implSvc.Name, obj, false)))
		return
	}
	e.line(fmt.Sprintf("return %s;", e.emitExpr(file, expr)))
}

// emitScopedBody lowers the body of `scoped(effect { ... })`. Leading
// `const r = try acquireRelease(sync(..), r => sync(..))` statements become a
// native try/finally with no Scope allocation. Any other finalizer shape runs
// through the $ScopeStack frame.
func (e *bunEmitter) emitScopedBody(file *ast.SourceFile, arg *ast.Node) {
	blk := ast.SkipParentheses(arg)
	if !vibelangaot.IsEffectBlock(blk) || blk.Body().Kind != ast.KindBlock {
		e.emitScopeFrame(func() { e.line(fmt.Sprintf("return %s;", e.emitRun(file, arg, true))) })
		return
	}
	stmts := blk.Body().AsBlock().Statements.Nodes
	inline, total := 0, 0
	for inline < len(stmts) && inlineAcquireRelease(stmts[inline]) != nil {
		inline++
	}
	hasNode(blk.Body(), func(n *ast.Node) bool {
		if vibelangaot.IsNamedCall(n, "acquireRelease") || vibelangaot.IsNamedCall(n, "ensuring") {
			total++
		}
		return false
	})
	if total != inline {
		e.emitScopeFrame(func() { e.emitStmts(file, blk.Body()) })
		return
	}
	var releases []string
	for _, st := range stmts[:inline] {
		vd := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].AsVariableDeclaration()
		op := inlineAcquireRelease(st)
		varName := e.text(file, vd.Name())
		e.line(fmt.Sprintf("const %s = %s;", varName, e.emitEffectArgInline(file, op.Arguments()[0])))
		releases = append(releases, e.buildReleaseStmt(file, op.Arguments()[1], varName))
	}
	if inline > 0 {
		e.line("try {")
		e.indent++
	}
	for _, st := range stmts[inline:] {
		e.emitEffectStmt(file, st)
	}
	if inline > 0 {
		e.indent--
		e.line("} finally {")
		// Reverse order finalization (Effect Scope LIFO guarantee).
		for i := len(releases) - 1; i >= 0; i-- {
			e.line("  " + releases[i])
		}
		e.line("}")
	}
}

// inlineAcquireRelease returns the acquireRelease call of
// `const r = try acquireRelease(sync(..) | succeed(..), r => sync(..))`, the
// shape whose release cannot fail and so needs no scope frame, else nil.
func inlineAcquireRelease(st *ast.Node) *ast.Node {
	if st.Kind != ast.KindVariableStatement {
		return nil
	}
	decls := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
	if len(decls) != 1 || decls[0].Initializer() == nil {
		return nil
	}
	op := vibelangaot.TryOperandOf(decls[0].Initializer())
	if !vibelangaot.IsNamedCall(op, "acquireRelease") || len(op.Arguments()) != 2 {
		return nil
	}
	acq, rel := ast.SkipParentheses(op.Arguments()[0]), ast.SkipParentheses(op.Arguments()[1])
	if !vibelangaot.IsNamedCall(acq, "sync") && !vibelangaot.IsNamedCall(acq, "succeed") {
		return nil
	}
	if rel.Kind != ast.KindArrowFunction || !vibelangaot.IsNamedCall(ast.SkipParentheses(rel.Body()), "sync") {
		return nil
	}
	return op
}

func (e *bunEmitter) emitEffectArgInline(file *ast.SourceFile, arg *ast.Node) string {
	arg = ast.SkipParentheses(arg)
	if vibelangaot.IsNamedCall(arg, "sync") && len(arg.Arguments()) == 1 {
		thunk := ast.SkipParentheses(arg.Arguments()[0])
		if thunk.Kind == ast.KindArrowFunction && thunk.Body() != nil && thunk.Body().Kind != ast.KindBlock {
			return e.emitExpr(file, thunk.Body())
		}
		return fmt.Sprintf("(%s)()", e.emitExpr(file, thunk))
	}
	if vibelangaot.IsNamedCall(arg, "succeed") && len(arg.Arguments()) == 1 {
		return e.emitExpr(file, arg.Arguments()[0])
	}
	return e.emitExpr(file, arg)
}

func (e *bunEmitter) buildReleaseStmt(file *ast.SourceFile, relFn *ast.Node, varName string) string {
	relFn = ast.SkipParentheses(relFn)
	paramName := varName
	if len(relFn.Parameters()) == 1 {
		paramName = e.text(file, relFn.Parameters()[0].Name())
	}
	inner := ast.SkipParentheses(ast.SkipParentheses(relFn.Body()).Arguments()[0])
	txt := fmt.Sprintf("(%s)();", e.text(file, inner))
	if inner.Kind == ast.KindArrowFunction && inner.Body() != nil {
		txt = e.text(file, inner.Body())
		if inner.Body().Kind != ast.KindBlock {
			txt += ";"
		}
	}
	if paramName != varName {
		txt = strings.ReplaceAll(txt, paramName+".", varName+".")
	}
	return txt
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
		initStr = e.text(file, fs.Initializer)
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
	e.line(fmt.Sprintf("for (%s of %s) {", e.text(file, fo.Initializer), e.emitExpr(file, fo.Expression)))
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
	e.line(fmt.Sprintf("await Promise.all((%s).map(async %s));", items, e.text(file, bodyFn)))
}
