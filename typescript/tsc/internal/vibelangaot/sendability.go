package vibelangaot

import (
	"fmt"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// hostGlobals are host I/O or global-state roots a Worker must not touch.
var hostGlobals = map[string]bool{
	"globalThis": true, "process": true, "window": true, "self": true, "Bun": true,
	"Deno": true, "console": true, "document": true, "require": true, "fetch": true,
	"setTimeout": true, "setInterval": true, "queueMicrotask": true,
}

// foreignRoots are runtime objects whose identity cannot cross OS threads.
var foreignRoots = map[string]bool{
	"Promise": true, "Scope": true, "$Fiber": true, "Fiber": true, "Effect": true, "Layer": true,
}

// pureGlobals are side-effect-free intrinsics available inside every Worker.
var pureGlobals = map[string]bool{
	"Math": true, "Number": true, "String": true, "Boolean": true, "BigInt": true,
	"Int32Array": true, "Float64Array": true, "Uint8Array": true, "undefined": true,
	"NaN": true, "Infinity": true, "isNaN": true, "isFinite": true, "parseInt": true, "parseFloat": true,
}

var typedArrays = map[string]bool{"Int32Array": true, "Float64Array": true, "Uint8Array": true}

// sendCheck walks one kernel body; visited breaks recursion through callees.
type sendCheck struct {
	p       *Program
	visited map[*ast.Node]bool
}

// ClassifySendability classifies the named effect or plain function as a
// Worker-pool kernel (Theorem 3). Numeric parameters yield SendablePure;
// struct or typed-array parameters yield SendableValue with their layout.
func (p *Program) ClassifySendability(name string) SendabilityResult {
	var node *ast.Node
	var params []ParamDecl
	var ret string
	if ef := p.EffectFnByName[name]; ef != nil {
		node, params, ret = ef.Node, ef.Params, ef.SuccessTy
	} else if pf := p.PlainFnByName[name]; pf != nil {
		node, params, ret = pf.Node, pf.Params, pf.ReturnType
	} else {
		return notSendable(NotSendableForeignEffect, name, "kernel `%s` is not an analyzed function", name)
	}
	res := SendabilityResult{Kind: SendablePure, Symbol: name}
	for _, prm := range params {
		kind, layout, why := p.classifyValueType(prm.TypeText)
		if !kind.IsSendable() {
			return notSendable(kind, name, "parameter `%s` %s", prm.Name, why)
		}
		res.Kind = max(res.Kind, kind)
		if layout != nil {
			res.ArgLayout = layout
		}
	}
	if kind, layout, _ := p.classifyValueType(ret); kind.IsSendable() {
		res.RetLayout = layout
	}
	if bad := (&sendCheck{p: p, visited: map[*ast.Node]bool{}}).body(node, nil); bad != nil {
		bad.Symbol = name
		return *bad
	}
	return res
}

// ClassifyClosure checks the captures of an inline kernel body (for example
// the callback of `for concurrent`) against its enclosing function's bindings.
func (p *Program) ClassifyClosure(fnNode *ast.Node) SendabilityResult {
	outer := map[string]bool{}
	for anc := fnNode.Parent; anc != nil; anc = anc.Parent {
		if ast.IsFunctionLike(anc) {
			for k, v := range collectBindings(anc) {
				outer[k] = outer[k] || v
			}
		}
	}
	if bad := (&sendCheck{p: p, visited: map[*ast.Node]bool{}}).body(fnNode, outer); bad != nil {
		return *bad
	}
	return SendabilityResult{Kind: SendablePure}
}

func notSendable(kind SendabilityKind, sym, format string, args ...any) SendabilityResult {
	return SendabilityResult{Kind: kind, Symbol: sym, Reason: fmt.Sprintf(format, args...)}
}

// classifyValueType classifies a parameter or result type for SAB transfer.
func (p *Program) classifyValueType(t string) (SendabilityKind, *WireLayout, string) {
	switch t {
	case "", "number", "int32", "float64", "boolean", "void":
		return SendablePure, nil, ""
	}
	if typedArrays[t] {
		return SendableValue, &WireLayout{TypeName: t, ByteSize: 8, Alignment: 4, Fields: []WireField{{Name: "data", Type: WireInt32Array, Size: 8}}}, ""
	}
	var layout WireLayout
	if s := p.SchemaByName[t]; s != nil && s.AliasText == "" {
		layout = s.WireLayout
	} else if d := p.DataByName[t]; d != nil {
		layout = DataWireLayout(d)
		for _, v := range d.Variants {
			if f := firstUnsendableField(v.Fields); f != "" {
				return NotSendableForeignEffect, nil, fmt.Sprintf("has field `%s` of non-sendable type", f)
			}
		}
	} else {
		return NotSendableForeignEffect, nil, fmt.Sprintf("has non-sendable type `%s`", t)
	}
	if s := p.SchemaByName[t]; s != nil {
		if f := firstUnsendableField(s.Fields); f != "" {
			return NotSendableForeignEffect, nil, fmt.Sprintf("has field `%s` of non-sendable type", f)
		}
	}
	return SendableValue, &layout, ""
}

func firstUnsendableField(fields []FieldDecl) string {
	for _, f := range fields {
		switch f.TypeText {
		case "number", "int32", "float64", "boolean", "string":
		default:
			return f.Name
		}
	}
	return ""
}

// body returns the first violation in fnNode, or nil. outer maps enclosing
// bindings to whether they are mutable (`let`/`var`).
func (c *sendCheck) body(fnNode *ast.Node, outer map[string]bool) *SendabilityResult {
	if fnNode == nil || c.visited[fnNode] {
		return nil
	}
	c.visited[fnNode] = true
	locals := collectBindings(fnNode)
	var bad *SendabilityResult
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if n == nil || bad != nil || ast.IsTypeNode(n) {
			return
		}
		if n.Kind == ast.KindIdentifier && isReferencePosition(n) {
			if _, local := locals[n.Text()]; !local {
				bad = c.reference(n, outer)
			}
		}
		n.ForEachChild(func(ch *ast.Node) bool { walk(ch); return bad != nil })
	}
	walk(fnNode.Body())
	return bad
}

// reference classifies one free identifier of a kernel body.
func (c *sendCheck) reference(id *ast.Node, outer map[string]bool) *SendabilityResult {
	name := id.Text()
	called := id.Parent != nil && ast.IsCallExpression(id.Parent) && id.Parent.Expression() == id
	fail := func(kind SendabilityKind, format string) *SendabilityResult {
		r := notSendable(kind, "", format, name)
		return &r
	}
	p := c.p
	switch mutable, isOuter := outer[name]; {
	case isOuter && mutable:
		return fail(NotSendableMutableCapture, "captures mutable outer variable `%s` (data race across Workers)")
	case isOuter, pureGlobals[name], p.ErrorByName[name] != nil, p.DataByName[name] != nil, p.SchemaByName[name] != nil:
		return nil
	case hostGlobals[name]:
		return fail(NotSendableService, "touches host global `%s` (I/O or global state)")
	case foreignRoots[name]:
		return fail(NotSendableForeignEffect, "captures thread-bound runtime object `%s`")
	case p.ServiceByName[name] != nil:
		if isConstantImpl(p.ServiceImpls[name]) {
			return nil
		}
		return fail(NotSendableService, "reads non-sendable service `%s`")
	}
	if ef := p.EffectFnByName[name]; ef != nil {
		return c.callee(called, ef.Node, name)
	}
	if pf := p.PlainFnByName[name]; pf != nil {
		return c.callee(called, pf.Node, name)
	}
	if isEffectBuiltinName(name) {
		return nil
	}
	return c.moduleBinding(name, called, fail)
}

func (c *sendCheck) callee(called bool, node *ast.Node, name string) *SendabilityResult {
	if !called {
		r := notSendable(NotSendableMutableCapture, "", "captures function closure `%s` as a value", name)
		return &r
	}
	return c.body(node, nil)
}

// moduleBinding classifies a reference to a top-level binding of any file.
func (c *sendCheck) moduleBinding(name string, called bool, fail func(SendabilityKind, string) *SendabilityResult) *SendabilityResult {
	for _, f := range c.p.SourceFiles {
		for _, stmt := range f.Statements.Nodes {
			if stmt.Kind != ast.KindVariableStatement {
				continue
			}
			list := stmt.AsVariableStatement().DeclarationList
			for _, d := range list.AsVariableDeclarationList().Declarations.Nodes {
				if id := d.Name(); id == nil || id.Kind != ast.KindIdentifier || id.Text() != name {
					continue
				}
				init := d.Initializer()
				if init != nil {
					init = ast.SkipParentheses(init)
				}
				switch {
				case list.Flags&ast.NodeFlagsConst == 0:
					return fail(NotSendableMutableCapture, "reads or writes mutable module binding `%s`")
				case init != nil && ast.IsFunctionLike(init):
					return fail(NotSendableMutableCapture, "captures function closure `%s`")
				case !isLiteralValue(init):
					return fail(NotSendableMutableCapture, "captures shared heap value `%s`")
				}
				return nil
			}
		}
	}
	if called {
		return fail(NotSendableForeignEffect, "calls unanalyzed external function `%s`")
	}
	return fail(NotSendableForeignEffect, "captures unanalyzed binding `%s`")
}

// collectBindings maps every name declared inside fn to whether it is
// reassignable (`let`/`var`).
func collectBindings(fn *ast.Node) map[string]bool {
	out := map[string]bool{}
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		switch n.Kind {
		case ast.KindVariableDeclaration:
			if id := n.Name(); id != nil && id.Kind == ast.KindIdentifier {
				out[id.Text()] = n.Parent == nil || n.Parent.Flags&ast.NodeFlagsConst == 0
			}
		case ast.KindParameter, ast.KindBindingElement, ast.KindFunctionDeclaration, ast.KindClassDeclaration:
			if id := n.Name(); id != nil && id.Kind == ast.KindIdentifier {
				if _, seen := out[id.Text()]; !seen {
					out[id.Text()] = false
				}
			}
		}
		n.ForEachChild(func(ch *ast.Node) bool { walk(ch); return false })
	}
	walk(fn)
	return out
}

// isReferencePosition reports whether id reads a binding rather than naming
// a property, declaration, or compiler-synthesized intrinsic.
func isReferencePosition(id *ast.Node) bool {
	parent := id.Parent
	if id.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	if parent == nil {
		return true
	}
	switch parent.Kind {
	case ast.KindShorthandPropertyAssignment:
		return true
	case ast.KindQualifiedName, ast.KindLabeledStatement, ast.KindBreakStatement, ast.KindContinueStatement:
		return false
	case ast.KindBindingElement:
		if parent.AsBindingElement().PropertyName == id {
			return false
		}
	}
	return parent.Name() != id
}

func isConstantImpl(impl *ServiceImpl) bool {
	if impl == nil || impl.ImplExpr == nil || impl.ImplExpr.Kind != ast.KindObjectLiteralExpression {
		return false
	}
	for _, prop := range impl.ImplExpr.AsObjectLiteralExpression().Properties.Nodes {
		if prop.Kind != ast.KindPropertyAssignment || !isLiteralValue(prop.Initializer()) {
			return false
		}
	}
	return true
}

func isLiteralValue(n *ast.Node) bool {
	if n == nil {
		return false
	}
	n = ast.SkipParentheses(n)
	switch n.Kind {
	case ast.KindNumericLiteral, ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral,
		ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword, ast.KindBigIntLiteral:
		return true
	case ast.KindPrefixUnaryExpression:
		return isLiteralValue(n.AsPrefixUnaryExpression().Operand)
	}
	return false
}
