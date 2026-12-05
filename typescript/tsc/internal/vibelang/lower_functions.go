package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// The lowering of Effect functions and programs into generators.

// lowerFunction keeps marked Effect parameters on the source callable,
// outside its cold Effect body. Direct bodies keep the native frame; other
// marked bodies return Effect.gen. Inferred compatibility callables retain
// the fnUntraced path.
func (tx *lowering) lowerFunction(node *ast.Node) *ast.Node {
	parameters, body := tx.loweredBody(node)
	if hasSimpleParameters(node) && !tx.plan.parameterWrites[node] {
		role := thunkIsReturn // a function expression returns the Effect (directFunction)
		switch {
		case isProgramArrow(node):
			role = programArrowRole(node)
		case node.Kind == ast.KindArrowFunction:
			role = thunkIsNothing
		}
		if effect := tx.directEffect(node, body, role); effect != nil {
			return tx.directFunction(node, parameters, effect)
		}
	}
	if isMarkedEffect(node) {
		parameters, body = tx.callTimeEffectBody(node, parameters, body)
		return tx.directFunctionBody(node, parameters, body)
	}
	if refersToOwnName(node) {
		return tx.selfBoundFunction(node, parameters, body)
	}
	generator := tx.generatorFrom(node, parameters, body)
	if node.Kind != ast.KindArrowFunction {
		tx.forwarding(generator) // Effect.fnUntraced calls it with the function's this and arguments
	}
	if node.Kind == ast.KindArrowFunction {
		tx.lexicalReceiver(generator)
	}
	if isDoArrow(ast.GetSourceFileOfNode(node), node) {
		// A do runs in the enclosing activation. Delegating to a native
		// generator lets a JavaScript throw reach the enclosing destructuring
		// or loop, whose IteratorClose an Effect failure would abandon.
		return generator
	}
	return tx.wrapGenerator("fnUntraced", node, generator)
}

// lowerProgram turns a lambda with no parameters that is a program into
// `Effect.gen(function* () { body })`, an Effect that runs the body each time
// it runs. A lexical receiver is read through its source environment's
// getter only where the body reaches it (frames_lower.go).
func (tx *lowering) lowerProgram(node *ast.Node) *ast.Node {
	parameters, body := tx.loweredBody(node)
	// Only a parameterless arrow: a program lambda can have optional or rest
	// parameters, which must still bind inside the generator on each run.
	// Effect.gen gives a function expression's body no this or arguments,
	// which a thunk in its place would take from its scope.
	if node.Kind == ast.KindArrowFunction && len(node.Parameters()) == 0 {
		// The thunk replaces the lambda, so it stands for the lambda, unless
		// the parser wrote it (isProgramArrow).
		role := thunkIsNode
		if isProgramArrow(node) {
			role = programArrowRole(node)
		}
		if effect := tx.directEffect(node, body, role); effect != nil {
			if isProgramArrow(node) {
				tx.generated(effect)
			}
			effect.Loc = node.Loc
			return effect
		}
	}
	generator := tx.generatorFrom(node, parameters, body)
	if node.Kind == ast.KindArrowFunction {
		tx.lexicalReceiver(generator)
	}
	return tx.wrapGenerator("gen", node, generator)
}

// generatorOf returns `function* (params) { body }` for node, with node's
// calls that run lowered to yield*.
func (tx *lowering) generatorOf(node *ast.Node) *ast.Node {
	parameters, body := tx.loweredBody(node)
	return tx.generatorFrom(node, parameters, body)
}

// generatorFrom returns `function* (params) { body }` for node, given its
// lowered parameters and body.
func (tx *lowering) generatorFrom(node *ast.Node, parameters *ast.NodeList, body *ast.Node) *ast.Node {
	generator := tx.generatorExpression(node, sourceName(node), parameters, body)
	tx.EmitContext().SetOriginal(generator, node)
	return generator
}

// loweredBody returns node's parameters and its body as a block, with the
// body's calls that run lowered to yield*.
func (tx *lowering) loweredBody(node *ast.Node) (*ast.NodeList, *ast.Node) {
	ec := tx.EmitContext()

	saved, savedFrame := tx.inEffect, tx.frame
	tx.inEffect = false // a generator's parameter list cannot yield
	parameters := ec.VisitParameters(node.ParameterList(), tx.Visitor())
	tx.inEffect = true
	tx.frame = &frame{name: sourceName(node), clause: tx.plan.resumesInTail(node)}
	body := ec.VisitFunctionBody(node.Body(), tx.Visitor())
	if !ast.IsBlock(body) {
		body = ec.ConvertToFunctionBlock(body, false /*multiLine*/)
		// The printer emits the comments before the closing brace from the end
		// of the statement list, which would be the expression's source end:
		// the comment after the arrow would also appear inside the block.
		body.AsBlock().Statements.Loc = core.UndefinedTextRange()
	}
	tx.inEffect, tx.frame = saved, savedFrame
	return parameters, body
}

// directFunction returns node, an arrow function or function expression,
// with parameters and a body that returns effect.
func (tx *lowering) directFunction(node *ast.Node, parameters *ast.NodeList, effect *ast.Node) *ast.Node {
	f := tx.Factory()
	var lowered *ast.Node
	if node.Kind == ast.KindArrowFunction {
		if isProgramArrow(node) {
			// This callable is the parser's throw/do wrapper. A generated
			// block return avoids a second, adjacent no-source position on
			// its concise body and the tail factory it immediately contains.
			// Map composition drops adjacent generated positions, after which
			// coverage's upper-bound lookup would count that factory.
			lowered = tx.generatedThunk(parameters.Nodes, effect)
		} else {
			lowered = f.NewArrowFunction(nil /*modifiers*/, nil /*typeParameters*/, parameters, nil /*typeNode*/, nil /*fullSignature*/, f.NewToken(ast.KindEqualsGreaterThanToken), effect)
		}
	} else {
		body := f.NewBlock(f.NewNodeList([]*ast.Node{tx.generated(f.NewReturnStatement(effect))}), false /*multiLine*/)
		lowered = f.NewFunctionExpression(nil /*modifiers*/, nil /*asteriskToken*/, node.Name(), nil /*typeParameters*/, parameters, nil /*typeNode*/, nil /*fullSignature*/, body)
	}
	tx.EmitContext().SetOriginal(lowered, node)
	lowered.Loc = node.Loc
	return lowered
}

// wrapGenerator returns `Effect.<method>(generator)` in place of node.
func (tx *lowering) wrapGenerator(method string, node *ast.Node, generator *ast.Node) *ast.Node {
	f := tx.Factory()
	callee := f.NewPropertyAccessExpression(tx.effectName(), nil /*questionDotToken*/, f.NewIdentifier(method), ast.NodeFlagsNone)
	lowered := f.NewCallExpression(callee, nil /*questionDotToken*/, nil /*typeArguments*/, f.NewNodeList([]*ast.Node{generator}), ast.NodeFlagsNone)
	tx.EmitContext().SetOriginal(lowered, node)
	lowered.Loc = node.Loc
	return lowered
}

// functionName returns the name of fn, a function the lowering turns into an
// Effect: its own name, or the name of the variable it initializes, or "".
func functionName(fn *ast.Node) string {
	if name := fn.Name(); name != nil && ast.IsIdentifier(name) {
		return name.Text()
	}
	if parent := fn.Parent; parent != nil && parent.Kind == ast.KindVariableDeclaration && ast.IsIdentifier(parent.Name()) {
		return parent.Name().Text()
	}
	return ""
}

// visitEffectFunctionDeclaration keeps a hoisted JavaScript declaration in
// every lexical block (including declarations after a return). Only its body
// becomes an Effect factory; moving a const cannot cover switch clauses or
// cyclic module imports. Explicit Effect parameters bind once at the call;
// its cold body retains the source this, arguments and recursive references.
// A body with a direct Effect (direct.go) is the declaration's own body.
func (tx *lowering) visitEffectFunctionDeclaration(node *ast.Node) *ast.Node {
	f := tx.Factory()
	loweredParameters, loweredBody := tx.loweredBody(node)
	if hasSimpleParameters(node) && !tx.plan.parameterWrites[node] {
		if effect := tx.directEffect(node, loweredBody, thunkIsReturn); effect != nil {
			body := f.NewBlock(f.NewNodeList([]*ast.Node{tx.generated(f.NewReturnStatement(effect))}), true /*multiLine*/)
			return tx.effectFunctionDeclaration(node, loweredParameters, body)
		}
	}
	if isMarkedEffect(node) {
		parameters, body := tx.callTimeEffectBody(node, loweredParameters, loweredBody)
		return tx.effectFunctionDeclaration(node, parameters, body)
	}
	// The declaration stands for the source function; the generator it
	// forwards to maps to no source position (generated.go) and runs as the
	// source function on every run (frames_lower.go).
	lowered := tx.wrapGenerator("fnUntraced", node, tx.generatedFunctions(tx.forwarding(tx.generatorFrom(node, loweredParameters, loweredBody))))

	// Forward all arguments without evaluating the source parameters twice.
	// Placeholder parameters preserve fnUntraced's observable function length.
	var parameters []*ast.Node
	for _, parameter := range node.Parameters() {
		if ast.IsIdentifier(parameter.Name()) && parameter.Name().Text() == "this" {
			continue
		}
		p := parameter.AsParameterDeclaration()
		if p.Initializer != nil || p.DotDotDotToken != nil {
			break
		}
		parameters = append(parameters, f.NewParameterDeclaration(nil, nil, f.NewUniqueName("arg"), nil, nil, nil))
	}
	apply := f.NewPropertyAccessExpression(lowered, nil, f.NewIdentifier("apply"), ast.NodeFlagsNone)
	call := f.NewCallExpression(apply, nil, nil, f.NewNodeList([]*ast.Node{f.NewThisExpression(), f.NewIdentifier("arguments")}), ast.NodeFlagsNone)
	// A source directive such as "use strict" also governs the forwarding
	// declaration's receiver coercion when the file emits as a script.
	var statements []*ast.Node
	for _, statement := range bodyStatements(node.Body()) {
		if !ast.IsPrologueDirective(statement) {
			break
		}
		statements = append(statements, f.NewExpressionStatement(f.NewStringLiteralFromNode(statement.Expression())))
	}
	statements = append(statements, tx.generated(f.NewReturnStatement(call)))
	body := f.NewBlock(f.NewNodeList(statements), true /*multiLine*/)
	return tx.effectFunctionDeclaration(node, f.NewNodeList(parameters), body)
}

// effectFunctionDeclaration returns the declaration that replaces node, an
// Effect function declaration, with parameters and body.
func (tx *lowering) effectFunctionDeclaration(node *ast.Node, parameters *ast.NodeList, body *ast.Node) *ast.Node {
	f := tx.Factory()
	// async is implemented by the Effect generator, not by this wrapper.
	var modifiers []*ast.Node
	if ast.HasSyntacticModifier(node, ast.ModifierFlagsExport) {
		modifiers = append(modifiers, f.NewModifier(ast.KindExportKeyword))
	}
	if ast.HasSyntacticModifier(node, ast.ModifierFlagsDefault) {
		modifiers = append(modifiers, f.NewModifier(ast.KindDefaultKeyword))
	}
	name := node.Name()
	if name == nil {
		name = f.NewIdentifier(functionName(node)) // an arrow a const holds (constArrowOf)
	}
	statement := f.NewFunctionDeclaration(f.NewModifierList(modifiers), nil, name, nil, parameters, nil, nil, body)
	tx.EmitContext().SetOriginal(statement, node)
	statement.Loc = node.Loc
	return statement
}

// bodyStatements returns bodys statements, or none for an arrows
// expression body.
func bodyStatements(body *ast.Node) []*ast.Node {
	if body == nil || !ast.IsBlock(body) {
		return nil
	}
	return body.Statements()
}
