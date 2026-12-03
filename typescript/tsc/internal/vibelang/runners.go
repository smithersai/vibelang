package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangmapper"
)

// Calling an effect function constructs an Effect value. Modules and plain
// JavaScript contexts may hold those values; explicit runners start fibers.
//
// A runner may be called only where no fiber runs the code: at a module's top
// level, in an async function, and in a plain callback that such a place
// passes to a TypeScript function, such as a describe body or a framework's
// route handler. Anywhere else it would start a new root with an empty
// Context, outside the caller's structured concurrency (EK1005):
//
//	function refreshAll(ids: ReadonlyArray<string>) {
//	  for (const id of ids) Effect.runFork(() => refresh(id))   // EK1005
//	}
//
// The compiler knows runners by the declarations their calls resolve to.

// effectRootRunners are the runners that effect's Effect module exports and
// that start their program with an empty Context.
var effectRootRunners = []string{"runPromise", "runPromiseExit", "runSync", "runSyncExit", "runFork", "runCallback"}

// effectContextRunners are their *With forms, which take a Context.
var effectContextRunners = []string{"runPromiseWith", "runPromiseExitWith", "runSyncWith", "runSyncExitWith", "runForkWith", "runCallbackWith"}

// managedRuntimeRunners are the run methods of effect's ManagedRuntime.
var managedRuntimeRunners = []string{"runPromise", "runPromiseExit", "runSync", "runSyncExit", "runFork", "runCallback"}

// runnerKind tells a test registration from a runner that starts a program or
// creates a runtime boundary.
type runnerKind uint8

const (
	notRunner runnerKind = iota
	programRunner
	testRunner
	managedRuntimeMaker
)

// ek1005ManagedRuntime is EK1005 for ManagedRuntime.make inside an Effect,
// service, or layer boundary. {0} is the call, {1} the enclosing boundary.
var ek1005ManagedRuntime = EK1005.With("{0} creates a new ManagedRuntime, but {1} already runs inside an Effect boundary.")

// runnerOf reports whether call calls a runner, and which kind: Effect's
// run functions and their *With forms, ManagedRuntime's make and run methods,
// NodeRuntime.runMain, BunRuntime.runMain and BrowserRuntime.runMain, and
// @effect/vitest's it.effect
// and it.live with their modifiers, .each, and .prop forms, and layer(…).
func runnerOf(c *checker.Checker, call *ast.Node) runnerKind {
	if isEffectFunction(c, call.Expression(), "ManagedRuntime", "make") {
		return managedRuntimeMaker
	}
	d, ok := calleeIdentity(c, call)
	switch {
	case !ok:
		return notRunner
	case d.pkg == "effect" && d.module == "ManagedRuntime" && d.name == "make":
		return managedRuntimeMaker
	case d.pkg == "effect" && d.module == "Effect" && d.owner.Kind == ast.KindVariableDeclaration && slices.Contains(effectContextRunners, d.name):
		// Effect.runPromiseWith(context) returns a runner and starts nothing;
		// applying that runner to a program, whose signature is the one the
		// declared type returns, starts one.
		if signatureDeclaration(c, call).Parent == d.owner {
			return notRunner
		}
		return programRunner
	case d.pkg == "effect" && d.module == "ManagedRuntime" && d.container == "ManagedRuntime" && slices.Contains(managedRuntimeRunners, d.name),
		isRootRunnerIdentity(d):
		return programRunner
	case d.pkg == "@effect/vitest":
		switch {
		case d.owner.Kind == ast.KindInterfaceDeclaration && d.name == "Test",
			d.container == "Tester" && (d.name == "each" || d.name == "prop"),
			d.name == "layer" && (d.container == "" || d.container == "MethodsNonLive" || d.container == "Methods"):
			return testRunner
		}
	}
	return notRunner
}

// isRootRunner reports whether call calls a runner whose program starts with
// an empty Context, so the program must need no service (D27): Effect's run
// functions, but not their *With forms, and NodeRuntime.runMain,
// BunRuntime.runMain and BrowserRuntime.runMain.
func isRootRunner(c *checker.Checker, call *ast.Node) bool {
	d, ok := calleeIdentity(c, call)
	return ok && isRootRunnerIdentity(d)
}

// isContextRunner reports whether call invokes a runner returned by Effect's
// *With forms (such as Effect.runForkWith(services)(program)), which carries a
// captured Context across a synchronous callback boundary.
func isContextRunner(c *checker.Checker, call *ast.Node) bool {
	d, ok := calleeIdentity(c, call)
	return ok && d.pkg == "effect" && d.module == "Effect" && d.owner.Kind == ast.KindVariableDeclaration &&
		slices.Contains(effectContextRunners, d.name) && signatureDeclaration(c, call).Parent != d.owner
}

func isRootRunnerIdentity(d identity) bool {
	switch {
	case d.pkg == "effect" && d.module == "Effect":
		return d.owner.Kind == ast.KindVariableDeclaration && slices.Contains(effectRootRunners, d.name)
	case d.pkg == "@effect/platform-node" && d.module == "NodeRuntime", d.pkg == "@effect/platform-bun" && d.module == "BunRuntime",
		d.pkg == "@effect/platform-browser" && d.module == "BrowserRuntime":
		return d.name == "runMain"
	}
	return false
}

// isTestRegistration reports whether call registers a test with
// @effect/vitest's it.effect or it.live, or a modifier of them, whose
// program a test fiber runs.
func isTestRegistration(c *checker.Checker, call *ast.Node) bool {
	d, ok := calleeIdentity(c, call)
	return ok && d.pkg == "@effect/vitest" && d.owner.Kind == ast.KindInterfaceDeclaration && d.name == "Test"
}

// identity names the declaration that a call resolves to.
type identity struct {
	pkg       string    // the package that declares it, such as "effect"
	module    string    // its module in the package, such as "Effect"
	container string    // the interface, class, or namespace that declares it, or ""
	name      string    // its name
	owner     *ast.Node // the declaration
}

// calleeIdentity returns the identity of the declaration whose signature
// call resolves to.
func calleeIdentity(c *checker.Checker, call *ast.Node) (identity, bool) {
	owner := ownerOf(signatureDeclaration(c, call))
	if owner == nil {
		return identity{}, false
	}
	file := ast.GetSourceFileOfNode(owner)
	return identity{pkg: packageOf(c, file), module: moduleOf(file), container: containerName(owner), name: declarationName(owner), owner: owner}, true
}

func init() {
	fileChecks = append(fileChecks, checkProgramStarts)
}

// checkProgramStarts reports EK1005 when code already running in a fiber, or
// inside a service or layer body, calls a root runner or ManagedRuntime.make
// instead of composing the Effect. Synchronous parameter initializers, class
// fields, and static blocks run outside any fiber (VIP-1, D282) where try and
// fork.detached are invalid, so they follow effectCodeOwner; service and layer
// bodies are checked explicitly because runtime boundaries belong outside them.
func checkProgramStarts(c *checker.Checker, file *ast.SourceFile) {
	a := analyzerFor(c)
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsCallExpression(node) {
			if kind := runnerOf(c, node); kind != notRunner && !isRunnerCallee(c, node) && !inHatch(node) {
				if owner := effectCodeOwner(node); owner != nil && a.isEffect(owner) {
					reportNestedRunner(c, file, node, runningFunctionName(owner), kind)
				} else if boundary := enclosingServiceOrLayerBoundary(c, node); boundary != "" && !(owner != nil && isContextRunner(c, node)) {
					reportNestedRunner(c, file, node, boundary, kind)
				}
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// enclosingServiceOrLayerBoundary returns the name of the enclosing service
// declaration or layer body if node sits inside one, or "" otherwise.
func enclosingServiceOrLayerBoundary(c *checker.Checker, node *ast.Node) string {
	for child, parent := node, node.Parent; parent != nil; child, parent = parent, parent.Parent {
		if ast.IsClassLike(parent) && (declarationWord(parent) == "service" || classKindOf(parent) != ordinaryClass) {
			if parent.Name() != nil {
				return "service " + parent.Name().Text()
			}
			return "this service"
		}
		if ast.IsCallExpression(parent) && child != parent.Expression() && isLayerBodyCall(c, parent) {
			if name := declaredName(parent); name != "" {
				return "layer " + name
			}
			return "this layer"
		}
	}
	return ""
}

// isLayerBodyCall reports whether call constructs a Layer from a body or
// service implementation (either a layer declaration lowered by the parser or
// a Layer.effect / scoped / sync / succeed / suspend / unwrap call).
func isLayerBodyCall(c *checker.Checker, call *ast.Node) bool {
	callee := call.Expression()
	if callee.Flags&ast.NodeFlagsReparsed != 0 && ast.IsPropertyAccessExpression(callee) && callee.Name().Text() == "effect" {
		return true
	}
	return isEffectFunction(c, callee, "Layer",
		"effect", "scoped", "sync", "succeed", "suspend",
		"unwrap", "unwrapEffect", "effectContext", "effectDiscard",
		"syncContext", "succeedContext",
	)
}

// isTryOperationElement reports whether node is an element of the array
// literal a try operation takes, try.all [a(), b()]: the literal is built
// natively, in element order, with a spread element iterated once, as
// Effect.all([a(), b()]) builds it (VIP-18, decided detail 252), so an
// element that calls a function holds the Effect the call gives instead of
// running it or deferring it in Effect.suspend.
func isTryOperationElement(node *ast.Node) bool {
	array := node.Parent
	if array == nil || array.Kind != ast.KindArrayLiteralExpression {
		return false
	}
	for array.Parent != nil && ast.IsParenthesizedExpression(array.Parent) {
		array = array.Parent
	}
	return tryOperationName(array.Parent) != ""
}

// holdsProgram recognizes a declared Effect const at any scope (D269),
// or a contextual Effect field (D265). Only its initializer is held;
// operands retain D147's ordinary parameter positions.
func holdsProgram(c *checker.Checker, expr *ast.Node) bool {
	if !isVibeLangFile(ast.GetSourceFileOfNode(expr)) || inHatch(expr) {
		return false
	}
	// D269 holds declared consts at every scope; D262's module case remains included.
	if decl := vibelangmapper.HeldConstDeclaration(expr); decl != nil {
		return isEffectType(c, c.GetTypeFromTypeNode(decl.Type()))
	}
	node := expr
	for node.Parent != nil && ast.IsParenthesizedExpression(node.Parent) {
		node = node.Parent
	}
	if isTryOperationElement(node) {
		return true
	}
	decl := node.Parent
	if decl == nil || !ast.IsPropertyAssignment(decl) || decl.Initializer() != node {
		return false
	}
	// An await operation's element is a program by syntax, never a held
	// field (D377): its call runs inside that program.
	if awaitLiteralOperation(node) != nil {
		return false
	}
	return holdsField(c, node, decl)
}

// holdsField recognizes D265's contextual Effect field: node, the
// initializer of decl, a property assignment, holds its program. The legacy
// recorder also asks it about an await operation's fields, which held their
// calls through VibeLang 0.0.10.
func holdsField(c *checker.Checker, node, decl *ast.Node) bool {
	return isEffectType(c, c.GetContextualTypeForObjectLiteralElement(decl, checker.ContextFlagsSignature))
}

// isRunnerCallee reports whether call is the callee of a runner call, as
// Effect.runPromiseWith(context) is in Effect.runPromiseWith(context)(program):
// the outer call is the one to report.
func isRunnerCallee(c *checker.Checker, call *ast.Node) bool {
	parent := call.Parent
	return parent != nil && ast.IsCallExpression(parent) && parent.Expression() == call && runnerOf(c, parent) != notRunner
}

// reportNestedRunner reports EK1005 for call, a runner or ManagedRuntime.make
// inside code a fiber runs, or inside a service or layer body.
func reportNestedRunner(c *checker.Checker, file *ast.SourceFile, call *ast.Node, boundaryName string, kind runnerKind) {
	runner := nodeText(file, call.Expression())
	if kind == managedRuntimeMaker {
		d := report(c, call.Expression(), ek1005ManagedRuntime, runner, boundaryName)
		note(d, "Create ManagedRuntime.make outside effect functions, services, and layers, at the application boundary.")
		return
	}
	d := report(c, call.Expression(), EK1005, runner, boundaryName)
	if kind == testRunner {
		note(d, "Register tests at the module's top level, or in a describe callback.")
		return
	}
	program := "…"
	if arguments := call.Arguments(); len(arguments) > 0 {
		program = nodeText(file, arguments[0])
	}
	// A root outlives the fiber that started it; a fork would not (D408).
	note(d, "Run the Effect here with try {0}, or detach it to let it outlive this fiber: fork.detached {0}", program)
}

// runningFunctionName names fn, the function a fiber runs, for EK1005.
func runningFunctionName(fn *ast.Node) string {
	if name := functionName(fn); name != "" {
		return name
	}
	return "the enclosing function"
}

// plainCodeName names node, a constructor, accessor or class static block, in
// a diagnostic: "the constructor of Port", "get value", "the static block of
// Port".
func plainCodeName(node *ast.Node) string {
	file := ast.GetSourceFileOfNode(node)
	switch node.Kind {
	case ast.KindGetAccessor:
		return "get " + nodeText(file, node.Name())
	case ast.KindSetAccessor:
		return "set " + nodeText(file, node.Name())
	}
	what := "the constructor"
	if node.Kind == ast.KindClassStaticBlockDeclaration {
		what = "the static block"
	}
	if class := node.Parent; class != nil && class.Name() != nil {
		return what + " of " + nodeText(file, class.Name())
	}
	return what + " of this class"
}
