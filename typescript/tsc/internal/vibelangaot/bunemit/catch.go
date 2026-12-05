package bunemit

import (
	"fmt"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// emitCatchExpr lowers `left catch handler`. The handler runs only for a
// typed failure: errTag > 0 holds exactly when every recorded reason is a
// Fail, so a defect or an interrupt passes through untouched. The handler
// reads the error from values captured before it runs, so a nested failure
// cannot clobber them (Theorem 1A). With propagate, whatever failure is left
// returns from the enclosing function.
func (e *bunEmitter) emitCatchExpr(file *ast.SourceFile, left, handler *ast.Node, propagate bool) string {
	resVar := e.fresh("c")
	// Declared without a type: the handler's value may differ in type from the effect's.
	left = ast.SkipParentheses(left)
	value := e.emitRun(file, left, false)
	e.line(fmt.Sprintf("let %s;", resVar))
	e.line(fmt.Sprintf("%s = %s;", resVar, value))
	e.line("if ($rt.failed !== 0 && $rt.errTag > 0) {")
	e.indent++
	e.emitCatchHandler(file, handler, resVar)
	e.indent--
	e.line("}")
	if propagate {
		e.failCheck()
	}
	return resVar
}

// emitCatchHandler lowers the handler into resVar.
func (e *bunEmitter) emitCatchHandler(file *ast.SourceFile, handler *ast.Node, resVar string) {
	if handler == nil || handler.Body() == nil {
		e.line("$rt.clear();")
		return
	}
	var param *ast.Node
	if len(handler.Parameters()) > 0 {
		param = handler.Parameters()[0].Name()
	}
	body := ast.SkipParentheses(handler.Body())
	// A match IIFE on the caught error becomes a flat tag-test chain with no
	// closure and no boxed error.
	if ast.IsCallExpression(body) && len(body.Arguments()) == 0 && param != nil && param.Kind == ast.KindIdentifier {
		fn := ast.SkipParentheses(body.Expression())
		if fn.Kind == ast.KindArrowFunction && fn.Body() != nil && fn.Body().Kind == ast.KindBlock && e.emitInlineErrorMatch(file, fn.Body(), param.Text(), resVar) {
			return
		}
	}
	if param != nil && (param.Kind != ast.KindIdentifier || refersTo(body, param.Text())) {
		e.line(fmt.Sprintf("const %s = $rt.error();", e.text(file, param)))
	}
	e.line("$rt.clear();")
	if body.Kind == ast.KindBlock {
		e.line(fmt.Sprintf("%s = %s;", resVar, e.iife(func(s *bunEmitter) { s.emitStmts(file, body) })))
		return
	}
	if e.effectFnCall(body) != nil {
		e.line(fmt.Sprintf("%s = %s;", resVar, e.emitRun(file, body, false)))
		return
	}
	e.line(fmt.Sprintf("%s = %s;", resVar, e.emitExpr(file, body)))
}

// refersTo reports whether n holds an identifier spelled name.
func refersTo(n *ast.Node, name string) bool {
	return hasNode(n, func(c *ast.Node) bool { return c.Kind == ast.KindIdentifier && c.Text() == name })
}

// errorArm is one `when E: value` arm of a match over a caught error.
type errorArm struct {
	errName string
	value   *ast.Node
}

// errorMatchArms returns the arms of a match IIFE block when every arm is a
// single-value arm on a declared error. A default or guarded arm returns nil.
func (e *bunEmitter) errorMatchArms(block *ast.Node) []errorArm {
	var arms []errorArm
	blocks := 0
	for _, st := range block.AsBlock().Statements.Nodes {
		if st.Kind != ast.KindBlock {
			continue
		}
		blocks++
		if len(st.AsBlock().Statements.Nodes) == 0 || st.AsBlock().Statements.Nodes[0].Kind != ast.KindIfStatement {
			continue
		}
		ifs := st.AsBlock().Statements.Nodes[0].AsIfStatement()
		matched := vibelangaot.MatchErrorTarget(ifs.Expression)
		if e.prog.ErrorByName[matched] == nil || ifs.ThenStatement.Kind != ast.KindBlock {
			continue
		}
		for _, armStmt := range ifs.ThenStatement.AsBlock().Statements.Nodes {
			inner := []*ast.Node{armStmt}
			if armStmt.Kind == ast.KindBlock {
				inner = armStmt.AsBlock().Statements.Nodes
			}
			for _, ret := range inner {
				if ret.Kind == ast.KindReturnStatement && ret.Expression() != nil {
					arms = append(arms, errorArm{errName: matched, value: ret.Expression()})
				}
			}
		}
	}
	if len(arms) != blocks {
		return nil
	}
	return arms
}

// emitInlineErrorMatch lowers a match over the caught error to one tag test
// per arm and reports whether it did. An arm clears the failure only after it
// captured what it reads. A tag no arm names leaves the failure in the slot.
func (e *bunEmitter) emitInlineErrorMatch(file *ast.SourceFile, block *ast.Node, errVar, resVar string) bool {
	arms := e.errorMatchArms(block)
	if len(arms) == 0 {
		return false
	}
	for i, a := range arms {
		kw := "if"
		if i > 0 {
			kw = "} else if"
		}
		e.line(fmt.Sprintf("%s ($rt.errTag === $ERR_%s) {", kw, a.errName))
		e.indent++
		fields := e.captureErrorFields(a.value, errVar, e.prog.ErrorByName[a.errName])
		if fields == nil && refersTo(a.value, errVar) {
			e.line(fmt.Sprintf("const %s = $rt.error();", errVar))
		}
		e.line("$rt.clear();")
		e.line(fmt.Sprintf("%s = %s;", resVar, e.emitExpr(file, a.value)))
		for _, use := range fields {
			delete(e.subst, use)
		}
		e.indent--
	}
	e.line("}")
	return true
}

// captureErrorFields copies each unboxed register that value reads as
// `errVar.field` into a local, and maps those property-access nodes to the
// locals. It returns the mapped nodes, or nil when value uses errVar any
// other way and so needs the boxed error.
func (e *bunEmitter) captureErrorFields(value *ast.Node, errVar string, ed *vibelangaot.ErrorDecl) []*ast.Node {
	known := map[string]bool{}
	for _, f := range ed.Fields {
		known[f.Name] = true
	}
	var uses []*ast.Node
	boxed := false
	hasNode(value, func(n *ast.Node) bool {
		if n.Kind != ast.KindIdentifier || n.Text() != errVar {
			return false
		}
		p := n.Parent
		switch {
		case p != nil && ast.IsPropertyAccessExpression(p) && p.Expression() == n && known[p.Name().Text()]:
			uses = append(uses, p)
		case p != nil && ast.IsPropertyAccessExpression(p) && p.Name() == n:
			// `x.e` names a property, not the error.
		default:
			boxed = true
		}
		return false
	})
	if boxed || len(uses) == 0 {
		return nil
	}
	locals := map[string]string{}
	for _, use := range uses {
		field := use.Name().Text()
		if locals[field] == "" {
			locals[field] = e.fresh("e")
			e.line(fmt.Sprintf("const %s = $rt.err_%s_%s;", locals[field], ed.Name, field))
		}
		e.subst[use] = locals[field]
	}
	return uses
}
