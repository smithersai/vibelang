package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// A call to foreign TypeScript code needs a failure contract (VIP-4, VIP-27;
// supersedes legacy package-trust history D5, D22, D23, D51 where bare calls
// reported EK4401). Nothing in a plain function's type says whether it throws,
// so each kind of callee has a rule:
//
//	formatName(user)          // plain TypeScript: EK0403 without a boundary
//	parsePortTrusted(text)    // @throws {PortError} (or legacy @vibelang trusted): PortError joins E
//	JSON.parse(text)          // a built-in listing SyntaxError: wrap in Effect.try
//	Option.some(1)            // pinned effect export typed never: no wrapper needed
//	Option.getOrThrow(o)      // pinned effect export typed Error: wrap in Effect.try
//	Effect.try(() => legacyParse(text))   // a boundary: plain calls are allowed inside
//
// The foreign-call gate applies only to code a fiber runs: a module's top level, and the
// plain callbacks it passes to TypeScript functions, are JavaScript, where an
// exception fails the module's import or the caller's callback (VIP-4; legacy D51).

// trustKind is the trust level of a call's callee.
type trustKind uint8

const (
	trustUnknown  trustKind = iota // no declaration to judge, as for a callee of type any
	trustES                        // VibeLang code, or a parameter of a .vibe function
	trustEffect                    // an export of the pinned effect package (VIP-4; legacy D22, D261)
	trustBuiltin                   // a JavaScript built-in that TypeScript's lib files declare (VIP-4; legacy D5)
	trustTagged                    // a declaration with a legacy @vibelang trusted tag (retired by VIP-4/VIP-27; legacy D23)
	trustPlatform                  // a platform package such as @types/node, which EK4402 reports
	trustForeign                   // any other function: EK0403 outside a boundary
)

// trust is what VibeLang knows about calling one callee.
type trust struct {
	declaration *ast.Node // the tagged declaration, retained for legacy D249 migration edits
	kind        trustKind
	failures    []failure // the exceptions that are expected failures, which join E
	promise     bool      // the call returns a Promise
	unreachable string    // a @throws type that names no class, as written
	value       bool      // the callee is a legacy trusted(impl, [Errors]) value (retired by VIP-4/VIP-27; legacy D514)
	unknown     bool      // a written @throws {unknown} or {any}: an affirmative may-throw contract, unlike no tag (detail 255)
}

// failure is a class whose instances a call throws as expected failures.
type failure struct {
	name   string        // the class's name
	class  *ast.Symbol   // the class, a value the generated code tests with instanceof
	t      *checker.Type // its instances' type, which joins E
	global bool          // a global class such as SyntaxError, which needs no import
}

// trustState is what one checker remembers about trust.
type trustState struct {
	calls      map[*ast.Node]*trust // call -> its callee's trust
	boundaries map[*ast.Node]bool   // lambda -> it is a callback of a boundary
}

type trustStateKey struct{}

func trustOf(c *checker.Checker) *trustState {
	return c.ExtensionState(trustStateKey{}, func() any {
		return &trustState{calls: map[*ast.Node]*trust{}, boundaries: map[*ast.Node]bool{}}
	}).(*trustState)
}

// callTrust returns the trust level of call's callee.
func callTrust(c *checker.Checker, call *ast.Node) *trust {
	s := trustOf(c)
	if t, ok := s.calls[call]; ok {
		return t
	}
	t := computeTrust(c, call)
	s.calls[call] = t
	return t
}

func computeTrust(c *checker.Checker, call *ast.Node) *trust {
	if call.Flags&ast.NodeFlagsVibeLangProof != 0 {
		return &trust{kind: trustES} // a proof statement, which runs nothing (VIP-43, proofs.go)
	}
	if failures, ok := trustedValueFailures(c, ast.GetInvokedExpression(call)); ok {
		return &trust{kind: trustTagged, failures: failures, value: true}
	}
	decl := signatureDeclaration(c, call)
	if decl == nil {
		if _, native := ffiNativeFunction(c, ast.GetInvokedExpression(call)); native {
			// VIP-81: a function a native source import binds is VibeLang's
			// own binding, as a `foreign` block's `pure fn` is.
			return &trust{kind: trustES}
		}
		if sig := c.GetResolvedSignature(call); sig != nil {
			result := c.GetReturnTypeOfSignature(sig)
			if result.Flags()&checker.TypeFlagsAny != 0 && result.AsIntrinsicType().IntrinsicName() == "error" {
				return &trust{kind: trustES} // TypeScript owns the invalid call.
			}
		}
		// Erased callable types have no signature contract. Even a VibeLang
		// parameter of type any or Function throws unknown (VIP-4).
		return &trust{kind: trustUnknown}
	}
	if isParameterCall(c, call) {
		return &trust{kind: trustES}
	}
	file := ast.GetSourceFileOfNode(decl)
	if isVibeLangFile(file) {
		return &trust{kind: trustES}
	}
	// A const that re-exports a library function with the tag trusts it (D23),
	// so the tag on what the callee names wins over the library's declaration.
	candidates := foreignCallBindingCandidates(c, call, true)
	if isLibFile(c, file) {
		return tagged(c, call, candidates, builtinTrust(c, call, decl))
	}
	if module, ok := pinnedEffectModule(c, file); ok {
		return tagged(c, call, candidates, effectTrust(c, call, decl, module))
	}
	if isEffectUIPackage(packageOf(c, file)) {
		return tagged(c, call, append(candidates, decl), effectUITrust(c, call, decl))
	}
	switch pkg := packageOf(c, file); {
	case isTrustedPackage(c, ast.GetSourceFileOfNode(call), pkg):
		return tagged(c, call, candidates, &trust{kind: trustEffect})
	case isPlatformPackage(pkg):
		return tagged(c, call, candidates, &trust{kind: trustPlatform})
	}
	candidates = append(candidates, decl)

	// The declaring file alone decides: an import through an Effect package
	// that re-exports another package's function, or a value a trusted call
	// returned, grants nothing (VIP-4, amended 2026-11-02, clarified
	// 2026-11-10). vitest's expect and assert, which @effect/vitest
	// re-exports, carry no @throws, so they throw unknown:
	//
	//	import { assert, expect } from "@effect/vitest"
	//	expect(n).toBe(1)                          // EK0403
	//	try Effect.try(() => expect(n).toBe(1))    // ok: fails with UnknownError
	return tagged(c, call, candidates, &trust{kind: trustForeign, promise: returnsPromise(c, call)})
}

// trustedValueFailures returns the classes that callee, a value of the
// runtime's Trusted<F, Errors>, lists as its expected failures, and false
// when callee is not such a value (D514). trusted(impl, [Errors]) returns one
// plain function, which carries the classes as [$errors]; its type says
// which. Only a name, or a module's member, bound by a const whose type is
// written or whose initializer calls trusted is read, so asking never checks
// an arbitrary expression while its call's trust is being computed.
func trustedValueFailures(c *checker.Checker, callee *ast.Node) ([]failure, bool) {
	symbol := trustedValueSymbol(c, callee)
	if symbol == nil {
		return nil, false
	}
	errors := trustedErrorsProperty(c, c.GetTypeOfSymbol(symbol))
	if errors == nil {
		return nil, false
	}
	list := c.GetTypeOfSymbol(errors)
	if list == nil || !checker.IsTupleType(list) {
		return nil, true
	}
	var failures []failure
	for _, element := range c.GetTypeArguments(list) {
		// A class's static side, or a built-in's constructor interface such
		// as SyntaxErrorConstructor: the instances' type names the class.
		symbol := element.Symbol()
		if constructors := c.GetConstructSignatures(element); len(constructors) > 0 {
			if instance := c.GetReturnTypeOfSignature(constructors[0]).Symbol(); instance != nil {
				symbol = instance
			}
		}
		if symbol == nil {
			continue
		}
		if f, ok := classFailure(c, symbol.Name(), symbol); ok {
			failures = append(failures, f)
		}
	}
	return failures, true
}

// trustedValueSymbol returns the variable that callee names when it may hold
// a trusted value: a const or let declared with a type, as a declaration file
// declares one, or initialized with a call of trusted.
func trustedValueSymbol(c *checker.Checker, callee *ast.Node) *ast.Symbol {
	if callee == nil {
		return nil
	}
	callee = ast.SkipParentheses(callee)
	switch {
	case ast.IsIdentifier(callee):
	case ast.IsPropertyAccessExpression(callee) && ast.IsIdentifier(callee.Expression()) && ast.IsIdentifier(callee.Name()):
		owner := c.GetSymbolAtLocation(callee.Expression())
		if owner == nil || owner.Flags()&(ast.SymbolFlagsAlias|ast.SymbolFlagsModule) == 0 {
			return nil // a member of a value, which this does not read
		}
	default:
		return nil
	}
	symbol := c.GetSymbolAtLocation(callee)
	if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = c.GetAliasedSymbol(symbol)
	}
	if symbol == nil || symbol.Flags()&ast.SymbolFlagsVariable == 0 {
		return nil
	}
	d := symbol.ValueDeclaration()
	if d == nil || !ast.IsVariableDeclaration(d) {
		return nil
	}
	if d.Type() != nil {
		return symbol
	}
	if init := d.Initializer(); init != nil {
		init = ast.SkipParentheses(init)
		if ast.IsCallExpression(init) && ast.IsIdentifier(init.Expression()) && init.Expression().Text() == "trusted" {
			return symbol
		}
	}
	return nil
}

// trustedErrorsProperty returns t's [$errors] property, which the runtime's
// Trusted<F, Errors> declares, or nil.
func trustedErrorsProperty(c *checker.Checker, t *checker.Type) *ast.Symbol {
	if t == nil || t.Flags()&(checker.TypeFlagsObject|checker.TypeFlagsIntersection) == 0 {
		return nil
	}
	for _, property := range c.GetPropertiesOfType(t) {
		for _, d := range property.Declarations() {
			name := d.Name()
			if name == nil || !ast.IsComputedPropertyName(name) || !ast.IsIdentifier(name.Expression()) || name.Expression().Text() != "$errors" {
				continue
			}
			if packageOf(c, ast.GetSourceFileOfNode(d)) == "vibelang-runtime" {
				return property
			}
		}
	}
	return nil
}

// tagged returns the trust of a declaration among candidates that says what
// it throws, with `@throws {E}` or `@vibelang trusted`, and is declared
// outside lib files and trusted packages, else otherwise. A declaration
// whose only tag is `@throws {unknown}` says what having none says (VIP-4).
func tagged(c *checker.Checker, call *ast.Node, candidates []*ast.Node, otherwise *trust) *trust {
	for _, candidate := range candidates {
		file := ast.GetSourceFileOfNode(candidate)
		if file == nil || isLibFile(c, file) || isTrustedPackage(c, ast.GetSourceFileOfNode(call), packageOf(c, file)) {
			continue
		}
		if _, ok := pinnedEffectModule(c, file); ok {
			continue
		}
		for _, host := range jsdocHosts(candidate) {
			// A tag belongs to the call signature, never to its type alias
			// (003 Thrown types), as foreignThrowsContract reads it.
			if ast.IsTypeAliasDeclaration(host) {
				break
			}
			throws := hasThrowsTag(host)
			if !hasTrustedTag(host) && !throws {
				continue
			}
			t := &trust{kind: trustTagged, promise: returnsPromise(c, call), declaration: candidate}
			var unknown bool
			t.failures, t.unreachable, unknown = throwsOf(c, host)
			if unknown {
				if !throws {
					return otherwise
				}
				o := *otherwise
				o.unknown = true
				return &o
			}
			return t
		}
	}
	return otherwise
}

// isParameterCall reports whether call calls a parameter of a function in an
// .vibe file. The caller chose the function it passed, so the call is that
// function's business, whatever type declares the parameter.
func isParameterCall(c *checker.Checker, call *ast.Node) bool {
	callee := ast.SkipParentheses(ast.GetInvokedExpression(call))
	if !ast.IsIdentifier(callee) {
		return false
	}
	symbol := c.GetSymbolAtLocation(callee)
	if symbol == nil {
		return false
	}
	decl := symbol.ValueDeclaration()
	for decl != nil && ast.IsBindingElement(decl) {
		decl = decl.Parent.Parent
	}
	return decl != nil && decl.Kind == ast.KindParameter && isVibeLangFile(ast.GetSourceFileOfNode(decl))
}

// isPlatformPackage reports whether name is a package of platform type
// declarations, whose functions are platform APIs (EK4402).
func isPlatformPackage(name string) bool {
	switch name {
	case "@types/node", "@types/bun", "bun-types", "@types/deno", "undici-types":
		return true
	}
	return false
}

// returnsPromise reports whether call returns a Promise, which VibeLang
// code waits on with Effect.tryPromise.
func returnsPromise(c *checker.Checker, call *ast.Node) bool {
	signature := c.GetResolvedSignature(call)
	if signature == nil {
		return false
	}
	symbol := c.GetReturnTypeOfSignature(signature).Symbol()
	if symbol == nil || (symbol.Name() != "Promise" && symbol.Name() != "PromiseLike") {
		return false
	}
	return isGlobalOf(symbol, func(file *ast.SourceFile) bool { return isLibFile(c, file) })
}
