package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-79: `defer` scoped finalizers in effect code.
//
// Every defer statement registers a finalizer on the enclosing Effect Scope via
// Effect.addFinalizer, running in strict LIFO order and uninterruptibly on
// normal return, typed failure, defect, or fiber interruption.

var (
	// EK7901: defer outside effect code (including class field initializers and static blocks).
	EK7901 = message(7901, errorCategory, "`defer` is only allowed inside `effect` code.")
	// EK7902: return, break, continue, or outer yield escaping a defer body.
	EK7902 = message(7902, errorCategory, "`{0}` cannot escape a `defer` finalizer body.")
	// EK7903: unhandled typed failure (E != never) inside a defer finalizer body.
	EK7903 = message(7903, errorCategory, "A `defer` finalizer cannot fail with typed error `{0}`; handle it with `catch`, `ignore`, or `orDie`.")
)

func init() {
	registerDiagnostic(EK7901)
	registerDiagnostic(EK7902)
	registerDiagnostic(EK7903)
	fileChecks = append(fileChecks, checkDeferStatements)
}

func deferInfoOf(node *ast.Node) *parser.DeferInfo {
	if node == nil || node.Kind != ast.KindBlock {
		return nil
	}
	defers := parser.VibeLangDeferStatements(ast.GetSourceFileOfNode(node))
	if len(defers) == 0 {
		return nil
	}
	return defers[node]
}

func isDeferBlock(node *ast.Node) bool {
	return deferInfoOf(node) != nil
}

func deferUserStatements(block *ast.Node, info *parser.DeferInfo) []*ast.Node {
	stmts := block.AsBlock().Statements.Nodes
	if info != nil && info.ExitBinding != nil && len(stmts) > 0 {
		return stmts[1:]
	}
	return stmts
}

// isDeferExitMarker reports whether call is the synthesized `$exit()` initializer
// of `defer (exit) { ... }`.
func isDeferExitMarker(call *ast.Node) bool {
	if call == nil || call.Parent == nil || call.Parent.Kind != ast.KindVariableDeclaration {
		return false
	}
	decl := call.Parent
	list := decl.Parent
	if list == nil || list.Parent == nil || list.Parent.Kind != ast.KindVariableStatement {
		return false
	}
	info := deferInfoOf(list.Parent.Parent)
	return info != nil && info.ExitBinding == decl
}

// deferExitType widens `$exit()` from Exit<void, unknown> to
// Exit.Exit<unknown, unknown>, matching Effect.addFinalizer.
func deferExitType(c *checker.Checker, t *checker.Type) *checker.Type {
	if t == nil {
		return t
	}
	unknown := c.GetUnknownType()
	var members []*checker.Type
	for _, member := range unionMembers(t) {
		if member.Flags()&checker.TypeFlagsObject == 0 || member.ObjectFlags()&checker.ObjectFlagsReference == 0 {
			return t
		}
		members = append(members, c.NewTypeReference(member.Target(), []*checker.Type{unknown, unknown}))
	}
	return c.GetUnionType(members)
}

// deferBodyFlow collects the Effect channels of a defer statement's user body.
func (a *analyzer) deferBodyFlow(block *ast.Node, info *parser.DeferInfo) *effectInfo {
	body := &effectInfo{}
	for _, stmt := range deferUserStatements(block, info) {
		body.add(a.flowOf(stmt))
	}
	return body
}

// deferFlow computes what registering a defer statement adds to the enclosing
// Effect: Scope plus every requirement of the finalizer body. Unhandled errors
// in the finalizer body are diagnosed by EK7903 rather than escaping into E.
func (a *analyzer) deferFlow(block *ast.Node) *effectInfo {
	info := deferInfoOf(block)
	body := a.deferBodyFlow(block, info)
	out := &effectInfo{effect: body.effect}
	if out.effect == nil {
		out.effect = a.programEffectInterface()
	}
	for i, req := range body.requirements {
		out.addRequirement(req, body.requirementSources[i])
	}
	if scope := a.programScope(); scope != nil {
		out.addRequirement(scope, block)
	}
	return out
}

// checkDeferStatements enforces EK7901, EK7902, and EK7903 on every VIP-79
// defer statement in file.
func checkDeferStatements(c *checker.Checker, file *ast.SourceFile) {
	if !isVibeLangFile(file) {
		return
	}
	defers := parser.VibeLangDeferStatements(file)
	if len(defers) == 0 {
		return
	}
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if info := defers[node]; info != nil {
			checkOneDeferStatement(c, file, node, info)
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

func checkOneDeferStatement(c *checker.Checker, file *ast.SourceFile, block *ast.Node, info *parser.DeferInfo) {
	if !inEffectCode(block) || asyncMaskBody(file, block) {
		reportAt(c, file, info.Keyword, EK7901)
		if info.ExitBinding != nil {
			cover(c, info.ExitBinding)
		}
		return
	}
	checkDeferEscapingControl(c, file, block, info)
	bodyFlow := analyzerFor(c).deferBodyFlow(block, info)
	if errs := c.GetUnionType(bodyFlow.errors); errs != nil && errs.Flags()&checker.TypeFlagsNever == 0 {
		reportAt(c, file, info.Keyword, EK7903, c.TypeToString(errs))
	}
}

func checkDeferEscapingControl(c *checker.Checker, file *ast.SourceFile, block *ast.Node, info *parser.DeferInfo) {
	forEachJumpLeaving(block, func(jump *ast.Node) {
		keyword := jumpKind(jump.Kind)
		reportAt(c, file, scanner.GetRangeOfTokenAtPosition(file, jump.Pos()), EK7902, keyword)
		cover(c, jump)
	})
	owner := effectCodeOwner(block)
	if owner == nil || !isProducer(owner) {
		return
	}
	var visitYield func(n *ast.Node) bool
	visitYield = func(n *ast.Node) bool {
		if isFunctionBoundary(n) {
			return false
		}
		if n.Kind == ast.KindYieldExpression {
			reportAt(c, file, scanner.GetRangeOfTokenAtPosition(file, n.Pos()), EK7902, "yield")
			cover(c, n)
		}
		return n.ForEachChild(visitYield)
	}
	for _, stmt := range deferUserStatements(block, info) {
		visitYield(stmt)
	}
}

func deferStmtsContainYield(stmts []*ast.Node) bool {
	for _, stmt := range stmts {
		if containsYield(stmt) {
			return true
		}
	}
	return false
}

// visitDeferBlock lowers a VIP-79 defer statement directly to
// `yield* Effect.addFinalizer(...)` with zero custom runtime wrapper.
func (tx *lowering) visitDeferBlock(node *ast.Node) *ast.Node {
	info := deferInfoOf(node)
	userStmts := deferUserStatements(node, info)
	savedInEffect, savedFrame := tx.inEffect, tx.frame
	tx.inEffect = true
	tx.frame = &frame{name: savedFrame.name}
	var lowered []*ast.Node
	for _, stmt := range userStmts {
		lowered = append(lowered, statementsOf(tx.Visitor().VisitNode(stmt))...)
	}
	tx.inEffect, tx.frame = savedInEffect, savedFrame

	f := tx.Factory()
	bodyEffect := tx.deferFinalizerEffect(node, info, lowered)
	var params []*ast.Node
	if info != nil && info.ExitBinding != nil {
		exitName := f.NewIdentifier(info.ExitBinding.Name().Text())
		params = []*ast.Node{f.NewParameterDeclaration(nil, nil, exitName, nil, nil, nil)}
	}
	finalizer := f.NewArrowFunction(nil, nil, f.NewNodeList(params), nil, nil, f.NewToken(ast.KindEqualsGreaterThanToken), bodyEffect)
	callee := f.NewPropertyAccessExpression(tx.effectName(), nil, f.NewIdentifier("addFinalizer"), ast.NodeFlagsNone)
	call := f.NewCallExpression(callee, nil, nil, f.NewNodeList([]*ast.Node{finalizer}), ast.NodeFlagsNone)
	stmt := f.NewExpressionStatement(f.NewYieldExpression(f.NewToken(ast.KindAsteriskToken), call))
	tx.EmitContext().SetOriginal(stmt, node)
	stmt.Loc = node.Loc
	return stmt
}

func (tx *lowering) deferFinalizerEffect(node *ast.Node, info *parser.DeferInfo, lowered []*ast.Node) *ast.Node {
	f := tx.Factory()
	if info != nil && info.ExprForm && info.ExitBinding == nil && !deferStmtsContainYield(lowered) {
		syncBlock := f.NewBlock(f.NewNodeList(lowered), false /*multiLine*/)
		thunk := f.NewArrowFunction(nil, nil, f.NewNodeList(nil), nil, nil, f.NewToken(ast.KindEqualsGreaterThanToken), syncBlock)
		syncCallee := f.NewPropertyAccessExpression(tx.effectName(), nil, f.NewIdentifier("sync"), ast.NodeFlagsNone)
		return f.NewCallExpression(syncCallee, nil, nil, f.NewNodeList([]*ast.Node{thunk}), ast.NodeFlagsNone)
	}
	genBlock := f.NewBlock(f.NewNodeList(lowered), true /*multiLine*/)
	genBlock.Loc = node.Loc
	generator := tx.generatorExpression(node, "", f.NewNodeList(nil), genBlock)
	tx.lexicalReceiver(generator)
	return tx.wrapGenerator("gen", node, generator)
}

// visitMaskOrDeferBlock lowers an interruption mask block (primitives.go) or
// a VIP-79 defer block; visitNode dispatches both from one case.
func (tx *lowering) visitMaskOrDeferBlock(node *ast.Node) *ast.Node {
	if word := maskWord(node); word != "" {
		return tx.visitMaskBlock(node, word)
	}
	return tx.visitDeferBlock(node)
}
