package vibelang

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/transformers"
)

// lowering rewrites one .vibe file so it runs on Effect 4. It runs before the
// TypeScript transforms, which then erase types and convert modules as usual.
// A function that the plan marks as an Effect becomes an Effect.fnUntraced
// generator, and each call in it that the plan marks as running becomes a
// yield*:
//
//	export function greet(name: string) {
//	  Console.log(`hello, ${name}`)
//	  return name.length
//	}
//
// becomes
//
//	import * as Effect from "effect/Effect"
//	export function greet(arg) {
//	  return Effect.fnUntraced(function* greet(name: string) {
//	    yield* Console.log(`hello, ${name}`)
//	    return name.length
//	  }).apply(this, arguments)
//	}
type lowering struct {
	matchPropertyCaches map[*ast.Node]*ast.Node
	bindingSentinel     *ast.IdentifierNode // private lexical-pattern TDZ identity, created once per module

	ffiCache    string             // where the native sources of FFI imports are built (ffi_emit.go)
	ffi         *ffiEmit           // this emit's built libraries and output path; nil outside an emit
	sqlDecoding map[*ast.Node]bool // SQL template tags whose decode step is being written (sql_decode.go)
	// ffiBindings holds the bindings of the file's FFI imports, which stand
	// with the module's imports (ffi_emit.go).
	ffiBindings []*ast.Node

	jsx     core.JsxEmit // native .tsx output names follow the project JSX mode
	rewrite bool         // rewriteRelativeImportExtensions: source specifiers name their output, as in TypeScript
	transformers.Transformer
	plan         *plan
	effect       *ast.IdentifierNode // local name for effect's Effect module, imported on first use
	runtime      *ast.IdentifierNode // local name for vibelang-runtime, imported on first use
	inEffect     bool                // visiting code that runs inside a lowered generator
	frame        *frame              // the generator being emitted while inEffect
	eagerWeight  int                 // charge for the native frame whose cycle calls are being emitted
	eagerCaches  []*ast.Node         // private, lazy cross-module native entries
	eagerEscapes bool                // the native body must restore published state on exit
	eagerBudget  *ast.Node           // remaining budget passed between native cycle members
	rawPlain     bool                // the original JS body used across synchronous callback boundaries
	rawCallbacks bool                // nested callbacks of a plain cycle retain their original JS recursion
	imports      []namedImport       // named imports the lowering adds, such as a @throws class
	commonJS     bool                // the file is emitted as CommonJS, which has no import.meta (entry.go) and reads imported plain variants from the module (plain_lower.go)

	// scopes maps each Scope region's block to the name of its Scope (scopes_lower.go).
	scopes map[*ast.Node]*ast.Node

	// modules maps an effect module, such as effect/Stream, to the local name
	// of its namespace import.
	modules     map[string]*ast.IdentifierNode
	moduleOrder []string

	// topicNames maps a pipe that keeps its left side's value in a variable
	// to that variable's name where the lowering is; rebinding marks the
	// function being lowered inside an arrow function that rebinds them
	// (pipes_lower.go).
	topicNames map[*ast.Node]*ast.IdentifierNode
	rebinding  map[*ast.Node]bool

	// frames records the super and arguments references of the file's
	// functions, which a generator the lowering introduces cannot bind
	// (frames_lower.go).
	frames frameReferences

	// fresh names the bindings the lowering introduces (hygiene.go).
	fresh freshNames

	// chainGuards holds the ?. links of optional chains that a test before
	// the chain covers (chains_lower.go).
	chainGuards map[*ast.Node]*chainGuard
}

func newLowering(opts *transformers.TransformOptions, file *ast.SourceFile) *transformers.Transformer {
	if !isVibeLangFile(file) {
		return nil
	}
	tx := &lowering{
		matchPropertyCaches: parser.MatchPropertyCaches(file),
		plan:                planFile(opts.EmitResolver, file),
		jsx:                 opts.CompilerOptions.Jsx,
		rewrite:             opts.CompilerOptions.RewriteRelativeImportExtensions.IsTrue(),
		frames:              findFrameReferences(file),
		fresh:               freshNames{file: file},
		ffiCache:            ffiCacheDir(opts.CompilerOptions, file),
		ffi:                 ffiEmitState(opts.EmitStates),
		commonJS:            opts.GetEmitModuleFormatOfFile != nil && opts.GetEmitModuleFormatOfFile(file) == core.ModuleKindCommonJS,
	}
	return tx.NewTransformer(tx.visit, opts.Context)
}

func (tx *lowering) visit(node *ast.Node) *ast.Node {
	// Moved defaults are stored ahead of the source body, but still run at
	// the call. Visit their complete subtree as native parameter code;
	// nested source callables establish their own lowering context.
	if tx.inEffect && inParameterListOf(node, enclosingFunction(node)) {
		saved := tx.inEffect
		tx.inEffect = false
		defer func() { tx.inEffect = saved }()
	}

	if decode, ok := tx.plan.sqlDecodes[node]; ok && !tx.sqlDecoding[node] {
		return tx.visitSqlDecodedTag(node, decode) // VIP-80 (sql_decode.go)
	}
	if cache := tx.matchPropertyCaches[node]; cache != nil {
		return tx.visitCachedPatternRead(node, cache)
	}
	if replacement := tx.plan.schemaGenerics[node]; replacement != nil {
		return tx.visit(replacement)
	}
	if module := tx.plan.collisionModules[node]; module != "" && ast.IsPropertyAccessExpression(node) {
		return tx.moduleNamespace(module)
	}
	if tx.frames.binders[node] {
		return tx.hoistFrameReferences(node, tx.visitSource(node)) // super and arguments (frames_lower.go)
	}
	if tx.plan.classAliases[node] {
		return tx.classAlias(node, tx.visitSource(node)) // a shadowed failure class (trust_lower.go)
	}
	return tx.visitSource(node)
}

// visitSource lowers node, a node of the .vibe file or one the lowering made.
func (tx *lowering) visitSource(node *ast.Node) *ast.Node {
	if pipes := tx.plan.topicClosures[node]; len(pipes) != 0 && !tx.rebinding[node] {
		return tx.visitTopicClosure(node, pipes)
	}
	visited := tx.visitNode(node)
	if ast.IsVariableStatement(node) {
		for _, declaration := range node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
			if parser.VibeLangDoHeadBinding(declaration) != nil {
				// A never-initialized head cell is scaffolding, not the source
				// declaration with the same name in another lexical scope.
				tx.generated(visited)
				break
			}
		}
	}
	if ast.IsForStatement(node) && ast.IsForStatement(visited) {
		visited = tx.resetIsBindingIteration(node, visited)
	}
	return visited
}

func (tx *lowering) visitNode(node *ast.Node) *ast.Node {
	if tx.plan.isBindingDeclarations[node] {
		return tx.visitIsBindingDeclaration(node)
	}
	if ast.IsShorthandPropertyAssignment(node) && tx.plan.isBindingReferences[node.Name()] != nil {
		return tx.visitIsBindingShorthand(node)
	}
	if tx.plan.isBindingReferences[node] != nil {
		return tx.visitIsBindingReference(node)
	}
	if link := tx.guardedLink(node); link != nil {
		return tx.visitGuardedChain(node, link) // a ?. before a yield (chains_lower.go)
	}
	switch {
	case node.Kind == ast.KindClassStaticBlockDeclaration && node.Flags&ast.NodeFlagsReparsed != 0:
		return tx.generated(tx.Visitor().VisitEachChild(node))
	case len(parser.VibeLangMatchCacheBindings(node)) != 0:
		return tx.visitMatchCacheBlock(node, parser.VibeLangMatchCacheBindings(node))
	case parser.VibeLangMatchCacheCondition(node) != nil:
		return tx.visitMatchCacheCondition(node, parser.VibeLangMatchCacheCondition(node))
	case doPropertyKey(node) != nil:
		// const $do_k1 = k converts k where it stands, as [k] would
		// (parser/vibelang_do.go).
		d := node.AsVariableDeclaration()
		key := tx.generated(tx.runtimeCall("$propertyKey", tx.visit(d.Initializer)))
		return tx.Factory().UpdateVariableDeclaration(d, tx.visit(d.Name()), d.ExclamationToken, d.Type, key)
	case doSpreadCopy(node) != nil:
		// ...$do_s1 spreads the items a spread before a do produced where
		// it stood (parser/vibelang_do.go); iterating the generated array
		// would read Array.prototype[Symbol.iterator].
		items := tx.generated(tx.runtimeCall("$spreadItems", tx.visit(doSpreadCopy(node))))
		spread := tx.Factory().NewSpreadElement(items)
		tx.EmitContext().SetOriginal(spread, node)
		spread.Loc = node.Loc
		return spread
	case doBindingMethod(node) != nil:
		bound := tx.generated(tx.runtimeCall("$bindMethod", tx.visit(doBindingMethod(node)), tx.visit(node.Arguments()[0])))
		tx.EmitContext().SetOriginal(bound, node)
		bound.Loc = node.Loc
		return bound
	case tx.plan.fieldlessErrorConstructors[node]:
		result := lowerFieldlessErrorConstructor(tx.Factory(), node)
		tx.EmitContext().SetOriginal(result, node)
		return result
	case tx.chainGuards[node] != nil:
		return tx.visitGuardedLink(node)
	case tx.plan.unreachable[node]:
		return nil // the $noMatch of a match D209 proves exhaustive (D294, match_lower.go)
	case tx.plan.checked[node] != nil:
		return tx.visitCheckedArm(node, tx.plan.checked[node])
	case node.Kind == ast.KindSourceFile:
		return tx.visitSourceFile(node.AsSourceFile())
	case platformImport(node) != nil:
		// A platform import names the entry's platform and loads nothing (D312,
		// entry.go), so it is elided as an import type is.
		return tx.EmitContext().NewNotEmittedStatement(node)
	case isFfiImport(node):
		return tx.visitFfiImport(node) // VIP-81 (ffi_emit.go)
	case node.Kind == ast.KindImportDeclaration && tx.plan.workers[node] != nil:
		return tx.visitWorkerImport(node) // VIP-57 (worker_imports.go)
	case node.Kind == ast.KindImportDeclaration || node.Kind == ast.KindExportDeclaration:
		return tx.visitImportOrExport(node)
	case isPipe(node):
		return tx.visitPipe(node)
	case isTopic(node):
		return tx.visitTopic(node)
	case node.Kind == ast.KindCallExpression && tx.plan.hatches[node] != (hatchForm{}):
		return tx.visitHatchCall(node)
	case node.Kind == ast.KindCallExpression && tx.plan.variantTests[node] != "":
		return tx.visitVariantTest(node, tx.plan.variantTests[node]) // a data variant's pattern (data_lower.go)
	case node.Kind == ast.KindCallExpression && tx.plan.builtinTests[node] != (builtinTest{}):
		return tx.visitBuiltinTest(node, tx.plan.builtinTests[node]) // String, Option.None (match_builtins.go)
	case isPatternCall(node, "$is") || isPatternCall(node, "$extract"):
		return tx.visitPatternReceiver(node)
	// A provide block may own using resources. Provision alone does not
	// create a fiber owner; regionStatements lowers an explicit using region.
	case tx.inEffect && isProvideBlock(node):
		return tx.visitProvideBlock(node)
	// An interruption block may also own using resources.
	// Keep its mask outside its Scope region; regionStatements lowers that
	// region inside the masked closure.
	case tx.inEffect && (maskWord(node) != "" || isDeferBlock(node)):
		return tx.visitMaskOrDeferBlock(node) // uninterruptible { ... } or defer ... (defer.go)
	case tx.inEffect && tx.plan.scoped(node):
		return tx.visitScoped(node)
	case tx.plan.chainedCatches[node]:
		// (a catch h) catch k: the outer catch runs the Effect a catch h gives.
		f := tx.Factory()
		flatten := f.NewPropertyAccessExpression(tx.effectName(), nil, f.NewIdentifier("flatten"), ast.NodeFlagsNone)
		return f.NewCallExpression(flatten, nil, nil, f.NewNodeList([]*ast.Node{tx.Visitor().VisitEachChild(node)}), ast.NodeFlagsNone)
	case trySettledLiteral(node) != nil:
		return tx.visitTrySettledLiteral(node)
	case isInvocation(node) && tx.inEffect && tx.plan.runsCall(node):
		return tx.visitRunningCall(node)
	case isTryCall(node):
		return tx.visitTry(node) // try e passed by name passes e (try.go)
	case isInvocation(node) && tx.inEffect && tx.plan.trusted[node] != nil:
		return tx.visitTrustedCall(node)
	case tx.plan.recording[node] != "":
		return tx.visitAcquisitionReference(node) // Effect's acquireRelease, as the runtime's (D401, scopes_lower.go)
	case node.Kind == ast.KindPropertyAccessExpression && tx.inEffect && tx.plan.looksUp(node):
		return tx.visitServiceLookup(node)
	case node.Kind == ast.KindPropertyAccessExpression && tx.plan.aliases[node] != "":
		return tx.visitModuleAlias(node)
	case node.Kind == ast.KindClassDeclaration && tx.plan.hasKey(node):
		return tx.visitServiceClass(node)
	case tx.inEffect && isHandleStatement(node):
		return nil // retired handler syntax is diagnosed, never lowered to continuations
	case node.Flags&ast.NodeFlagsVibeLangBindingCleanup != 0 && (node.Kind == ast.KindTryStatement || node.Kind == ast.KindThrowStatement):
		// Keep generated iterator cleanup in the current generator. Source children
		// still lower normally; the catch/rethrow and finally stay JavaScript's.
		return tx.Visitor().VisitEachChild(node)
	case tx.inEffect && node.Kind == ast.KindTryStatement:
		return tx.visitTryStatement(node)
	case maskMarkerWord(node) != "" || exitBindingOf(node) != nil:
		return nil // the marker of an interruption block, or finally (exit)'s binding (primitives.go)
	case isFailureTest(node):
		return tx.visitFailureTest(node)
	case isProvideLayer(node):
		return nil // visitProvideBlock lowers the layer expression itself
	case isClauseBinding(node):
		return nil // retired handler syntax has no lowered clause bindings
	case tx.inEffect && node.Kind == ast.KindThrowStatement:
		return tx.visitThrowStatement(node)
	case tx.inEffect && tx.frame.clause && node.Kind == ast.KindReturnStatement && tx.plan.tailResumeOf(node.Expression()) != nil:
		return tx.visitTailResumeReturn(node)
	case tx.inEffect && tx.frame.clause && node.Kind == ast.KindCallExpression && tx.plan.resumes[node] != "" && tx.plan.isTailResumeBody(node):
		return tx.tailResumeCall(node)
	case tx.inEffect && node.Kind == ast.KindYieldExpression:
		return tx.visitYield(node)
	case tx.inEffect && node.Kind == ast.KindForOfStatement && tx.plan.streamLoops[node]:
		return tx.visitStreamLoop(node)
	case tx.inEffect && node.Kind == ast.KindLabeledStatement && tx.plan.streamLoops[node.AsLabeledStatement().Statement]:
		return tx.visitStreamLoop(node.AsLabeledStatement().Statement) // $forOf takes the label
	case tx.inEffect && (node.Kind == ast.KindReturnStatement || ast.IsBreakOrContinueStatement(node)):
		return tx.visitJump(node)
	case tx.inEffect && isJumpTarget(node):
		return tx.visitJumpTarget(node)
	case tx.inEffect && tx.frame.region != nil && varList(node) != nil:
		return tx.visitVar(node)
	case node.Kind == ast.KindCallExpression && tx.plan.wireOrders[node] != nil:
		return tx.visitWireCall(node)
	case tx.plan.producers[node]:
		lowered := tx.visitProducer(node)
		if node.Kind == ast.KindMethodDeclaration && node.Parent != nil && ast.IsObjectLiteralExpression(node.Parent) {
			return tx.visitObjectMemberName(lowered)
		}
		return lowered
	case node.Kind == ast.KindFunctionDeclaration && tx.plan.isEffect(node):
		return tx.visitEffectFunctionDeclaration(node)
	case node.Kind == ast.KindMethodDeclaration && tx.plan.isEffect(node):
		lowered := tx.lowerMethod(node)
		if node.Parent != nil && ast.IsObjectLiteralExpression(node.Parent) {
			return tx.visitObjectMemberName(lowered)
		}
		return lowered
	case tx.inEffect && catchLeftHoldsTry(node) && !inlineCatchLeft(node):
		return tx.visitCatchLeftValue(node)
	case tx.plan.heads[node]:
		return tx.visitServiceHead(node)
	case tx.plan.isEffect(node):
		return tx.lowerFunction(node)
	case tx.plan.isProgram(node):
		return tx.lowerProgram(node)
	case node.Kind == ast.KindHeritageClause && node.AsHeritageClause().Token == ast.KindExtendsKeyword && ast.IsClassLike(node.Parent):
		// Enter the source context again after visiting the class boundary.
		// Its body stays plain; its base (and schema-error codecs) can yield.
		saved := tx.inEffect
		tx.inEffect = inEffectCode(node)
		defer func() { tx.inEffect = saved }()
	case node.Parent != nil && (classMemberNameChild(node.Parent, node) || classDecoratorChild(node.Parent, node)):
		// A computed member name or a decorator runs where its class is defined.
		saved := tx.inEffect
		tx.inEffect = inEffectCode(node)
		defer func() { tx.inEffect = saved }()
	case isFunctionBoundary(node):
		saved := tx.inEffect
		tx.inEffect = false
		defer func() { tx.inEffect = saved }()
		if ast.IsFunctionLike(node) && node.Parent != nil && ast.IsObjectLiteralExpression(node.Parent) {
			return tx.visitObjectMemberBoundary(node, saved)
		}
	}
	return tx.Visitor().VisitEachChild(node)
}

// visitCatchLeftValue lowers the left side of a catch that holds a try where
// it stands, in the enclosing Effect, and passes the catch a function that
// gives its value: ((value) => () => value)(left).
func (tx *lowering) visitCatchLeftValue(node *ast.Node) *ast.Node {
	f := tx.Factory()
	value := tx.Visitor().VisitNode(node.Body())
	name := f.NewUniqueName("value")
	parameter := f.NewParameterDeclaration(nil /*modifiers*/, nil /*dotDotDotToken*/, name, nil /*questionToken*/, nil /*type*/, nil /*initializer*/)
	give := tx.generated(f.NewParenthesizedExpression(tx.arrow([]*ast.Node{parameter}, tx.arrow(nil, name))))
	return f.NewCallExpression(give, nil /*questionDotToken*/, nil /*typeArguments*/, f.NewNodeList([]*ast.Node{value}), ast.NodeFlagsNone)
}

func (tx *lowering) visitSourceFile(file *ast.SourceFile) *ast.Node {
	visited := tx.reachIntrinsics(tx.Visitor().VisitEachChild(file.AsNode()))
	tx.markProgramArrows(visited)
	imports := preludeImports(&tx.Factory().NodeFactory, tx.plan.prelude)
	if tx.plan.matcherInitialization {
		f := tx.Factory()
		initialization := f.NewImportDeclaration(nil, nil, f.NewStringLiteral(generatedRuntimeModule, ast.TokenFlagsNone), nil)
		imports = append([]*ast.Node{initialization}, imports...)
	}

	if tx.effect != nil {
		imports = append(imports, tx.namespaceImport(tx.effect, "effect/Effect"))
	}
	if tx.runtime != nil {
		imports = append(imports, tx.namespaceImport(tx.runtime, generatedRuntimeModule))
	}
	for _, module := range tx.moduleOrder {
		imports = append(imports, tx.namespaceImport(tx.modules[module], module))
	}
	imports = append(imports, tx.namedImportDeclarations()...)
	if len(imports) == 0 {
		return visited
	}
	if tx.commonJS {
		for i, declaration := range imports {
			imports[i] = requireNamedImports(&tx.Factory().NodeFactory, declaration)
		}
	}
	imports = append(imports, tx.ffiBindings...) // after the runtime's import, before the source's statements
	if tx.bindingSentinel != nil {
		f := tx.Factory()
		declaration := f.NewVariableDeclaration(tx.bindingSentinel, nil, nil, nil)
		imports = append(imports, f.NewVariableStatement(nil, f.NewVariableDeclarationList(f.NewNodeList([]*ast.Node{declaration}), ast.NodeFlagsNone)))
	}
	if len(tx.eagerCaches) != 0 {
		imports = append(imports, tx.Factory().NewVariableStatement(nil, tx.Factory().NewVariableDeclarationList(tx.Factory().NewNodeList(tx.eagerCaches), ast.NodeFlagsNone)))
	}
	// The list keeps the source range, from whose end the printer emits the
	// comments after the last statement.
	statements := tx.Factory().NewNodeList(append(imports, visited.Statements()...))
	statements.Loc = visited.AsSourceFile().Statements.Loc
	return tx.Factory().UpdateSourceFile(visited.AsSourceFile(), statements, visited.AsSourceFile().EndOfFileToken)
}

// moduleNamespace returns the local name of the namespace import of module,
// such as effect/Stream, which the lowering adds on first use under a free
// name: Stream, or Stream_1 when the file binds Stream.
func (tx *lowering) moduleNamespace(module string) *ast.IdentifierNode {
	if tx.modules == nil {
		tx.modules = map[string]*ast.IdentifierNode{}
	}
	if name, ok := tx.modules[module]; ok {
		return name
	}
	base := module[strings.LastIndex(module, "/")+1:]
	if slices.Contains(tx.plan.prelude, base) && !tx.fresh.spelled(base) {
		base += "$module"
	}
	name := tx.fileName(base)
	tx.modules[module] = name
	tx.moduleOrder = append(tx.moduleOrder, module)
	return name
}
