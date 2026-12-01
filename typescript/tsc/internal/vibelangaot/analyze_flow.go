package vibelangaot

import (
	"fmt"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

func (p *Program) scanBodies() {
	for _, f := range p.SourceFiles {
		if f != nil {
			p.scanProvideBindings(f.AsNode())
		}
	}
	for _, fn := range p.EffectFns {
		p.scanEffectFn(fn, fn.Node.Body())
	}
}

func (p *Program) scanEffectFn(fn *EffectFn, body *ast.Node) {
	var walk func(*ast.Node, bool, map[string]bool)
	walk = func(n *ast.Node, caught bool, provided map[string]bool) {
		if n == nil || n != body && IsMarkedEffect(n) && !IsEffectBlock(n) {
			return
		}
		if IsProvideBlock(n) {
			provided = p.extractProvideServices(n, provided)
		}
		if left, handler := CatchExprParts(n); left != nil {
			fn.UsesRT = true
			p.recordRun(fn, left, true, provided)
			walk(left, true, provided)
			walk(handler.Body(), caught, provided)
			return
		}
		p.recordNodeEffects(fn, n, caught)
		if op := TryOperandOf(n); op != nil {
			p.recordRun(fn, op, caught, provided)
		}
		n.ForEachChild(func(child *ast.Node) bool { walk(child, caught, provided); return false })
	}
	walk(body, false, nil)
}

func (p *Program) recordNodeEffects(fn *EffectFn, n *ast.Node, caught bool) {
	switch {
	case n.Kind == ast.KindThrowStatement || IsNamedCall(n, "fail"):
		fn.UsesRT, fn.CanFail = true, fn.CanFail || !caught
	case IsNamedCall(n, "scoped") || IsNamedCall(n, "acquireRelease") || IsNamedCall(n, "ensuring") || IsNamedCall(n, "onExit"):
		fn.UsesScope = true
		p.UsesScopes = true
	case n.Kind == ast.KindAwaitExpression || IsNamedCall(n, "sleep") || IsNamedCall(n, "promise") || IsNamedCall(n, "tryPromise") || IsNamedCall(n, "timeout"):
		fn.CanSuspend = true
	case IsIntrinsicCall(n, "$join") || IsIntrinsicCall(n, "$forConcurrent") ||
		IsIntrinsicCall(n, "$forkDetach") || IsIntrinsicCall(n, "$forkScoped") ||
		IsIntrinsicCall(n, "$forkIn") || IsNamedCall(n, "fork") || TryOpKind(n) != "":
		fn.CanSuspend = true
		p.UsesConcurrency = true
	}
}

func (p *Program) recordRun(fn *EffectFn, op *ast.Node, caught bool, provided map[string]bool) {
	if op == nil {
		return
	}
	op = ast.SkipParentheses(op)
	if op.Kind == ast.KindConditionalExpression {
		cond := op.AsConditionalExpression()
		p.recordRun(fn, cond.WhenTrue, caught, provided)
		p.recordRun(fn, cond.WhenFalse, caught, provided)
		return
	}
	if ast.IsIdentifier(op) {
		name := op.Text()
		if p.ServiceByName[name] != nil {
			if !provided[name] && !slices.Contains(fn.RequiredServices, name) {
				fn.NeedsEnv = true
				fn.RequiredServices = append(fn.RequiredServices, name)
			}
			return
		}
		if decl := lexicalBinding(op); decl != nil && ast.IsVariableDeclaration(decl) && ast.IsVarConst(decl) {
			if init := decl.Initializer(); init != nil {
				init = ast.SkipParentheses(init)
				if IsEffectBlock(init) || ast.IsCallExpression(init) {
					op = init
				}
			}
		}
	}
	if IsEffectBlock(op) {
		if !ast.IsNodeDescendantOf(op, fn.Node) {
			fn.CanSuspend, fn.CanFail, fn.UsesRT = true, fn.CanFail || !caught, true
		}
		return
	}
	if ast.IsCallExpression(op) {
		target := ast.SkipParentheses(op.Expression())
		if callee := p.EffectFnByName[CalleeBaseName(target)]; callee != nil {
			if !slices.Contains(fn.Callees, callee.Name) {
				fn.Callees = append(fn.Callees, callee.Name)
			}
			fn.addCall(callee, caught)
			return
		}
		if ast.IsPropertyAccessExpression(target) {
			if sig := p.serviceMethod(target); sig != nil {
				fn.addCall(&sig.flow, caught)
				return
			}
		}
		if name := strings.TrimPrefix(QualifiedCallee(target), "Effect."); isEffectBuiltinName(name) && IsNamedCall(op, name) {
			if (name == "scoped" || name == "acquireRelease" || name == "ensuring" || name == "onExit") && len(op.Arguments()) != 0 {
				p.recordRun(fn, op.Arguments()[0], caught, provided)
			}
			return
		}
	}
	// An indirect Effect may suspend or fail even when its concrete value is unknown.
	fn.CanSuspend, fn.CanFail, fn.UsesRT = true, fn.CanFail || !caught, true
}

func (fn *EffectFn) addCall(callee *EffectFn, caught bool) {
	if fn.calls == nil {
		fn.calls = map[*EffectFn]bool{}
	}
	fn.calls[callee] = fn.calls[callee] || !caught
}

func (p *Program) serviceMethod(target *ast.Node) *MethodSig {
	recv := ast.SkipParentheses(target.Expression())
	if ast.IsIdentifier(recv) && !IsTryExpr(recv) {
		if decl := lexicalBinding(recv); decl != nil && ast.IsVariableDeclaration(decl) && decl.Initializer() != nil {
			recv = ast.SkipParentheses(decl.Initializer())
		}
	}
	if svc := TryOperandOf(recv); svc != nil && ast.IsIdentifier(svc) {
		return FindMethodSig(p.ServiceByName[svc.Text()], target.Name().Text())
	}
	return nil
}

func (p *Program) extractProvideServices(block *ast.Node, outer map[string]bool) map[string]bool {
	next := make(map[string]bool, len(outer)+2)
	for k, v := range outer {
		next[k] = v
	}
	if len(block.AsBlock().Statements.Nodes) == 0 {
		return next
	}
	layerExpr := block.AsBlock().Statements.Nodes[0].Expression()
	p.collectProviderExpr(layerExpr, next)
	return next
}

func (p *Program) collectProviderExpr(expr *ast.Node, dst map[string]bool) {
	if expr == nil {
		return
	}
	expr = ast.SkipParentheses(expr)
	switch {
	case expr.Kind == ast.KindArrayLiteralExpression:
		for _, el := range expr.AsArrayLiteralExpression().Elements.Nodes {
			p.collectProviderExpr(el, dst)
		}
	case IsIntrinsicCall(expr, "$provideService") && len(expr.Arguments()) == 3 &&
		ast.IsIdentifier(expr.Arguments()[0]):
		svc := expr.Arguments()[0].Text()
		dst[svc] = true
		if _, exists := p.ServiceImpls[svc]; !exists {
			p.ServiceImpls[svc] = &ServiceImpl{ServiceName: svc, ImplExpr: expr.Arguments()[2]}
		}
	case expr.Kind == ast.KindIdentifier:
		for _, svc := range p.LayerAliases[expr.Text()] {
			dst[svc] = true
		}
	}
}

func (p *Program) scanProvideBindings(node *ast.Node) {
	if node == nil || ast.IsTypeNode(node) {
		return
	}
	if IsProvideBlock(node) {
		p.extractProvideServices(node, nil)
	}
	if IsIntrinsicCall(node, "$provideService") && len(node.Arguments()) == 3 && ast.IsIdentifier(node.Arguments()[0]) {
		p.scanServiceImpl(p.ServiceByName[node.Arguments()[0].Text()], node.Arguments()[2])
	} else if ast.IsCallExpression(node) && len(node.Arguments()) == 2 && ast.IsIdentifier(node.Arguments()[0]) {
		switch QualifiedCallee(node.Expression()) {
		case "Layer.succeed", "Layer.effect", "Layer.scoped":
			p.scanServiceImpl(p.ServiceByName[node.Arguments()[0].Text()], node.Arguments()[1])
		}
	}
	node.ForEachChild(func(child *ast.Node) bool {
		p.scanProvideBindings(child)
		return false
	})
}

// propagateCallGraph computes a fixed point over function and service calls.
func (p *Program) propagateCallGraph() {
	funcs := slices.Clone(p.EffectFns)
	for _, svc := range p.Services {
		for i := range svc.Methods {
			sig := &svc.Methods[i]
			sig.flow.CanFail = sig.flow.CanFail || sig.CanFail
			if sig.flow.Node == nil && sig.ReturnText != sig.SuccessTy {
				sig.flow.CanSuspend = true
			}
			funcs = append(funcs, &sig.flow)
		}
	}
	for changed := true; changed; {
		changed = false
		for _, fn := range funcs {
			for callee, uncaught := range fn.calls {
				fail := fn.CanFail || uncaught && callee.CanFail
				suspend := fn.CanSuspend || callee.CanSuspend
				runtime := fn.UsesRT || callee.UsesRT || callee.CanFail
				changed = changed || fail != fn.CanFail || suspend != fn.CanSuspend || runtime != fn.UsesRT
				fn.CanFail, fn.CanSuspend, fn.UsesRT = fail, suspend, runtime
				for _, svc := range callee.RequiredServices {
					if !slices.Contains(fn.RequiredServices, svc) {
						fn.RequiredServices = append(fn.RequiredServices, svc)
						fn.NeedsEnv, changed = true, true
					}
				}
			}
		}
	}
	for _, svc := range p.Services {
		for i := range svc.Methods {
			sig := &svc.Methods[i]
			sig.CanFail, sig.CanSuspend = sig.flow.CanFail, sig.flow.CanSuspend
		}
	}
	for _, fn := range p.EffectFns {
		fn.UsesRT = fn.UsesRT || fn.CanFail
		slices.Sort(fn.RequiredServices)
		switch {
		case fn.CanSuspend:
			fn.Tier = TierAsync
			p.UsesAsync = true
		case fn.CanFail:
			fn.Tier = TierSyncFail
		default:
			fn.Tier = TierPure
		}
	}
}

// scanServiceImpl records suspension in service callbacks returned by a layer.
func (p *Program) scanServiceImpl(svc *ServiceDecl, impl *ast.Node) {
	if svc == nil {
		return
	}
	var walk func(*ast.Node) bool
	walk = func(n *ast.Node) bool {
		if n.Kind != ast.KindObjectLiteralExpression {
			return n.ForEachChild(walk)
		}
		for _, prop := range n.AsObjectLiteralExpression().Properties.Nodes {
			name, _ := staticPropertyName(prop.Name())
			sig := FindMethodSig(svc, name)
			if sig == nil {
				continue
			}
			method := prop
			if prop.Kind == ast.KindPropertyAssignment {
				method = ast.SkipParentheses(prop.Initializer())
			}
			if !ast.IsFunctionLike(method) {
				continue
			}
			sig.flow.Node = method
			sig.flow.CanSuspend = sig.flow.CanSuspend || ast.HasSyntacticModifier(method, ast.ModifierFlagsAsync)
			body := method.Body()
			p.scanEffectFn(&sig.flow, body)
			recordReturn := func(expr *ast.Node) bool {
				if expr != nil && (ast.IsCallExpression(expr) || expr.Kind == ast.KindConditionalExpression) {
					p.recordRun(&sig.flow, expr, false, nil)
				}
				return false
			}
			if body != nil && body.Kind == ast.KindBlock && !IsMarkedEffect(method) {
				ast.ForEachReturnStatement(body, func(stmt *ast.Node) bool { return recordReturn(stmt.Expression()) })
			} else {
				recordReturn(body)
			}
		}
		return false
	}
	walk(impl)
}

// detectParallelKernels identifies Sendable parallel workloads inside `try.all`
// and `for concurrent` so both the Bun Worker pool and Native pthread pool can
// execute them across all CPU cores.
func (p *Program) detectParallelKernels() {
	var walk func(*ast.Node) bool
	walk = func(n *ast.Node) bool {
		if TryOpKind(n) == "all" || IsNamedCall(n, "all") {
			p.tryRegisterParallelAll(n)
		}
		if IsIntrinsicCall(n, "$forConcurrent") {
			p.tryRegisterForConcurrent(n)
		}
		return n.ForEachChild(walk)
	}
	for _, fn := range p.EffectFns {
		if body := fn.Node.Body(); body != nil {
			walk(body)
		}
	}
}

func (p *Program) tryRegisterParallelAll(call *ast.Node) {
	if len(call.Arguments()) == 0 {
		return
	}
	arg := ast.SkipParentheses(call.Arguments()[0])
	// Detect `try.all tasks` where tasks are built from a sendable pure effect function,
	// or `try.all [f(a), f(b), ...]`.
	if arg.Kind == ast.KindArrayLiteralExpression && len(arg.AsArrayLiteralExpression().Elements.Nodes) >= 2 {
		first := ast.SkipParentheses(arg.AsArrayLiteralExpression().Elements.Nodes[0])
		if ast.IsCallExpression(first) {
			callee := CalleeBaseName(first.Expression())
			if ef := p.EffectFnByName[callee]; ef != nil && ef.Tier == TierPure && !ef.NeedsEnv {
				p.addParallelKernel(call, callee)
			}
		}
	}
}

func (p *Program) tryRegisterForConcurrent(call *ast.Node) {
	if len(call.Arguments()) < 3 || call.Arguments()[2].Body() == nil {
		return
	}
	bodyFn := call.Arguments()[2]
	var callee string
	var find func(*ast.Node) bool
	find = func(n *ast.Node) bool {
		if ast.IsCallExpression(n) {
			name := CalleeBaseName(n.Expression())
			ef, pf := p.EffectFnByName[name], p.PlainFnByName[name]
			if ef != nil && ef.Tier == TierPure && !ef.NeedsEnv || pf != nil && pf.PureCPU {
				callee = name
				return true
			}
		}
		return n.ForEachChild(find)
	}
	if find(bodyFn.Body()) && p.ClassifyClosure(bodyFn).Kind.IsSendable() {
		p.addParallelKernel(call, callee)
	}
}

// addParallelKernel registers a Worker-pool kernel only when the Sendability
// checker (Theorem 3) accepts its callee.
func (p *Program) addParallelKernel(call *ast.Node, callee string) {
	verdict := p.ClassifySendability(callee)
	if !verdict.Kind.IsSendable() {
		return
	}
	k := &ParallelKernel{
		Sendability: verdict,
		ID:          len(p.ParallelKernels) + 1,
		Name:        fmt.Sprintf("kernel_%d_%s", len(p.ParallelKernels)+1, callee),
		CalleeName:  callee,
		CallNode:    call,
		IsInt32:     true,
	}
	p.ParallelKernels = append(p.ParallelKernels, k)
	p.KernelByCallNode[call] = k
	p.UsesParallelPool = true
}

// ExtractParams converts parameter declarations to ParamDecl values.
func ExtractParams(file *ast.SourceFile, params []*ast.Node) []ParamDecl {
	out := make([]ParamDecl, 0, len(params))
	for _, pr := range params {
		pd := pr.AsParameterDeclaration()
		if pd.Name() == nil {
			continue
		}
		out = append(out, ParamDecl{
			Name:     SourceSlice(file, pd.Name()),
			TypeText: CleanTypeText(file, pd.Type),
			Optional: pd.QuestionToken != nil,
			Rest:     pd.DotDotDotToken != nil,
			Default:  pd.Initializer,
		})
	}
	return out
}

// CleanTypeText returns the source text of typeNode, or "" when absent.
func CleanTypeText(file *ast.SourceFile, typeNode *ast.Node) string {
	if typeNode == nil {
		return ""
	}
	return SourceSlice(file, typeNode)
}

// splitEffectTypeText decomposes `A!E!R` or `Effect<A, E, R>` into (A, E).
func splitEffectTypeText(file *ast.SourceFile, typeNode *ast.Node) (string, string) {
	if typeNode == nil {
		return "", ""
	}
	if typeNode.Kind == ast.KindTypeReference && typeNode.TypeArgumentList() != nil {
		refName := SourceSlice(file, typeNode.AsTypeReferenceNode().TypeName)
		if refName == "Effect" || refName == "Effect.Effect" {
			args := typeNode.TypeArgumentList().Nodes
			succ := ""
			errTy := ""
			if len(args) >= 1 {
				succ = SourceSlice(file, args[0])
			}
			if len(args) >= 2 {
				errTy = SourceSlice(file, args[1])
			}
			return succ, errTy
		}
	}
	raw := SourceSlice(file, typeNode)
	if idx := strings.IndexByte(raw, '!'); idx >= 0 {
		parts := strings.Split(raw, "!")
		succ := strings.TrimSpace(parts[0])
		errTy := ""
		if len(parts) >= 2 {
			errTy = strings.TrimSpace(parts[1])
		}
		return succ, errTy
	}
	return raw, ""
}

func isPureCPUFunction(fn *ast.Node) bool {
	var touchesHost func(*ast.Node) bool
	touchesHost = func(n *ast.Node) bool {
		return ast.IsPropertyAccessExpression(n) && hostGlobals[CalleeBaseName(n.Expression())] ||
			n.ForEachChild(touchesHost)
	}
	return fn.Body() != nil && !touchesHost(fn.Body())
}
