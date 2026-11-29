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
	kind, layout, why := p.classifyValueType(ret)
	if !kind.IsSendable() {
		return notSendable(kind, name, "return type %s", why)
	}
	if !p.hasWorkerResult(ret, layout) {
		return notSendable(NotSendableForeignEffect, name, "return type `%s` has no fixed-width Worker encoding", ret)
	}
	res.RetLayout = layout
	if bad := (&sendCheck{p: p, visited: map[*ast.Node]bool{}}).body(node, false); bad != nil {
		bad.Symbol = name
		return *bad
	}
	return res
}

// ClassifyClosure checks the captures of an inline kernel body (for example
// the callback of `for concurrent`) against its enclosing function's bindings.
func (p *Program) ClassifyClosure(fnNode *ast.Node) SendabilityResult {
	if bad := (&sendCheck{p: p, visited: map[*ast.Node]bool{}}).body(fnNode, true); bad != nil {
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
			if f := firstUnsendableField(v.Fields, true); f != "" {
				return NotSendableForeignEffect, nil, fmt.Sprintf("has field `%s` of non-sendable type", f)
			}
		}
	} else {
		return NotSendableForeignEffect, nil, fmt.Sprintf("has non-sendable type `%s`", t)
	}
	if s := p.SchemaByName[t]; s != nil {
		if f := firstUnsendableField(s.Fields, true); f != "" {
			return NotSendableForeignEffect, nil, fmt.Sprintf("has field `%s` of non-sendable type", f)
		}
	}
	return SendableValue, &layout, ""
}

func firstUnsendableField(fields []FieldDecl, allowString bool) string {
	for _, f := range fields {
		switch f.TypeText {
		case "number", "int32", "float64", "boolean":
			continue
		}
		if f.TypeText != "string" || !allowString {
			return f.Name
		}
	}
	return ""
}

func (p *Program) hasWorkerResult(ty string, layout *WireLayout) bool {
	if d := p.DataByName[ty]; d != nil {
		for _, v := range d.Variants {
			if firstUnsendableField(v.Fields, false) != "" {
				return false
			}
		}
		return len(d.Variants) > 0
	}
	if schema := p.SchemaByName[ty]; schema != nil {
		return layout != nil && layout.ByteSize != 0 && firstUnsendableField(schema.Fields, false) == ""
	}
	return ty != "" && !typedArrays[ty]
}

// body returns the first violation in the kernel, following lexical bindings.
func (c *sendCheck) body(fn *ast.Node, closure bool) *SendabilityResult {
	if fn == nil || c.visited[fn] {
		return nil
	}
	c.visited[fn] = true
	var bad *SendabilityResult
	var walk func(*ast.Node) bool
	walk = func(n *ast.Node) bool {
		if ast.IsTypeNode(n) {
			return false
		}
		if ast.IsIdentifier(n) && isReferencePosition(n) {
			bad = c.reference(n, fn, closure)
		}
		if bad != nil || n.ForEachChild(walk) {
			return true
		}
		if ast.IsAccessExpression(n) && (ast.IsAssignmentTarget(n) || n.Parent.Kind == ast.KindDeleteExpression) {
			r := notSendable(NotSendableMutableCapture, "", "writes through a property or index")
			bad = &r
		}
		return bad != nil
	}
	fn.ForEachChild(walk)
	return bad
}

// reference classifies one free identifier of a kernel body.
func (c *sendCheck) reference(id, fn *ast.Node, closure bool) *SendabilityResult {
	name := id.Text()
	called := id.Parent != nil && ast.IsCallExpression(id.Parent) && id.Parent.Expression() == id
	fail := func(kind SendabilityKind, format string) *SendabilityResult {
		r := notSendable(kind, "", format, name)
		return &r
	}
	p := c.p
	if decl := lexicalBinding(id); decl != nil {
		decl = ast.GetRootDeclaration(decl)
		if ast.IsNodeDescendantOf(decl, fn) {
			return nil
		}
		if closure && ast.GetContainingFunction(decl) != nil {
			if ast.IsVariableDeclaration(decl) && !ast.IsVarConst(decl) ||
				decl.Kind == ast.KindParameter && ast.IsAssignmentTarget(id) {
				return fail(NotSendableMutableCapture, "captures mutable outer variable `%s`")
			}
			return nil
		}
		if ast.IsVariableDeclaration(decl) && p.EffectFnByName[name] == nil && p.SchemaByName[name] == nil && p.DataByName[name] == nil {
			if !ast.IsVarConst(decl) {
				return fail(NotSendableMutableCapture, "reads or writes mutable module binding `%s`")
			}
			return fail(NotSendableMutableCapture, "reads module constant `%s` unavailable in Workers")
		}
	}
	switch {
	case pureGlobals[name], p.ErrorByName[name] != nil, p.DataByName[name] != nil, p.SchemaByName[name] != nil:
		return nil
	case hostGlobals[name]:
		return fail(NotSendableService, "touches host global `%s` (I/O or global state)")
	case foreignRoots[name]:
		return fail(NotSendableForeignEffect, "captures thread-bound runtime object `%s`")
	case p.ServiceByName[name] != nil:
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
	if called {
		return fail(NotSendableForeignEffect, "calls unanalyzed external function `%s`")
	}
	return fail(NotSendableForeignEffect, "captures unanalyzed binding `%s`")
}

func (c *sendCheck) callee(called bool, node *ast.Node, name string) *SendabilityResult {
	if !called {
		r := notSendable(NotSendableMutableCapture, "", "captures function closure `%s` as a value", name)
		return &r
	}
	return c.body(node, false)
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
