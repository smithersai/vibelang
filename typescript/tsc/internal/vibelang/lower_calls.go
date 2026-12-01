package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// The lowering's names, runtime references and running calls.

// namespaceImport returns `import * as name from "module"`.
func (tx *lowering) namespaceImport(name *ast.IdentifierNode, module string) *ast.Node {
	f := tx.Factory()
	declaration := f.NewImportDeclaration(
		nil, /*modifiers*/
		f.NewImportClause(ast.KindUnknown, nil /*name*/, f.NewNamespaceImport(name)),
		f.NewStringLiteral(module, ast.TokenFlagsNone),
		nil, /*attributes*/
	)
	ast.SetParentInChildren(declaration)
	return declaration
}

// fileName returns a new name for a binding the lowering adds to the file's
// top level: base when neither the file nor another generated name uses it,
// else base_1, base_2, ... A FileLevel name would be checked against the
// file's identifiers only, so it could take the name a module declaration's
// hoisted import (modules.go) generated, and the file would declare it twice.
func (tx *lowering) fileName(base string) *ast.IdentifierNode {
	return tx.Factory().NewUniqueNameEx(base, printer.AutoGenerateOptions{Flags: printer.GeneratedIdentifierFlagsOptimistic})
}

// effectName returns the local name bound to effect's Effect module.
func (tx *lowering) effectName() *ast.IdentifierNode {
	if tx.effect == nil {
		// "Effect" when the file does not use that name, else "Effect_1", ...
		tx.effect = tx.fileName("Effect")
	}
	return tx.effect
}

// visitThrowStatement turns `throw e` into `return yield* Effect.fail(e)`
// (D46): the thrown value is an expected failure, and the return keeps
// TypeScript's narrowing after the throw in the generated code.
func (tx *lowering) visitThrowStatement(node *ast.Node) *ast.Node {
	f := tx.Factory()
	callee := f.NewPropertyAccessExpression(tx.effectName(), nil /*questionDotToken*/, f.NewIdentifier("fail"), ast.NodeFlagsNone)
	fail := f.NewCallExpression(
		callee,
		nil, /*questionDotToken*/
		nil, /*typeArguments*/
		f.NewNodeList([]*ast.Node{tx.Visitor().VisitNode(node.Expression())}),
		ast.NodeFlagsNone,
	)
	statement := f.NewReturnStatement(f.NewYieldExpression(f.NewToken(ast.KindAsteriskToken), fail))
	tx.EmitContext().SetOriginal(statement, node)
	statement.Loc = node.Loc
	return statement
}

// runtimeMember returns `runtime.name`, where runtime is the local name
// bound to vibelang-runtime.
func (tx *lowering) runtimeMember(name string) *ast.Node {
	if tx.runtime == nil {
		tx.runtime = tx.fileName("runtime")
	}
	return tx.Factory().NewPropertyAccessExpression(tx.runtime, nil /*questionDotToken*/, tx.Factory().NewIdentifier(name), ast.NodeFlagsNone)
}

// succeedByName makes `Effect.succeed(value)` with value's source range: the
// printer emits the comments after a list's last element unless it ends
// where its parent does, which would move the next statement's comment into
// the call.
func (tx *lowering) succeedByName(value *ast.Node) *ast.Node {
	f := tx.Factory()
	succeed := f.NewCallExpression(f.NewPropertyAccessExpression(tx.effectName(), nil, f.NewIdentifier("succeed"), ast.NodeFlagsNone), nil, nil, f.NewNodeList([]*ast.Node{value}), ast.NodeFlagsNone)
	succeed.Loc = value.Loc
	return succeed
}

// runtimeCall makes `runtime.name(arguments...)`.
func (tx *lowering) runtimeCall(name string, arguments ...*ast.Node) *ast.Node {
	return tx.Factory().NewCallExpression(tx.runtimeMember(name), nil /*questionDotToken*/, nil /*typeArguments*/, tx.Factory().NewNodeList(arguments), ast.NodeFlagsNone)
}

// visitRunningCall turns `f(x)` into `yield* f(x)`.
func (tx *lowering) visitRunningCall(node *ast.Node) *ast.Node {
	var call *ast.Node
	if catchExpressionOf(node) != nil && inlineCatchLeft(node.Arguments()[0]) {
		f := tx.Factory()
		head := f.NewCallExpression(tx.visit(node.Arguments()[0]), nil, nil, f.NewNodeList(nil), ast.NodeFlagsNone)
		value := f.NewYieldExpression(f.NewToken(ast.KindAsteriskToken), head)
		call = tx.runtimeCall("$catch", value, tx.visit(node.Arguments()[1]))
	} else if fiberHelper(node) == "$forConcurrent" && len(node.Arguments()) == 3 {
		call = tx.concurrentForCall(node) // its limit runs before its items (order.go)
	} else if name := tryOperationName(node); name == "try.all" || name == "try.allSettled" {
		call = tx.nativeTryAllCall(node)
	} else if name == "try.race" || name == "try.any" {
		f := tx.Factory()
		args := []*ast.Node{tx.Visitor().VisitNode(node.Arguments()[0])}
		var namespace *ast.IdentifierNode
		var method string
		switch {
		case isWorkflowBody(effectCodeOwner(node)):
			namespace, method = tx.moduleNamespace("vibelang-runtime/experimental/Durable"), "raceSteps"
			if name == "try.any" {
				args = append(args, f.NewKeywordExpression(ast.KindTrueKeyword))
			}
		case name == "try.any":
			namespace, method = tx.effectName(), "raceAll"
		default:
			namespace, method = tx.effectName(), "raceAllFirst"
		}
		callee := f.NewPropertyAccessExpression(namespace, nil, f.NewIdentifier(method), ast.NodeFlagsNone)
		call = f.UpdateCallExpression(node.AsCallExpression(), callee, node.QuestionDotToken(), nil, f.NewNodeList(args), node.Flags)
	} else if isNativeFork(node) {
		f := tx.Factory()
		fork := f.NewPropertyAccessExpression(tx.effectName(), nil, f.NewIdentifier("forkChild"), ast.NodeFlagsNone)
		call = f.NewCallExpression(fork, nil, nil, f.NewNodeList([]*ast.Node{tx.visit(node.Arguments()[0])}), ast.NodeFlagsNone)
	} else if isForkOwner(node) {
		call = tx.forkOwnerCall(node)
	} else if fiberHelper(node) == "$join" && len(node.Arguments()) == 1 {
		f := tx.Factory()
		join := f.NewPropertyAccessExpression(tx.moduleNamespace("effect/Fiber"), nil, f.NewIdentifier("join"), ast.NodeFlagsNone)
		call = f.NewCallExpression(join, nil, nil, f.NewNodeList([]*ast.Node{tx.visit(node.Arguments()[0])}), ast.NodeFlagsNone)
	} else if operand := tryOperand(node); operand != nil {
		call = tx.Visitor().VisitNode(operand) // try e runs e: yield* e (try.go)
	} else {
		call = tx.Visitor().VisitEachChild(node)
	}
	run := tx.Factory().NewYieldExpression(tx.Factory().NewToken(ast.KindAsteriskToken), call)
	tx.EmitContext().SetOriginal(run, node)
	if node.Flags&ast.NodeFlagsVibeLangTry != 0 || isTryCall(node) {
		tx.EmitContext().SetSourceMapRange(run, node.Loc)
	}
	return run
}
