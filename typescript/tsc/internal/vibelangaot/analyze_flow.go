package vibelangaot

import (
	"fmt"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// scanBodies inspects every effect function body and top-level provide block
// to record direct throws, service reads, scope usage, suspensions, and callees.
func (p *Program) scanBodies(file *ast.SourceFile) {
	for _, fn := range p.EffectFns {
		if ast.GetSourceFileOfNode(fn.Node) == file {
			p.scanEffectFn(fn)
		}
	}
	for _, stmt := range p.TopLevelStmts {
		p.scanProvideBindings(stmt)
	}
}

func (p *Program) scanEffectFn(fn *EffectFn) {
	body := fn.Node.Body()
	if body == nil {
		return
	}
	var walk func(n *ast.Node, catchDepth int, provided map[string]bool)
	walk = func(n *ast.Node, catchDepth int, provided map[string]bool) {
		if n == nil {
			return
		}
		if n != fn.Node && IsMarkedEffect(n) && !IsEffectBlock(n) {
			return
		}
		if IsProvideBlock(n) {
			localProvided := p.extractProvideServices(n, provided)
			for _, s := range n.AsBlock().Statements.Nodes[1:] {
				walk(s, catchDepth, localProvided)
			}
			return
		}
		if left, handler := CatchExprParts(n); left != nil {
			fn.UsesRT = true
			p.recordCatchLeftCallee(fn, left, provided)
			walk(left, catchDepth+1, provided)
			walk(handler, catchDepth, provided)
			return
		}
		p.recordNodeEffects(fn, n, catchDepth, provided)
		n.ForEachChild(func(child *ast.Node) bool {
			walk(child, catchDepth, provided)
			return false
		})
	}
	walk(body, 0, nil)
}

func (p *Program) recordCatchLeftCallee(fn *EffectFn, left *ast.Node, provided map[string]bool) {
	if left == nil {
		return
	}
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if n == nil {
			return
		}
		if ast.IsCallExpression(n) {
			callee := CalleeBaseName(n.Expression())
			if _, ok := p.EffectFnByName[callee]; ok && !slices.Contains(fn.Callees, callee) {
				fn.Callees = append(fn.Callees, callee)
			}
		}
		n.ForEachChild(func(child *ast.Node) bool {
			walk(child)
			return false
		})
	}
	walk(left)
}

func (p *Program) recordNodeEffects(fn *EffectFn, n *ast.Node, catchDepth int, provided map[string]bool) {
	switch {
	case n.Kind == ast.KindThrowStatement:
		fn.UsesRT = true
		if catchDepth == 0 {
			fn.CanFail = true
		}
	case IsNamedCall(n, "fail"):
		fn.UsesRT = true
		if catchDepth == 0 {
			fn.CanFail = true
		}
	case IsNamedCall(n, "scoped") || IsNamedCall(n, "acquireRelease") || IsNamedCall(n, "ensuring") || IsNamedCall(n, "onExit"):
		fn.UsesScope = true
		p.UsesScopes = true
	case IsNamedCall(n, "sleep") || IsNamedCall(n, "promise") || IsNamedCall(n, "tryPromise") || IsNamedCall(n, "timeout"):
		fn.CanSuspend = true
		p.UsesAsync = true
	case IsIntrinsicCall(n, "$join") || IsIntrinsicCall(n, "$forConcurrent") ||
		IsIntrinsicCall(n, "$forkDetach") || IsIntrinsicCall(n, "$forkScoped") ||
		IsIntrinsicCall(n, "$forkIn") || IsNamedCall(n, "fork") || TryOpKind(n) != "":
		fn.CanSuspend = true
		p.UsesAsync = true
		p.UsesConcurrency = true
	}
	p.recordTryTargets(fn, n, provided)
}

func (p *Program) recordTryTargets(fn *EffectFn, n *ast.Node, provided map[string]bool) {
	if !IsTryExpr(n) {
		return
	}
	op := TryOperandOf(n)
	if op == nil {
		return
	}
	if op.Kind == ast.KindIdentifier {
		name := op.Text()
		if _, isSvc := p.ServiceByName[name]; isSvc && !provided[name] {
			fn.NeedsEnv = true
			if !slices.Contains(fn.RequiredServices, name) {
				fn.RequiredServices = append(fn.RequiredServices, name)
			}
		}
	}
	if ast.IsCallExpression(op) {
		callee := CalleeBaseName(op.Expression())
		if _, ok := p.EffectFnByName[callee]; ok && !slices.Contains(fn.Callees, callee) {
			fn.Callees = append(fn.Callees, callee)
		}
		if ef := p.EffectFnByName[callee]; ef != nil && ef.CanFail {
			fn.CanFail = true
			fn.UsesRT = true
		}
		// Check service method calls (e.g. users.find(id))
		if ast.IsPropertyAccessExpression(op.Expression()) {
			mname := op.Expression().Name().Text()
			for _, svc := range p.Services {
				for _, m := range svc.Methods {
					if m.Name == mname && m.CanFail {
						fn.CanFail = true
						fn.UsesRT = true
					}
					if m.Name == mname && m.CanSuspend {
						fn.CanSuspend = true
					}
				}
			}
		}
	}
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
	if node == nil {
		return
	}
	if IsProvideBlock(node) {
		p.extractProvideServices(node, nil)
	}
	node.ForEachChild(func(child *ast.Node) bool {
		p.scanProvideBindings(child)
		return false
	})
}

// propagateCallGraph runs a fixed-point pass over the Effect call graph to
// propagate CanFail, CanSuspend, and RequiredServices, then assigns each
// function's final EffectTier.
func (p *Program) propagateCallGraph() {
	changed := true
	for changed {
		changed = false
		for _, fn := range p.EffectFns {
			for _, calleeName := range fn.Callees {
				callee := p.EffectFnByName[calleeName]
				if callee == nil {
					continue
				}
				if callee.CanFail && !fn.UsesRT {
					fn.UsesRT = true
					changed = true
				}
				if callee.UsesRT && !fn.UsesRT {
					fn.UsesRT = true
					changed = true
				}
				if callee.CanSuspend && !fn.CanSuspend {
					fn.CanSuspend = true
					changed = true
				}
				for _, svc := range callee.RequiredServices {
					if !slices.Contains(fn.RequiredServices, svc) {
						fn.RequiredServices = append(fn.RequiredServices, svc)
						fn.NeedsEnv = true
						changed = true
					}
				}
			}
		}
	}
	for _, fn := range p.EffectFns {
		if fn.CanFail {
			fn.UsesRT = true
		}
		switch {
		case fn.CanSuspend:
			fn.Tier = TierAsync
		case fn.CanFail:
			fn.Tier = TierSyncFail
		default:
			fn.Tier = TierPure
		}
	}
}

// detectParallelKernels identifies Sendable parallel workloads inside `try.all`
// and `for concurrent` so both the Bun Worker pool and Native pthread pool can
// execute them across all CPU cores.
func (p *Program) detectParallelKernels() {
	for _, fn := range p.EffectFns {
		if fn.Node.Body() == nil {
			continue
		}
		var walk func(n *ast.Node)
		walk = func(n *ast.Node) {
			if n == nil {
				return
			}
			if TryOpKind(n) == "all" || IsNamedCall(n, "all") {
				p.tryRegisterParallelAll(n)
			}
			if IsIntrinsicCall(n, "$forConcurrent") {
				p.tryRegisterForConcurrent(n)
			}
			n.ForEachChild(func(child *ast.Node) bool {
				walk(child)
				return false
			})
		}
		walk(fn.Node.Body())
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
	// $forConcurrent(items, concurrency, (item) => { body })
	if len(call.Arguments()) < 3 {
		return
	}
	bodyFn := call.Arguments()[2]
	if bodyFn == nil || bodyFn.Body() == nil {
		return
	}
	// Check if body calls a pure sendable effect or plain CPU function.
	var callee string
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if n == nil || callee != "" {
			return
		}
		if ast.IsCallExpression(n) {
			name := CalleeBaseName(n.Expression())
			if ef := p.EffectFnByName[name]; ef != nil && ef.Tier == TierPure && !ef.NeedsEnv {
				callee = name
				return
			}
			if pf := p.PlainFnByName[name]; pf != nil && pf.PureCPU {
				callee = name
				return
			}
		}
		n.ForEachChild(func(child *ast.Node) bool {
			walk(child)
			return false
		})
	}
	walk(bodyFn.Body())
	if callee != "" && p.ClassifyClosure(bodyFn).Kind.IsSendable() {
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
	if fn == nil || fn.Body() == nil {
		return false
	}
	pure := true
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if n == nil || !pure {
			return
		}
		if ast.IsPropertyAccessExpression(n) {
			txt := QualifiedCallee(n)
			if strings.HasPrefix(txt, "console.") || strings.HasPrefix(txt, "process.") || strings.HasPrefix(txt, "Bun.") {
				pure = false
				return
			}
		}
		n.ForEachChild(func(child *ast.Node) bool {
			walk(child)
			return false
		})
	}
	walk(fn.Body())
	return pure
}
