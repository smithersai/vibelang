package vibelang

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// Synchronous VibeLang code never throws (Will, 2026-10-31: "If you throw in
// vibelang itself in a sync function that's an error."). A throw statement is
// EK0401 everywhere except in effect code, where it is Effect.fail, and in an
// async function, where it rejects the Promise (decided detail 251):
//
//	function check(id: string) {
//	  if (!id) throw new Error("no id")      // EK0401
//	}
//	effect function load(id: string) {
//	  if (!id) throw new NotFound({ id })    // Effect.fail
//	}
//
// Every throw counts, caught by its own try statement or not. A call known to
// throw, such as JSON.parse(text), is EK0401 too, unless it stands in the try
// block of a try statement with a catch clause in the same function, or in
// a function literal whose throws belong to the call it is passed to
// (throwsBelongToCall). A throw expression and a do block are the throw
// statement they hold: the arrow the
// parser writes for them (parser/vibelang_blocks.go) belongs to the code
// around it. Code that must throw a JavaScript exception moves to a module block,
// whose body is TypeScript (modules.go), with @throws on each function.

var (
	// throwOutsideEffect is EK0401's text for a throw in synchronous code.
	throwOutsideEffect = EK0401.With("A 'throw' is not allowed outside effect code: synchronous VibeLang code never throws. Make the function 'effect' (its 'throw' becomes 'Effect.fail'), or keep JavaScript's throw in a 'module' block with '@throws' on the function.")
	// throwAtTopLevel is EK0401's text for a throw at a module's top level.
	throwAtTopLevel = EK0401.With("A 'throw' is not allowed at the top level of a VibeLang module. Run it in an 'effect' function, or move the code to a 'module' block, whose throw is JavaScript's.")
	// throwingCallOutsideEffect is EK0401's text for a call known to throw in
	// synchronous code. {0} is the callee, {1} what it throws.
	throwingCallOutsideEffect = EK0401.With("'{0}' may throw '{1}', and synchronous VibeLang code never throws. Make the function 'effect' and run the call with 'try Effect.try(() => …)', or move the code to a 'module' block with '@throws' on the function.")
)

func init() {
	fileChecks = append(fileChecks, checkThrowsOutsideEffect)
}

// checkThrowsOutsideEffect reports EK0401 at each throw statement of file
// that runs in synchronous code outside effect code.
func checkThrowsOutsideEffect(c *checker.Checker, file *ast.SourceFile) {
	a := analyzerFor(c)
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if parser.IsVibeLangModuleDeclaration(node) {
			return false // a module block's body is TypeScript
		}
		// Iterator cleanup rethrows are compiler machinery, never source throws.
		if node.Kind == ast.KindThrowStatement && node.Flags&ast.NodeFlagsVibeLangBindingCleanup == 0 && !isSynthesizedCatchRethrow(node) {
			if home := a.plainHomeOf(node); home != nil {
				if home.Kind == ast.KindSourceFile {
					report(c, node, throwAtTopLevel)
				} else {
					report(c, node, throwOutsideEffect)
				}
			}
		}
		if failures := a.knownThrows(node); failures != nil {
			if home := a.plainHomeOf(node); home != nil && !a.throwsBelongToCall(home, node) {
				if ast.IsFunctionLike(home) && (isMarkedEffect(home) || isProducer(home)) && inParameterListOf(node, home) {
					report(c, node, foreignCallInEffectParameters, nodeText(file, ast.GetInvokedExpression(node)))
				} else {
					report(c, node, throwingCallOutsideEffect, nodeText(file, ast.GetInvokedExpression(node)), knownThrowsText(c, node, failures))
				}
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// isSynthesizedCatchRethrow reports whether node is the rethrow the parser
// writes for a typed catch clause (vibelangCatchChain). It isn't in the source:
// the retired clause reports EK2105 or EK2112 for itself.
func isSynthesizedCatchRethrow(node *ast.Node) bool {
	operand := node.Expression()
	return node.Flags&ast.NodeFlagsReparsed != 0 && ast.IsIdentifier(operand) && operand.Flags&ast.NodeFlagsReparserTransformedLiteral != 0
}

// knownThrows returns what node, a call, new or tagged template, is known to throw
// when nothing catches it: the failures its callee's contract lists, a
// written @throws on a .ts or .d.ts declaration or a built-in's shipped
// annotation, such as JSON.parse's SyntaxError. A call in the try block of a
// try statement with a catch clause in the same function can't throw out of
// it (DESIGN.md, 2026-10-31 correction), so it has none, and so does a call
// with no contract: its throwing is unknown, and it stays an ordinary call.
// A written @throws {unknown} is a contract: the call may throw unknown.
// VibeLang callables carry no thrown types (trustES).
func (a *analyzer) knownThrows(node *ast.Node) []*checker.Type {
	if !ast.IsCallExpression(node) && !ast.IsNewExpression(node) && !ast.IsTaggedTemplateExpression(node) || inCatchingTry(node) {
		return nil
	}
	// A super(...) call runs the base class constructor, so its contract
	// applies as to any call; a constructor is plain code.
	if ast.IsCallExpression(node) && ast.IsImportCall(node) {
		return nil
	}
	t := callTrust(a.checker, node)
	if a.performsEffectful(node) {
		return nil
	}
	// An effectful callable throws never: its written @throws does not apply
	// (chapter 3, Effectful callables). An explicit trusted value keeps its list.
	if !t.value && returnsEffectful(a.checker, node) {
		return nil
	}
	if bound, written := foreignThrowsContract(a.checker, node); written && bound == "" {
		return nil
	}
	if t.unknown || t.unreachable != "" {
		// a written @throws {unknown} says the call may throw anything, an
		// affirmative contract; no tag at all stays an ordinary call (detail
		// 255). A written @throws naming no class, such as {"default"}, is a
		// contract other than never too: the call is known to throw.
		return []*checker.Type{a.checker.GetUnknownType()}
	}
	if len(t.failures) == 0 {
		return nil
	}
	types := make([]*checker.Type, 0, len(t.failures))
	for _, f := range t.failures {
		types = append(types, f.t)
	}
	return types
}

// throwsBelongToCall reports whether home, the plain code a call known to
// throw sits in, is inside a function literal passed where throws are
// admitted: the code Effect.try or Effect.tryPromise wraps, a retired try(…)
// hatch's function, a Promise executor, or an argument whose parameter type has a @throws call signature.
// Only the literal's own activation runs inside that call: a function nested
// in it, whether it is returned, stored, passed on or called in place, is its
// own plain code and keeps its own check (PREVIEW-5), since a returned
// callback runs after Effect.try has finished. A throw statement in such a
// literal is still EK0401.
func (a *analyzer) throwsBelongToCall(home, site *ast.Node) bool {
	// An effectful callback's defaults run before its program exists and keep
	// their strict parameter contract even when a wrapper invokes the callback.
	if ast.IsFunctionLike(home) && (isMarkedEffect(home) || isProducer(home)) && inParameterListOf(site, home) {
		return false
	}

	// Calling a generator creates an iterator; its body runs later, outside
	// the wrapper's activation. Parameter initialization still runs at call time.
	if ast.GetFunctionFlags(home)&ast.FunctionFlagsGenerator != 0 && !inParameterListOf(site, home) {
		return false
	}
	if home != nil && ast.IsMethodDeclaration(home) {
		return isAdmittedWrappedCode(a.checker, home)
	}
	return ast.IsFunctionExpressionOrArrowFunction(home) && (isAdmittedWrappedCode(a.checker, home) || isRetiredHatchFunction(a.checker, home) || admitsThrows(a.checker, home))
}

// isAdmittedWrappedCode checks a wrapper's selected signature or written
// callback contract, including callable alternatives and options properties.
// The name Effect alone supplies no contract.
func isAdmittedWrappedCode(c *checker.Checker, fn *ast.Node) bool {
	if call, path := throwingCallbackOwner(c, fn); call != nil && isAdmittingTryForwarding(c, call, path) {
		return true
	}

	// Resolve the invoked API before inspecting its spelling. Only its thunk
	// position admits throws; a catch mapper keeps its plain-code contract.
	if call, path := throwingCallbackOwner(c, fn); call != nil && len(path) != 0 && path[0].argument == 0 &&
		(len(path) == 1 || len(path) == 2 && path[1].property == "try") &&
		ast.IsCallExpression(call) && isAdmittingTryCall(c, call) {
		return true
	}

	if !isWrappedCode(fn) {
		return false
	}
	contextual := c.GetContextualType(fn, checker.ContextFlagsNone)
	if contextual == nil {
		return false
	}
	for _, member := range unionMembers(contextual) {
		for _, signature := range c.GetSignaturesOfType(member, checker.SignatureKindCall) {
			if decl := signature.Declaration(); decl != nil {
				for _, host := range jsdocHosts(decl) {
					if !hasThrowsTag(host) {
						continue
					}
					failures, _, unknown := throwsOf(c, host)
					if unknown || len(failures) != 0 {
						return true
					}
				}
			}
		}
	}
	return false
}

// throwingCallbackOwner retains statically named computed options properties.
// The key expression still executes in its own surrounding code.
func throwingCallbackOwner(c *checker.Checker, fn *ast.Node) (*ast.Node, []pathStep) {
	return ownerCallWithPropertyName(fn, func(name *ast.Node) (string, bool) {
		if ast.IsIdentifier(name) || ast.IsStringLiteral(name) || ast.IsNumericLiteral(name) {
			return name.Text(), true
		}
		if !ast.IsComputedPropertyName(name) {
			return "", false
		}
		key := c.GetTypeAtLocation(name.AsComputedPropertyName().Expression)
		if key == nil || !checker.IsTypeUsableAsPropertyName(key) {
			return "", false
		}
		return checker.GetPropertyNameFromType(key), true
	})
}

// isAdmittingTryCall retains source alternatives before TypeScript can reduce
// structurally compatible functions to one type. Written callable types remain
// authoritative; inferred constants retain each original value's contract.
func isAdmittingTryCall(c *checker.Checker, call *ast.Node) bool {
	if !isExportOf(c, call, "effect", "Effect", []string{"try_", "try", "tryPromise"}) {
		return false
	}
	return isAdmittingTryValue(c, call.Expression(), nil, map[*ast.Node]bool{})
}

// isAdmittingTryForwarding follows the native Function methods without giving
// similarly named methods or other callback positions a wrapper contract.
func isAdmittingTryForwarding(c *checker.Checker, call *ast.Node, path []pathStep) bool {
	if !ast.IsCallExpression(call) || len(path) == 0 || path[0].argument != 1 {
		return false
	}
	callee := ast.SkipParentheses(call.Expression())
	method := ""
	if ast.IsPropertyAccessExpression(callee) {
		method = callee.Name().Text()
	} else if ast.IsElementAccessExpression(callee) {
		key := c.GetTypeAtLocation(callee.AsElementAccessExpression().ArgumentExpression)
		if key == nil || !checker.IsTypeUsableAsPropertyName(key) {
			return false
		}
		method = checker.GetPropertyNameFromType(key)
	} else {
		return false
	}
	if method != "call" && method != "apply" {
		return false
	}
	owner := ownerOf(signatureDeclaration(c, call))
	if owner == nil || declarationName(owner) != method || !isLibFile(c, ast.GetSourceFileOfNode(owner)) ||
		!isAdmittingTryValue(c, callee.Expression(), nil, map[*ast.Node]bool{}) {
		return false
	}
	thunk := path[1:]
	if method == "apply" {
		array := ast.SkipOuterExpressions(call.Arguments()[1], ast.OEKParentheses|ast.OEKAssertions)
		if !ast.IsArrayLiteralExpression(array) || len(array.AsArrayLiteralExpression().Elements.Nodes) != 1 ||
			len(thunk) == 0 || !thunk[0].element {
			return false
		}
		thunk = thunk[1:]
	}
	return len(thunk) == 0 || len(thunk) == 1 && thunk[0].property == "try"
}

func isAdmittingTryValue(c *checker.Checker, expression *ast.Node, properties []string, seen map[*ast.Node]bool) bool {
	expression = ast.SkipParentheses(expression)
	if expression == nil || seen[expression] {
		return false
	}
	seen[expression] = true
	defer delete(seen, expression)
	if ast.IsNonNullExpression(expression) || ast.IsSatisfiesExpression(expression) || ast.IsExpressionWithTypeArguments(expression) {
		return isAdmittingTryValue(c, expression.Expression(), properties, seen)
	}
	if ast.IsConditionalExpression(expression) {
		value := expression.AsConditionalExpression()
		return isAdmittingTryValue(c, value.WhenTrue, properties, seen) && isAdmittingTryValue(c, value.WhenFalse, properties, seen)
	}
	if ast.IsBinaryExpression(expression) {
		binary := expression.AsBinaryExpression()
		switch binary.OperatorToken.Kind {
		case ast.KindCommaToken, ast.KindEqualsToken:
			return isAdmittingTryValue(c, binary.Right, properties, seen)
		case ast.KindBarBarToken, ast.KindAmpersandAmpersandToken, ast.KindQuestionQuestionToken:
			return isAdmittingTryValue(c, binary.Left, properties, seen) && isAdmittingTryValue(c, binary.Right, properties, seen)
		default:
			return false
		}
	}
	if ast.IsArrayLiteralExpression(expression) && len(properties) != 0 {
		position, err := strconv.Atoi(properties[0])
		if err != nil || position < 0 {
			return false
		}
		for index, element := range expression.AsArrayLiteralExpression().Elements.Nodes {
			if ast.IsSpreadElement(element) {
				return false
			}
			if index == position {
				return isAdmittingTryValue(c, element, properties[1:], seen)
			}
		}
		return false
	}
	if ast.IsObjectLiteralExpression(expression) && len(properties) != 0 {
		return isAdmittingTryObjectProperty(c, expression, properties, seen)
	}
	if ast.IsPropertyAccessExpression(expression) || ast.IsElementAccessExpression(expression) {
		name := ""
		if ast.IsPropertyAccessExpression(expression) {
			name = expression.Name().Text()
		} else {
			key := c.GetTypeAtLocation(expression.AsElementAccessExpression().ArgumentExpression)
			if key == nil || !checker.IsTypeUsableAsPropertyName(key) {
				return false
			}
			name = checker.GetPropertyNameFromType(key)
		}
		return isAdmittingTryValue(c, expression.Expression(), append([]string{name}, properties...), seen)
	}
	if ast.IsCallExpression(expression) {
		// Native bind with only thisArg retains the invoked function's contract.
		callee := ast.SkipParentheses(expression.Expression())
		declaration := signatureDeclaration(c, expression)
		owner := ownerOf(declaration)
		method := ""
		if ast.IsPropertyAccessExpression(callee) {
			method = callee.Name().Text()
		} else if ast.IsElementAccessExpression(callee) {
			key := c.GetTypeAtLocation(callee.AsElementAccessExpression().ArgumentExpression)
			if key != nil && checker.IsTypeUsableAsPropertyName(key) {
				method = checker.GetPropertyNameFromType(key)
			}
		}
		if len(expression.Arguments()) != 1 || method != "bind" ||
			owner == nil || declarationName(owner) != "bind" ||
			!isLibFile(c, ast.GetSourceFileOfNode(owner)) {
			return false
		}
		return isAdmittingTryValue(c, callee.Expression(), properties, seen)
	}
	if ast.IsIdentifier(expression) {
		symbol := c.GetSymbolAtLocation(expression)
		if parent := expression.Parent; parent != nil && ast.IsShorthandPropertyAssignment(parent) && parent.Name() == expression {
			symbol = c.GetShorthandAssignmentValueSymbol(parent)
		}

		if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
			symbol = c.GetAliasedSymbol(symbol)
		}
		if symbol != nil {
			for _, decl := range symbol.Declarations() {
				if ast.IsVariableDeclaration(decl) && decl.Type() == nil && decl.Initializer() != nil {
					if !ast.IsVarConst(decl) {
						return false
					}
					return isAdmittingTryValue(c, decl.Initializer(), properties, seen)
				}
				if ast.IsBindingElement(decl) {
					root := ast.GetRootDeclaration(decl)
					if !ast.IsVariableDeclaration(root) || !ast.IsVarConst(root) || root.Initializer() == nil {
						return false
					}
					// Preserve the existing direct object-binding contract, including
					// defaults whose source property already identifies the wrapper.
					if root.Type() == nil && decl.Parent.Parent == root && ast.IsObjectBindingPattern(decl.Parent) {
						name := decl.AsBindingElement().PropertyName
						if name == nil {
							name = decl.Name()
						}
						if ast.IsIdentifier(name) || ast.IsStringLiteral(name) {
							return isAdmittingTryValue(c, root.Initializer(), append([]string{name.Text()}, properties...), seen)
						}
					}
					path, ok := admittingTryBindingPath(c, decl, root)
					if !ok {
						return false
					}
					if root.Type() != nil {
						return isAdmittingTryType(c, c.GetTypeAtLocation(expression), properties, seen)
					}
					return isAdmittingTryValue(c, root.Initializer(), append(path, properties...), seen)
				}
			}
		}
	}
	return isAdmittingTryType(c, c.GetTypeAtLocation(expression), properties, seen)
}

// Follow the last possible writer of an object property. A spread preserves
// the wrapper's contract when it supplies that property; an unrelated spread
// cannot erase it. Optional and indexed writers may overwrite an earlier
// value, so they cannot establish an unconditional wrapper origin.
func isAdmittingTryObjectProperty(c *checker.Checker, object *ast.Node, properties []string, seen map[*ast.Node]bool) bool {
	members := object.AsObjectLiteralExpression().Properties.Nodes
	for index := len(members) - 1; index >= 0; index-- {
		member := members[index]
		if ast.IsSpreadAssignment(member) {
			value := c.GetTypeAtLocation(member.Expression())
			if value == nil {
				return false
			}
			if property := c.GetPropertyOfType(c.GetApparentType(value), properties[0]); property != nil {
				if property.Flags()&ast.SymbolFlagsOptional != 0 {
					return false
				}
				return isAdmittingTryValue(c, member.Expression(), properties, seen)
			}
			if value.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 || len(c.GetIndexInfosOfType(value)) != 0 {
				return false
			}
			continue
		}
		name := member.Name()
		if name == nil {
			return false
		}
		key := ""
		if ast.IsIdentifier(name) || ast.IsStringLiteral(name) || ast.IsNumericLiteral(name) {
			key = name.Text()
		} else if ast.IsComputedPropertyName(name) {
			typeOfKey := c.GetTypeAtLocation(name.AsComputedPropertyName().Expression)
			if typeOfKey == nil || !checker.IsTypeUsableAsPropertyName(typeOfKey) {
				return false
			}
			key = checker.GetPropertyNameFromType(typeOfKey)
		} else {
			return false
		}
		if key != properties[0] {
			continue
		}
		if ast.IsPropertyAssignment(member) {
			return isAdmittingTryValue(c, member.Initializer(), properties[1:], seen)
		}
		if ast.IsShorthandPropertyAssignment(member) {
			return isAdmittingTryValue(c, member.Name(), properties[1:], seen)
		}
		return false
	}
	return false
}

func isAdmittingTryType(c *checker.Checker, value *checker.Type, properties []string, seen map[*ast.Node]bool) bool {
	if value == nil {
		return false
	}
	for _, member := range unionMembers(value) {
		// A nullish alternative cannot invoke the supplied thunk.
		if member.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined|checker.TypeFlagsVoid) != 0 {
			continue
		}
		if len(properties) != 0 {
			property := c.GetPropertyOfType(c.GetApparentType(member), properties[0])
			if property == nil {
				return false
			}
			followed := false
			for _, decl := range property.Declarations() {
				if ast.IsShorthandPropertyAssignment(decl) {
					if !isAdmittingTryValue(c, decl.Name(), properties[1:], seen) {
						return false
					}
					followed = true
					break
				}

				if ast.IsPropertyAssignment(decl) || ast.IsPropertyDeclaration(decl) && decl.Type() == nil && decl.Initializer() != nil {
					if !isAdmittingTryValue(c, decl.Initializer(), properties[1:], seen) {
						return false
					}
					followed = true
					break
				}
				if ast.IsGetAccessorDeclaration(decl) && decl.Type() == nil {
					return false
				}
			}
			if !followed && !isAdmittingTryType(c, c.GetTypeOfPropertyOfType(member, properties[0]), properties[1:], seen) {
				return false
			}
			continue
		}
		signatures := c.GetSignaturesOfType(member, checker.SignatureKindCall)
		if len(signatures) == 0 {
			return false
		}
		for _, signature := range signatures {
			for signature.Target() != nil {
				signature = signature.Target()
			}
			owner := ownerOf(signature.Declaration())
			if owner == nil || !slices.Contains([]string{"try_", "try", "tryPromise"}, declarationName(owner)) {
				return false
			}
			file := ast.GetSourceFileOfNode(owner)
			if moduleOf(file) != "Effect" || packageOf(c, file) != "effect" {
				return false
			}
		}
	}
	return true
}

// isRetiredHatchFunction reports whether fn is the function of a retired
// try(…) hatch. The hatch is EK4616, whose fix writes fn as Effect.try's
// thunk, so a call known to throw in fn belongs to that call and is not
// reported a second time.
func isRetiredHatchFunction(c *checker.Checker, fn *ast.Node) bool {
	n := fn
	for n.Parent != nil && (ast.IsParenthesizedExpression(n.Parent) || ast.IsBinaryExpression(n.Parent) && n.Parent.AsBinaryExpression().OperatorToken.Kind == ast.KindCommaToken) {
		n = n.Parent
	}
	call := n.Parent
	if !isTryCall(call) {
		return false
	}
	arguments := retiredTryArguments(c, tryOperand(call))
	return len(arguments) > 0 && ast.SkipParentheses(arguments[0]) == fn
}

// isIntrinsicPromiseConstruction recognizes the selected native construct
// signature, so parentheses, aliases and superclass calls keep the executor
// contract without granting it to a user-defined constructor named Promise.
func isIntrinsicPromiseConstruction(c *checker.Checker, call, decl *ast.Node) bool {
	return (ast.IsNewExpression(call) || ast.IsSuperCall(call)) &&
		decl != nil && decl.Kind == ast.KindConstructSignature &&
		decl.Parent != nil && decl.Parent.Kind == ast.KindInterfaceDeclaration &&
		declarationName(decl.Parent) == "PromiseConstructor" &&
		isLibFile(c, ast.GetSourceFileOfNode(decl))
}

// admitsThrows reports whether fn, a function literal, is an argument whose
// parameter admits throws: the executor of the global Promise, or a parameter
// whose function type's call signature carries a @throws other than never.
// A rest parameter's element, or a tuple-rest member, is the parameter of the
// arguments in its positions.
func admitsThrows(c *checker.Checker, fn *ast.Node) bool {
	if call, index, ok := inlineTupleCallbackInvocation(c, fn); ok {
		return admitsCallbackPosition(c, fn, call, index, true)
	}
	node := fn
	for parent := callbackValueParent(node); parent != nil; parent = callbackValueParent(node) {
		node = parent
	}
	call := node.Parent
	if call != nil && call.Kind == ast.KindTemplateSpan {
		template := call.Parent
		if template != nil && template.Kind == ast.KindTemplateExpression {
			call = template.Parent
		}
	}
	if call == nil || !ast.IsCallExpression(call) && !ast.IsNewExpression(call) && !ast.IsTaggedTemplateExpression(call) {
		return false
	}
	index := slices.Index(rethrowsCallArguments(call), node)
	if index < 0 {
		return false
	}
	return admitsCallbackPosition(c, fn, call, index, false)
}

func admitsCallbackPosition(c *checker.Checker, fn, call *ast.Node, index int, runtimePosition bool) bool {
	signature := c.GetResolvedSignature(call)
	if signature == nil {
		return false
	}
	if isIntrinsicPromiseConstruction(c, call, signature.Declaration()) ||
		index == 0 && isIntrinsicPromiseTry(c, signature.Declaration()) {
		return true
	}
	// The argument's effective parameter type: a fixed parameter's, a rest
	// array's element, or the tuple-rest member at the argument's position
	// (PREVIEW-10). A position no parameter covers is any, with no signature.
	for _, member := range unionMembers(c.GetTypeAtPosition(signature, index)) {
		for _, target := range c.GetSignaturesOfType(member, checker.SignatureKindCall) {
			decl := target.Declaration()
			if decl == nil {
				continue
			}
			for _, host := range jsdocHosts(decl) {
				if !hasThrowsTag(host) {
					continue
				}
				failures, _, unknown := throwsOf(c, host)
				if unknown || len(failures) != 0 {
					return true
				}
			}
		}
	}
	// Effectful parameter initialization keeps its own stricter contract.
	// Generator bodies are excluded at their source site by throwsBelongToCall.
	if isMarkedEffect(fn) {
		return false
	}
	// An effectful callable cannot synchronously throw, including while its
	// parameters are initialized. Rethrows does not relax that own contract.
	if signature := c.GetSignatureFromDeclaration(fn); signature != nil && isEffectfulType(c, c.GetReturnTypeOfSignature(signature)) {
		return false
	}
	// A parameter named by @rethrows admits anything: what the literal throws
	// belongs to the call (003 Plain code never throws; rethrows_known.go).
	if runtimePosition {
		return rethrowsRuntimeArgument(c, call, index)
	}
	return rethrowsArgument(c, call, index)
}

// plainHomeOf returns the synchronous code outside effect code that node
// runs in, or nil when node runs in effect code, in an async function, or in
// a module block. The code is a function, a class field or static block, or
// the source file for a module's top level. A parameter list runs before the
// function's Effect exists, so it is plain code even in an effect function;
// an ordinary async function's parameter list rejects its Promise instead,
// and an async generator's runs at the call.
func (a *analyzer) plainHomeOf(node *ast.Node) *ast.Node {
	inParameters := false
	for n := throwContextParent(node); n != nil; n = throwContextParent(n) {
		switch {
		case parser.IsVibeLangModuleDeclaration(n):
			return nil
		case n.Kind == ast.KindParameter:
			inParameters = true
		case n.Kind == ast.KindSourceFile, n.Kind == ast.KindPropertyDeclaration, n.Kind == ast.KindClassStaticBlockDeclaration:
			return n
		case ast.IsFunctionLike(n):
			if isProgramArrow(n) && !isMarkedEffect(n) {
				continue // a throw or do expression, a match arm, or a catch expression's side
			}
			inParameters = inParameters || inParameterListOf(node, n)
			flags := ast.GetFunctionFlags(n)
			async := flags&ast.FunctionFlagsAsync != 0
			if inParameters {
				if async && flags&ast.FunctionFlagsGenerator == 0 {
					return nil
				}
				return n
			}
			if async || a.runsAsEffect(n) {
				return nil
			}
			return n
		}
	}
	return nil
}

// runsAsEffect reports whether fn's body is effect code: fn is marked effect,
// or the analyzer compiles it to an Effect. A plain catch handler is plain
// whatever its body holds: its syntax decides its kind (VIP-5).
func (a *analyzer) runsAsEffect(fn *ast.Node) bool {
	if isMarkedEffect(fn) {
		return true
	}
	if isCatchHandlerOf(fn) || !isLowerable(fn) {
		return false
	}
	return a.isEffect(fn)
}

// typeListText returns the union of types as TypeScript writes it, or "never"
// for none.
// knownThrowsText names what a call known to throw throws. A written
// @throws type that names no class, such as {typeof sentinel} or {"default"},
// makes the call known to throw unknown; the message shows the written
// contract, as EK0403 does, rather than unknown. A contract that names a type
// parameter, @throws {T}, shows the type this call gives it: RangeError for
// call<RangeError>(), not T.
func knownThrowsText(c *checker.Checker, node *ast.Node, failures []*checker.Type) string {
	if len(failures) == 1 && failures[0] == c.GetUnknownType() {
		if t := callTrust(c, node); !t.unknown && strings.TrimSpace(t.unreachable) != "" {
			if bound, written := foreignThrowsContract(c, node); written && bound != "" {
				return bound
			}
			return strings.TrimSpace(t.unreachable)
		}
	}
	return typeListText(c, failures)
}

func typeListText(c *checker.Checker, types []*checker.Type) string {
	if len(types) == 0 {
		return "never"
	}
	return c.TypeToString(c.GetUnionType(types))
}

// A nested constant binding follows its object keys and array positions back
// to the root initializer. Defaults and rest bindings can select other values.
func admittingTryBindingPath(c *checker.Checker, binding, root *ast.Node) ([]string, bool) {
	var path []string
	for binding != root {
		if !ast.IsBindingElement(binding) || binding.Initializer() != nil || binding.AsBindingElement().DotDotDotToken != nil {
			return nil, false
		}
		pattern := binding.Parent
		if pattern == nil {
			return nil, false
		}
		key := ""
		if ast.IsArrayBindingPattern(pattern) {
			key = strconv.Itoa(slices.Index(pattern.AsBindingPattern().Elements.Nodes, binding))
		} else if ast.IsObjectBindingPattern(pattern) {
			name := binding.AsBindingElement().PropertyName
			if name == nil {
				name = binding.Name()
			}
			if ast.IsIdentifier(name) || ast.IsStringLiteral(name) || ast.IsNumericLiteral(name) {
				key = name.Text()
			} else if ast.IsComputedPropertyName(name) {
				value := c.GetTypeAtLocation(name.AsComputedPropertyName().Expression)
				if value == nil || !checker.IsTypeUsableAsPropertyName(value) {
					return nil, false
				}
				key = checker.GetPropertyNameFromType(value)
			} else {
				return nil, false
			}
		} else {
			return nil, false
		}
		path = append([]string{key}, path...)
		binding = pattern.Parent
	}
	return path, true
}
