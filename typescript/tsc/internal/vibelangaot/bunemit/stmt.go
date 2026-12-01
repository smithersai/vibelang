package bunemit

import (
	"cmp"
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
	case st.Kind == ast.KindWhileStatement:
		e.emitLoop(file, "", st.AsWhileStatement().Expression, nil, st.AsWhileStatement().Statement)
	case st.Kind == ast.KindForOfStatement:
		e.emitForOfStmt(file, st)
	case forConcurrentCall(st) != nil:
		e.emitForConcurrent(file, forConcurrentCall(st))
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
// register fields when failing with `new KnownError({ ... })`, with no heap
// allocation on the throw path. Every field value is computed before the
// first register is written, and the failure is published last. Any other
// argument shape evaluates the error once and fails with the boxed value.
func (e *bunEmitter) emitZeroAllocFail(file *ast.SourceFile, expr *ast.Node) {
	expr = ast.SkipParentheses(expr)
	ed, props := e.unboxedFail(file, expr)
	if ed == nil {
		e.line(fmt.Sprintf("$rt.fail(%s);", e.emitExpr(file, expr)))
		return
	}
	keys, values, calls := make([]string, len(props)), make([]*ast.Node, len(props)), false
	for i, prop := range props {
		keys[i], values[i] = vibelangaot.ExtractObjPropKV(file, prop)
		calls = calls || hasNode(values[i], func(n *ast.Node) bool { return ast.IsCallExpression(n) || n.Kind == ast.KindNewExpression })
	}
	stores := make([]string, 0, len(props))
	for i, val := range e.emitSeq(file, values) {
		// A value that calls out could itself fail and catch the same error
		// type, or change what another field reads, so every computed value
		// is taken in source order before the first register is written.
		if calls && !isLiteral(values[i]) && !strings.HasPrefix(val, "$hold_") {
			tmp := e.fresh("f")
			e.line(fmt.Sprintf("const %s = %s;", tmp, val))
			val = tmp
		}
		stores = append(stores, fmt.Sprintf("$rt.err_%s_%s = %s;", ed.Name, keys[i], val))
	}
	for _, store := range stores {
		e.line(store)
	}
	e.line("$rt.errObj = $NO_ERROR;")
	e.line(fmt.Sprintf("$rt.errTag = $ERR_%s;", ed.Name))
	e.line("$rt.failed = 1;")
}

// unboxedFail returns the declared error and the field initializers of
// `new E({ field: value, ... })` when the literal names every field of E
// exactly once. Any other argument, such as a variable, returns nil.
func (e *bunEmitter) unboxedFail(file *ast.SourceFile, expr *ast.Node) (*vibelangaot.ErrorDecl, []*ast.Node) {
	if expr == nil || expr.Kind != ast.KindNewExpression {
		return nil, nil
	}
	ne := expr.AsNewExpression()
	ed := e.prog.ErrorByName[vibelangaot.CalleeBaseName(ne.Expression)]
	if ed == nil {
		return nil, nil
	}
	var props []*ast.Node
	if ne.Arguments != nil && len(ne.Arguments.Nodes) == 1 && ne.Arguments.Nodes[0].Kind == ast.KindObjectLiteralExpression {
		props = ne.Arguments.Nodes[0].AsObjectLiteralExpression().Properties.Nodes
	} else if ne.Arguments != nil && len(ne.Arguments.Nodes) != 0 {
		return nil, nil
	}
	seen := map[string]bool{}
	for _, prop := range props {
		k, v := vibelangaot.ExtractObjPropKV(file, prop)
		if k == "" || v == nil || seen[k] {
			return nil, nil
		}
		seen[k] = true
	}
	for _, f := range ed.Fields {
		if !seen[f.Name] {
			return nil, nil
		}
	}
	if len(seen) != len(ed.Fields) {
		return nil, nil
	}
	return ed, props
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
		e.line(fmt.Sprintf("return %s;", e.curZero))
		return
	}
	if obj := ast.SkipParentheses(expr); e.implSvc != nil && obj.Kind == ast.KindObjectLiteralExpression {
		e.line(fmt.Sprintf("return %s;", e.implObject(file, e.implSvc.Name, obj, false)))
		return
	}
	e.line(fmt.Sprintf("return %s;", e.emitExpr(file, expr)))
}

// emitScopedBody lowers the body of `scoped(effect { ... })` inside a
// $ScopeStack frame: each release is registered right after its acquire, so
// a later acquire that fails still releases the earlier ones in LIFO order.
// One shape skips the frame: see fastScope.
func (e *bunEmitter) emitScopedBody(file *ast.SourceFile, arg *ast.Node) {
	blk := ast.SkipParentheses(arg)
	if !vibelangaot.IsEffectBlock(blk) || blk.Body().Kind != ast.KindBlock {
		e.emitScopeFrame(func() { e.line(fmt.Sprintf("return %s;", e.emitRun(file, arg, true))) })
		return
	}
	if !e.fastScope(file, blk.Body().AsBlock().Statements.Nodes) {
		e.emitScopeFrame(func() { e.emitStmts(file, blk.Body()) })
	}
}

// fastScope lowers a scope to a native try/finally with no Scope allocation,
// and reports whether it did. The shape it accepts is exactly one finalizer in
// the whole body, registered by a leading
// `const r = try acquireRelease(sync(..) | succeed(..), r => sync(..))`, and
// a remaining body that runs no effect. Nothing else can then register a
// finalizer, fail the acquire after a resource exists, or suspend, so the
// finally block is equivalent to the frame on every exit.
func (e *bunEmitter) fastScope(file *ast.SourceFile, stmts []*ast.Node) bool {
	if len(stmts) == 0 || inlineAcquireRelease(stmts[0]) == nil {
		return false
	}
	for _, st := range stmts[1:] {
		if hasNode(st, func(n *ast.Node) bool {
			return runsEffect(n) || e.concForm(n, false) != "" || forConcurrentCall(n) != nil
		}) {
			return false
		}
	}
	op := inlineAcquireRelease(stmts[0])
	vd := stmts[0].AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].AsVariableDeclaration()
	rel := ast.SkipParentheses(op.Arguments()[1])
	if vd.Name().Kind != ast.KindIdentifier || len(rel.Parameters()) > 1 {
		return false
	}
	varName := e.text(file, vd.Name())
	e.line(fmt.Sprintf("const %s = %s;", varName, e.emitEffectArgInline(file, op.Arguments()[0])))
	e.line("try {")
	e.indent++
	for _, st := range stmts[1:] {
		e.emitEffectStmt(file, st)
	}
	e.indent--
	e.line("} finally {")
	e.indent++
	// The release parameter is bound lexically to the resource.
	if ps := rel.Parameters(); len(ps) == 1 && e.text(file, ps[0].Name()) != varName {
		e.line(fmt.Sprintf("const %s = %s;", e.text(file, ps[0].Name()), varName))
	}
	inner := ast.SkipParentheses(ast.SkipParentheses(rel.Body()).Arguments()[0])
	switch {
	case inner.Kind == ast.KindArrowFunction && inner.Body() != nil && inner.Body().Kind == ast.KindBlock:
		e.line(e.text(file, inner.Body()))
	case inner.Kind == ast.KindArrowFunction && inner.Body() != nil:
		e.line(e.text(file, inner.Body()) + ";")
	default:
		e.line(fmt.Sprintf("(%s)();", e.text(file, inner)))
	}
	e.indent--
	e.line("}")
	return true
}

// inlineAcquireRelease returns the acquireRelease call of
// `const r = try acquireRelease(sync(..) | succeed(..), r => sync(..))`, the
// shape whose acquire and release cannot fail with a typed error, else nil.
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
	if !vibelangaot.IsNamedCall(acq, "sync") && !vibelangaot.IsNamedCall(acq, "succeed") || len(acq.Arguments()) != 1 {
		return nil
	}
	if rel.Kind != ast.KindArrowFunction || !vibelangaot.IsNamedCall(ast.SkipParentheses(rel.Body()), "sync") || len(ast.SkipParentheses(rel.Body()).Arguments()) != 1 {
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
	e.emitLoop(file, "for ("+e.text(file, fs.Initializer)+"; ", fs.Condition, fs.Incrementor, fs.Statement)
}

// emitLoop writes a `for` loop, or a `while` loop when head is empty. A
// condition or incrementor that needs prerequisite statements, such as the
// failure check of a `try`, runs inside the loop on every iteration, never
// once above it.
func (e *bunEmitter) emitLoop(file *ast.SourceFile, head string, cond, inc, body *ast.Node) {
	c, i := e.sub(), e.sub()
	i.indent++
	condStr, incStr := c.emitExpr(file, cond), i.emitExpr(file, inc)
	switch {
	case c.buf.Len() == 0 && i.buf.Len() == 0 && head == "":
		e.line(fmt.Sprintf("while (%s) {", condStr))
	case c.buf.Len() == 0 && i.buf.Len() == 0:
		e.line(fmt.Sprintf("%s%s; %s) {", head, condStr, incStr))
	case i.buf.Len() == 0:
		e.line(strings.TrimSuffix(cmp.Or(head, "for (; ")+"; "+incStr, " ") + ") {")
	default:
		// The incrementor runs before every iteration but the first.
		first := e.fresh("first")
		e.line(fmt.Sprintf("let %s = true;", first))
		e.line(cmp.Or(head, "for (; ") + ";) {")
		e.line(fmt.Sprintf("  if (!%s) {", first))
		e.buf.WriteString(i.buf.String())
		e.line(fmt.Sprintf("    %s;", incStr))
		e.line("  }")
		e.line(fmt.Sprintf("  %s = false;", first))
	}
	if c.buf.Len() != 0 || i.buf.Len() != 0 {
		e.buf.WriteString(c.buf.String())
		if cond != nil {
			e.line(fmt.Sprintf("  if (!(%s)) break;", condStr))
		}
	}
	e.indent++
	e.emitEffectStmt(file, body)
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
	val := e.emitExpr(file, expr)
	if val != "" {
		e.line(val + ";")
	}
}
