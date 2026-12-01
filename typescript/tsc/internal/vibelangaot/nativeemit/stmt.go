package nativeemit

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

func (e *nativeEmitter) emitStmt(file *ast.SourceFile, st *ast.Node) {
	if st == nil {
		return
	}
	switch {
	case st.Kind == ast.KindThrowStatement:
		e.emitFailC(file, st.Expression())
	case vibelangaot.IsProvideBlock(st):
		for _, inner := range st.AsBlock().Statements.Nodes[1:] {
			e.emitStmt(file, inner)
		}
	case vibelangaot.MaskBlockKind(st) != "":
		delta := 1
		if vibelangaot.MaskBlockKind(st) != "uninterruptible" {
			delta = -1
		}
		e.line(fmt.Sprintf("rt->uninterruptible += (%d);", delta))
		for _, inner := range st.AsBlock().Statements.Nodes[1:] {
			e.emitStmt(file, inner)
		}
		e.line(fmt.Sprintf("rt->uninterruptible -= (%d);", delta))
	case st.Kind == ast.KindVariableStatement:
		e.emitVarStmtC(file, st)
	case st.Kind == ast.KindReturnStatement:
		e.emitReturnStmtC(file, st)
	case st.Kind == ast.KindIfStatement:
		e.emitIfStmtC(file, st)
	case st.Kind == ast.KindForStatement:
		e.emitForStmtC(file, st)
	case st.Kind == ast.KindBlock:
		e.line("{")
		e.indent++
		for _, inner := range st.AsBlock().Statements.Nodes {
			e.emitStmt(file, inner)
		}
		e.indent--
		e.line("}")
	case st.Kind == ast.KindExpressionStatement:
		e.emitExprStmtC(file, st.Expression())
	case st.Kind == ast.KindWhileStatement:
		e.line(fmt.Sprintf("while (%s) {", e.pureExpr(file, st.Expression(), "a while condition")))
		e.emitLoopBody(file, st.AsWhileStatement().Statement)
	case st.Kind == ast.KindBreakStatement && st.Label() == nil:
		e.line("break;")
	case st.Kind == ast.KindContinueStatement && st.Label() == nil:
		e.line("continue;")
	case st.Kind == ast.KindEmptyStatement:
	default:
		e.refuse(file, st, "the native preview has no lowering for this statement; compile this program with --target=bun")
	}
}

// emitLoopBody writes body and closes the loop opened by the caller.
func (e *nativeEmitter) emitLoopBody(file *ast.SourceFile, body *ast.Node) {
	e.indent++
	e.emitStmt(file, body)
	e.indent--
	e.line("}")
}

// emitFailC raises the typed error expr. Every field value is evaluated into
// a temporary, in source order, before the failure flag or any field of the
// error slot is written, so a try inside a field cannot see a half-raised
// error.
func (e *nativeEmitter) emitFailC(file *ast.SourceFile, expr *ast.Node) {
	expr = ast.SkipParentheses(expr)
	var ed *vibelangaot.ErrorDecl
	var keys []string
	var vals []*ast.Node
	if expr.Kind == ast.KindNewExpression {
		ne := expr.AsNewExpression()
		ed = e.prog.ErrorByName[vibelangaot.CalleeBaseName(ne.Expression)]
		if ed != nil && ne.Arguments != nil && len(ne.Arguments.Nodes) == 1 && ne.Arguments.Nodes[0].Kind == ast.KindObjectLiteralExpression {
			for _, prop := range ne.Arguments.Nodes[0].AsObjectLiteralExpression().Properties.Nodes {
				if k, v := vibelangaot.ExtractObjPropKV(file, prop); k != "" {
					keys, vals = append(keys, k), append(vals, v)
				}
			}
		}
	}
	if ed == nil {
		e.refuse(file, expr, "the native preview throws only a declared error constructed with new")
	}
	temps := make([]string, len(vals))
	for i, v := range vals {
		temps[i] = e.fresh("ef")
		e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(e.inferExprTSType(file, v)), temps[i], e.emitExpr(file, v)))
	}
	e.line("rt->failed = 1;")
	if ed != nil {
		e.line(fmt.Sprintf("rt->err.tag = ERR_%s;", ed.Name))
		e.line(fmt.Sprintf("rt->err.u.err_%s.tag = ERR_%s;", ed.Name, ed.Name))
		for i, k := range keys {
			e.line(fmt.Sprintf("rt->err.u.err_%s.%s = %s;", ed.Name, k, temps[i]))
		}
	}
	z := cZeroFor(e.curRetTy)
	if z == "" {
		e.line("return;")
	} else {
		e.line(fmt.Sprintf("return %s;", z))
	}
}

func (e *nativeEmitter) emitVarStmtC(file *ast.SourceFile, st *ast.Node) {
	dl := st.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	for _, d := range dl.Declarations.Nodes {
		vd := d.AsVariableDeclaration()
		name := vibelangaot.SourceSlice(file, vd.Name())
		if vd.Initializer == nil {
			ty := "int64_t"
			if vd.Type != nil {
				ty = cTypeFor(vibelangaot.SourceSlice(file, vd.Type))
			}
			e.line(fmt.Sprintf("%s %s = 0;", ty, name))
			continue
		}
		if vibelangaot.IsTryExpr(vd.Initializer) {
			op := vibelangaot.TryOperandOf(vd.Initializer)
			if op != nil && op.Kind == ast.KindIdentifier {
				if _, isSvc := e.prog.ServiceByName[op.Text()]; isSvc {
					e.serviceVars[name] = op.Text()
					continue
				}
			}
		}
		tsTy := e.inferExprTSType(file, vd.Initializer)
		if vd.Type != nil {
			tsTy = vibelangaot.SourceSlice(file, vd.Type)
		}
		e.localTypes[name] = tsTy
		val := e.emitTypedValueC(file, vd.Initializer, tsTy)
		if initTy := e.inferExprTSType(file, vd.Initializer); tsTy == "number" && initTy == "double" {
			val = fmt.Sprintf("vibe_exact_i64(%s)", val)
		}
		e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(tsTy), name, val))
	}
}

func (e *nativeEmitter) emitReturnStmtC(file *ast.SourceFile, st *ast.Node) {
	if st.Expression() == nil {
		e.line("return;")
		return
	}
	if vibelangaot.IsTryExpr(st.Expression()) {
		op := vibelangaot.TryOperandOf(st.Expression())
		if vibelangaot.IsNamedCall(op, "scoped") && len(op.Arguments()) == 1 {
			e.emitZeroAllocScopedC(file, op.Arguments()[0])
			return
		}
	}
	val := e.emitTypedValueC(file, st.Expression(), e.curRetTy)
	e.line(fmt.Sprintf("return %s;", val))
}

func (e *nativeEmitter) emitZeroAllocScopedC(file *ast.SourceFile, arg *ast.Node) {
	blkFn := ast.SkipParentheses(arg)
	if blkFn == nil || blkFn.Body() == nil || blkFn.Body().Kind != ast.KindBlock {
		return
	}
	stmts := blkFn.Body().AsBlock().Statements.Nodes
	var releases []string
	var bodyStmts []*ast.Node
	for _, st := range stmts {
		if rel, ok := e.tryLowerAcquireReleaseC(file, st); ok {
			releases = append(releases, rel)
			continue
		}
		bodyStmts = append(bodyStmts, st)
	}
	retVar := e.fresh("scoped_ret")
	e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(e.curRetTy), retVar, cZeroFor(e.curRetTy)))
	for _, st := range bodyStmts {
		if st.Kind == ast.KindReturnStatement && st.Expression() != nil {
			e.line(fmt.Sprintf("%s = %s;", retVar, e.emitTypedValueC(file, st.Expression(), e.curRetTy)))
			continue
		}
		e.emitStmt(file, st)
	}
	for i := len(releases) - 1; i >= 0; i-- {
		e.line(releases[i])
	}
	e.line(fmt.Sprintf("return %s;", retVar))
}

func (e *nativeEmitter) tryLowerAcquireReleaseC(file *ast.SourceFile, st *ast.Node) (string, bool) {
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
	acq := ast.SkipParentheses(op.Arguments()[0])
	e.emitAcquireObjC(file, varName, acq)
	rel := e.buildReleaseC(file, op.Arguments()[1], varName)
	return rel, true
}

func (e *nativeEmitter) emitAcquireObjC(file *ast.SourceFile, varName string, acq *ast.Node) {
	if vibelangaot.IsNamedCall(acq, "sync") && len(acq.Arguments()) == 1 {
		thunk := ast.SkipParentheses(acq.Arguments()[0])
		if thunk.Kind == ast.KindArrowFunction && thunk.Body() != nil {
			body := ast.SkipParentheses(thunk.Body())
			if body.Kind == ast.KindObjectLiteralExpression {
				e.line(fmt.Sprintf("VibeAcquired %s = {0};", varName))
				e.localTypes[varName] = "VibeAcquired"
				for _, prop := range body.AsObjectLiteralExpression().Properties.Nodes {
					k, v := vibelangaot.ExtractObjPropKV(file, prop)
					if k != "handle" && k != "active" {
						e.refuse(file, prop, "the native preview acquires only a { handle, active } object literal")
						continue
					}
					e.line(fmt.Sprintf("%s.%s = %s;", varName, k, e.emitExpr(file, v)))
				}
				return
			}
			if body.Kind == ast.KindNewExpression {
				ne := body.AsNewExpression()
				ty := vibelangaot.CalleeBaseName(ne.Expression)
				e.localTypes[varName] = ty
				e.line(fmt.Sprintf("%s %s = %s;", ty, varName, e.emitNewStructC(file, ne)))
				return
			}
		}
	}
	e.line(fmt.Sprintf("int64_t %s = %s;", varName, e.emitExpr(file, acq)))
}

// buildReleaseC returns the C statements of the release function relFn,
// sync(() => …) over the acquired value varName, emitted like any other
// statements and bound to the release function's parameter.
func (e *nativeEmitter) buildReleaseC(file *ast.SourceFile, relFn *ast.Node, varName string) string {
	relFn = ast.SkipParentheses(relFn)
	if relFn.Kind != ast.KindArrowFunction || relFn.Body() == nil || len(relFn.Parameters()) > 1 {
		return e.refuse(file, relFn, "the native preview releases only with an arrow function over sync")
	}
	body := ast.SkipParentheses(relFn.Body())
	if !vibelangaot.IsNamedCall(body, "sync") || len(body.Arguments()) != 1 {
		return e.refuse(file, relFn, "the native preview releases only with an arrow function over sync")
	}
	inner := ast.SkipParentheses(body.Arguments()[0])
	if inner.Kind != ast.KindArrowFunction || inner.Body() == nil {
		return e.refuse(file, relFn, "the native preview releases only with an arrow function over sync")
	}
	return e.capture(func() {
		e.line("{")
		e.indent++
		if params := relFn.Parameters(); len(params) == 1 {
			name := params[0].AsParameterDeclaration().Name()
			ty := e.localTypes[varName]
			if ty == "" {
				ty = "number"
			}
			if name.Kind != ast.KindIdentifier {
				e.refuse(file, name, "the native preview binds a release parameter only to a name")
			} else if name.Text() != varName {
				e.localTypes[name.Text()] = ty
				e.line(fmt.Sprintf("%s %s = %s;", cTypeFor(ty), name.Text(), varName))
			}
		}
		if inner.Body().Kind == ast.KindBlock {
			for _, st := range inner.Body().AsBlock().Statements.Nodes {
				e.emitStmt(file, st)
			}
		} else {
			e.emitExprStmtC(file, inner.Body())
		}
		e.indent--
		e.line("}")
	})
}

// capture returns the lines fn writes instead of writing them.
func (e *nativeEmitter) capture(fn func()) string {
	saved := e.buf.String()
	e.buf.Reset()
	fn()
	out := strings.TrimSuffix(e.buf.String(), "\n")
	e.buf.Reset()
	e.buf.WriteString(saved)
	return out
}

func (e *nativeEmitter) emitIfStmtC(file *ast.SourceFile, st *ast.Node) {
	ifs := st.AsIfStatement()
	e.line(fmt.Sprintf("if (%s) {", e.emitExpr(file, ifs.Expression)))
	e.indent++
	e.emitStmt(file, ifs.ThenStatement)
	e.indent--
	if ifs.ElseStatement != nil {
		e.line("} else {")
		e.indent++
		e.emitStmt(file, ifs.ElseStatement)
		e.indent--
	}
	e.line("}")
}

func (e *nativeEmitter) emitForStmtC(file *ast.SourceFile, st *ast.Node) {
	fs := st.AsForStatement()
	initStr := ""
	if fs.Initializer != nil {
		if fs.Initializer.Kind == ast.KindVariableDeclarationList {
			decls := fs.Initializer.AsVariableDeclarationList().Declarations.Nodes
			d := decls[0].AsVariableDeclaration()
			if len(decls) != 1 || d.Initializer == nil || d.Name().Kind != ast.KindIdentifier || e.inferExprTSType(file, d.Initializer) != "number" {
				e.refuse(file, fs.Initializer, "the native preview lowers only a for loop that declares one integer counter")
			} else {
				name := vibelangaot.SourceSlice(file, d.Name())
				initStr = fmt.Sprintf("int64_t %s = %s", name, e.pureExpr(file, d.Initializer, "a for initializer"))
				e.localTypes[name] = "number"
			}
		} else {
			initStr = e.pureExpr(file, fs.Initializer, "a for initializer")
		}
	}
	condStr := ""
	if fs.Condition != nil {
		condStr = e.pureExpr(file, fs.Condition, "a for condition")
	}
	incStr := ""
	if fs.Incrementor != nil {
		incStr = e.pureExpr(file, fs.Incrementor, "a for incrementor")
	}
	e.line(fmt.Sprintf("for (%s; %s; %s) {", initStr, condStr, incStr))
	e.emitLoopBody(file, fs.Statement)
}

func (e *nativeEmitter) emitExprStmtC(file *ast.SourceFile, expr *ast.Node) {
	s := e.emitExpr(file, expr)
	if s != "" && !strings.HasPrefix(s, "v_") {
		e.line(s + ";")
	}
}

func (e *nativeEmitter) emitTypedValueC(file *ast.SourceFile, expr *ast.Node, targetTS string) string {
	expr = ast.SkipParentheses(expr)
	if expr.Kind == ast.KindObjectLiteralExpression && targetTS != "" {
		if _, ok := e.structTypes[targetTS]; ok {
			var inits []string
			for _, prop := range expr.AsObjectLiteralExpression().Properties.Nodes {
				k, v := vibelangaot.ExtractObjPropKV(file, prop)
				if k != "" {
					inits = append(inits, fmt.Sprintf(".%s = %s", k, e.emitExpr(file, v)))
				}
			}
			return fmt.Sprintf("(%s){ %s }", targetTS, strings.Join(inits, ", "))
		}
	}
	return e.emitExpr(file, expr)
}

func (e *nativeEmitter) emitNewStructC(file *ast.SourceFile, ne *ast.NewExpression) string {
	ty := vibelangaot.CalleeBaseName(ne.Expression)
	fields := e.structTypes[ty]
	var inits []string
	if ne.Arguments != nil {
		for i, a := range ne.Arguments.Nodes {
			if i < len(fields) {
				inits = append(inits, fmt.Sprintf(".%s = %s", fields[i].Name, e.emitExpr(file, a)))
			}
		}
	}
	return fmt.Sprintf("(%s){ %s }", ty, strings.Join(inits, ", "))
}
