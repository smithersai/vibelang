package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// Contracts.
//
// The return type annotation of a .vibe function with a body is the function's
// contract, Effect<A, E, R>: the whole computation, as Promise<string> is the
// whole computation of an async function. The function is an Effect whatever
// its body runs. Its returns are checked against A, so a returned value that A
// does not accept is TypeScript's own error. An expected failure that can
// escape the body and that E does not accept is EK9201; a requirement that R
// does not accept is EK9202. A contract may be wider than the body, never
// narrower (Chapter 14).
//
// A channel written `infer Name` comes from the body (D57). The form is
// retired (VIP-3, amended 2026-11-02): EK4857 reports it, and its fix writes
// what was inferred (infer_slots.go). Until the form is removed, the
// signature's return type holds what was inferred, so callers and
// declaration files see the full contract. A type argument left out of Effect<...> means what it
// means in TypeScript: Effect<User> checks E and R as never (D309). A
// non-Effect annotation makes a plain function,
// which never fails and needs nothing (D67, D282): a failure that can escape
// it, or an Effect it runs, is EK9203 (plain_failures.go).

func init() {
	fileChecks = append(fileChecks, checkContracts)
}

// The channels of Effect<A, E, R>, in order.
const (
	channelA = iota
	channelE
	channelR
)

// A contract is the Effect<A, E, R> return annotation of a function that the
// lowering can turn into an Effect.
type contract struct {
	annotation *ast.Node   // the return type annotation
	reference  *ast.Node   // the reference to Effect whose type arguments are the channels; nil when the annotation names a whole Effect type, as a type alias does
	channels   []*ast.Node // reference's type arguments, A, E, R; fewer when some are left out
}

// inferred reports whether channel is written `infer Name`.
func (k *contract) inferred(channel int) bool {
	return channel < len(k.channels) && k.channels[channel].Kind == ast.KindInferType
}

func (k *contract) inferredAny() bool {
	return k.inferred(channelA) || k.inferred(channelE) || k.inferred(channelR)
}

// contractOf returns fn's contract, or nil when fn is not a function that the
// lowering can turn into an Effect, has no return type annotation, or is
// annotated with a type that is not an Effect.
func (a *analyzer) contractOf(fn *ast.Node) *contract {
	if k, ok := a.contracts[fn]; ok {
		return k
	}
	var k *contract
	if isLowerable(fn) && fn.Type() != nil {
		annotation := fn.Type()
		if t := a.checker.GetTypeFromTypeNode(annotation); isEffectType(a.checker, t) || isBareEffectReturnType(a.checker, fn, t) {
			k = &contract{annotation: annotation}
			// effect's own Effect<A, E, R>, or the prelude's alias of it, names
			// the channels; another alias or bare return type names a whole Effect type.
			if isEffectType(a.checker, t) && annotation.Kind == ast.KindTypeReference && (t.Alias() == nil || t.Alias().Symbol().Name() == "Effect") {
				k.reference = annotation
				if arguments := annotation.TypeArgumentList(); arguments != nil {
					k.channels = arguments.Nodes
				}
			}
		}
	}
	a.contracts[fn] = k
	return k
}

// hasContract reports whether fn is a .vibe function whose return annotation
// is an Effect. Such a function is an Effect whatever its body runs.
func (a *analyzer) hasContract(fn *ast.Node) bool {
	return a.contractOf(fn) != nil
}

// hasPlainContract identifies a plain contract without inspecting the body
// (D67, D282, D500): a plain return annotation or `: infer _`, a protocol
// method or one implementing a plain member (D397), or a literal whose
// destination gives the plain form.
func (a *analyzer) hasPlainContract(fn *ast.Node) bool {
	if fn == nil || !isLowerable(fn) || isProducer(fn) || isMarkedEffect(fn) {
		return false
	}
	if annotation := fn.Type(); annotation != nil {
		return !a.isEffectAnnotation(annotation)
	}
	if fn.Kind == ast.KindMethodDeclaration {
		return false
	}
	if isLambda(fn) {
		e := a.classify(a.contextualTypes(fn))
		return e.plainFn && !e.effectFn && !e.program
	}
	return false
}

// declaresReturnTypeFromChecker reports whether declaration emit must print
// node's return type from the checker instead of copying the written
// annotation: either an `infer` channel/return or a bare non-Effect return
// annotation on an effect callable (VIP-1, 2026-11-28).
func declaresReturnTypeFromChecker(resolver printer.EmitResolver, node *ast.Node) bool {
	if hasInferredChannel(node) {
		return true
	}
	if node == nil || node.Type() == nil || !isWrittenReturnTypeOfEffectFunction(node.Type()) || !isVibeLangFile(ast.GetSourceFileOfNode(node)) {
		return false
	}
	r, ok := resolver.(*checker.EmitResolver)
	if !ok {
		return false
	}
	bare := false
	r.WithChecker(func(c *checker.Checker) {
		bare = isBareEffectReturnType(c, node, c.GetTypeFromTypeNode(node.Type()))
	})
	return bare
}

// hasInferredChannel reports whether node is a .vibe function whose return
// annotation writes a channel as `infer Name`. Its declaration file declares
// the return type the checker gives it, the full contract with the inferred
// channels filled in, instead of copying the annotation.
func hasInferredChannel(node *ast.Node) bool {
	if hasInferredReturn(node) {
		return true
	}
	if !isLowerable(node) || node.Type() == nil || node.Type().Kind != ast.KindTypeReference {
		return false
	}
	for _, argument := range node.Type().TypeArguments() {
		if argument.Kind == ast.KindInferType {
			return true
		}
	}
	return false
}

// hasInferredReturn reports whether fn is a .vibe function whose return
// annotation is `infer _`: a plain function whose return type TypeScript
// infers from its body, as it infers an unannotated TypeScript function's
// (D500). Its declaration file declares that inferred type.
func hasInferredReturn(fn *ast.Node) bool {
	if fn == nil || !isLowerable(fn) || fn.Type() == nil {
		return false
	}
	return isInferredReturnAnnotation(fn.Type())
}

// isInferredReturnAnnotation reports whether t, a return annotation, is
// written `infer _`.
func isInferredReturnAnnotation(t *ast.Node) bool {
	if t == nil || t.Kind != ast.KindInferType {
		return false
	}
	parameter := t.AsInferTypeNode().TypeParameter
	return parameter != nil && parameter.Name() != nil && parameter.Name().Text() == "_" && parameter.AsTypeParameterDeclaration().Constraint == nil
}

// inferredReturnInference infers nothing from a literal's `: infer _`
// annotation, whose type is its body's, as TypeScript infers nothing from an
// unannotated literal's return type before checking its body (D500).
func inferredReturnInference(c *checker.Checker, fn *ast.Node, t *checker.Type) *checker.Type {
	if hasInferredReturn(fn) {
		return nil
	}
	if isBareEffectReturnType(c, fn, t) {
		if effect := analyzerFor(c).wrapBareEffectReturn(fn, t); effect != nil {
			return effect
		}
	}
	if effect := plainCatchHandlerContract(c, fn, t); effect != nil {
		return effect
	}
	return t
}

// plainCatchHandlerContract gives the Effect type a plain catch handler with
// return type t has, or nil for any other function. The checker types a plain
// handler as an Effect function whose body runs nothing (markedForm), but its
// written return type is what the function itself returns, as on any plain
// function (VIP-1, VIP-5): x catch (): T => v is
// Effect.catch(x, () => Effect.succeed(v)), so the Effect succeeds with T.
func plainCatchHandlerContract(c *checker.Checker, fn *ast.Node, t *checker.Type) *checker.Type {
	if t == nil || !isLowerable(fn) || !isPlainCatchHandler(fn) || hasInferredReturn(fn) {
		return nil
	}
	return analyzerFor(c).effectTypeOf(fn, t)
}

// unwrappedReturnType checks an effect function's returned values against
// its success type, whether the contract is written or inferred, as TypeScript
// checks an async function against the type its Promise wraps.
func unwrappedReturnType(c *checker.Checker, fn *ast.Node, t *checker.Type) *checker.Type {
	if !isLowerable(fn) {
		return t
	}
	a := analyzerFor(c)
	if !a.isEffect(fn) {
		// A plain arrow returns the complete Effect. Its expression body is
		// checked against the same instantiated channels as a block return.
		if ast.IsArrowFunction(fn) && !ast.IsBlock(fn.Body()) && fn.Type() != nil && inferSlotAnnotation(c, fn.Type()) {
			return c.GetReturnTypeOfSignature(c.GetSignatureFromDeclaration(fn))
		}
		return t
	}
	if success := successType(c, c.GetReturnTypeOfSignature(c.GetSignatureFromDeclaration(fn))); success != nil {
		return success
	}
	return t
}

// annotatedReturnType fills in each channel of fn's contract that is written
// `infer Name` with what fn's body gives it (D57): A from what the body
// returns, as TypeScript infers a return type, and E and R from what the body
// raises and needs. An unmarked callable is plain (VIP-1): when its body
// returns an Effect, that Effect is the callable's result, so each channel
// also takes the returned Effect's channel, and A is its success type.
func annotatedReturnType(c *checker.Checker, fn *ast.Node, t *checker.Type) *checker.Type {
	if isBareEffectReturnType(c, fn, t) {
		if effect := analyzerFor(c).wrapBareEffectReturn(fn, t); effect != nil {
			return effect
		}
	}
	if !isLowerable(fn) {
		return t
	}
	if effect := plainCatchHandlerContract(c, fn, t); effect != nil {
		return effect
	}
	a := analyzerFor(c)
	k := a.contractOf(fn)
	if k == nil || !k.inferredAny() {
		return t
	}
	effect := effectInterface(c, t)
	if effect == nil {
		return t
	}
	var returned *checker.Type
	if !a.isEffect(fn) {
		if body := c.GetReturnTypeFromBody(fn); isEffectType(c, body) {
			returned = body
		}
	}
	channels := []*checker.Type{successType(c, t), channelType(c, t, "_E"), channelType(c, t, "_R")}
	if k.inferred(channelA) {
		if returned != nil {
			channels[channelA] = successType(c, returned)
		} else {
			channels[channelA] = c.GetReturnTypeFromBody(fn)
		}
	}
	if k.inferred(channelE) || k.inferred(channelR) {
		info := a.effectOf(fn)
		if info == nil {
			info = &effectInfo{} // fn's body is being collected
		}
		errors, requirements := a.channelUnions(info, effect)
		if returned != nil {
			errors = c.GetUnionType([]*checker.Type{errors, channelType(c, returned, "_E")})
			requirements = c.GetUnionType([]*checker.Type{requirements, channelType(c, returned, "_R")})
		}
		if k.inferred(channelE) {
			channels[channelE] = errors
		}
		if k.inferred(channelR) {
			channels[channelR] = requirements
		}
	}
	return c.NewTypeReference(effect, channels)
}

// inferChannel reports whether node, an infer type, is a channel of a
// contract, where `infer Name` asks for the channel to be inferred (D57). The
// name is not in scope anywhere, so it is never unused.
func inferChannel(c *checker.Checker, node *ast.Node) bool {
	if node.Parent != nil && node.Parent.Type() == node && hasInferredReturn(node.Parent) {
		return true // `: infer _`, the inferred plain return (D500)
	}
	reference := node.Parent
	if reference == nil || reference.Kind != ast.KindTypeReference || reference.Parent == nil {
		return false
	}
	fn := reference.Parent
	if fn.Type() != reference || !isLowerable(fn) {
		return false
	}
	k := analyzerFor(c).contractOf(fn)
	return k != nil && k.reference == reference
}

// calleeContract returns the Effect a call runs, and its E and R, when its
// callee is a .vibe function with a contract, from the signature the call
// resolved to, so a generic contract is instantiated. ok is false when the contract
// infers a channel: the caller then reads the callee's body, which never asks
// for a return type that a call cycle may be computing.
func (a *analyzer) calleeContract(callee *ast.Node, call *ast.Node, sig *checker.Signature) (t, e, r *checker.Type, ok bool) {
	k := a.contractOf(callee)
	if k == nil || k.inferredAny() {
		return nil, nil, nil, false
	}
	t = runningCallResult(a.checker, call, sig)
	e, r = channelType(a.checker, t, "_E"), channelType(a.checker, t, "_R")
	if e == nil || r == nil {
		// The call resolved to a form that returns no Effect, such as a
		// lambda's plain form (D113): the caller reads the callee's body.
		return nil, nil, nil, false
	}
	return t, e, r, true
}

// checkContracts reports, for each function in file that the lowering can
// turn into an Effect: EK9203 for a return annotation that is not a contract
// or leaves a channel out, EK9201 for an expected failure that escapes the
// contract's E, and EK9202 for a requirement that escapes its R.
func checkContracts(c *checker.Checker, file *ast.SourceFile) {
	a := analyzerFor(c)
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		// A plain factory constructs an Effect value. Its synchronous exceptions
		// are checked at the call site in its body, outside the returned E.
		if isLowerable(node) && node.Type() != nil && a.isEffect(node) {
			a.checkContract(file, node)
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

func (a *analyzer) checkContract(file *ast.SourceFile, fn *ast.Node) {
	c := a.checker
	k := a.contractOf(fn)
	switch {
	case k == nil:
		return // a plain function's annotation is TypeScript's (VIP-1)
	}
	info := a.effectOf(fn)
	if info == nil {
		return
	}
	contractType := c.GetReturnTypeOfSignature(c.GetSignatureFromDeclaration(fn))
	name := functionDisplayName(fn)
	var errorEscapes, requirementEscapes []escape
	if !k.inferred(channelE) {
		errorEscapes = escapes(c, info.errors, info.errorSources, channelType(c, contractType, "_E"))
	}
	if !k.inferred(channelR) {
		requirementEscapes = escapes(c, info.requirements, info.requirementSources, channelType(c, contractType, "_R"))
	}
	if !k.inferred(channelE) {
		declared := channelType(c, contractType, "_E")
		for _, escape := range errorEscapes {
			d := report(c, escape.source, EK9201, typeTextAt(c, escape.t, escape.source), name, "its contract says E = "+c.TypeToString(declared))
			noteAmbientNamesake(c, d, declared, escape)
			note(d, "Catch it inside {0}, or change the contract to {1}.", name, contractTextAt(c, contractType, channelE, escape))
		}
	}
	if !k.inferred(channelR) {
		declared := channelType(c, contractType, "_R")
		for _, escape := range requirementEscapes {
			needed := typeTextAt(c, escape.t, escape.source)
			d := report(c, escape.source, EK9202, name, needed, c.TypeToString(declared))
			noteAmbientNamesake(c, d, declared, escape)
			note(d, "Provide {0} inside {1} with provide layer { … }, or add it to the contract: {2}.", needed, name, contractTextAt(c, contractType, channelR, escape))
		}
	}
}

// An escape is what one call or throw adds to a channel that the contract's
// channel does not accept.
type escape struct {
	t      *checker.Type
	source *ast.Node
}

// escapes returns, for each source, the members of what it adds that
// declared does not accept, joined.
func escapes(c *checker.Checker, types []*checker.Type, sources []*ast.Node, declared *checker.Type) []escape {
	if declared == nil {
		return nil
	}
	var order []*ast.Node
	bySource := map[*ast.Node][]*checker.Type{}
	for i, t := range types {
		for _, member := range unionMembers(t) {
			if channelAssignableTo(c, member, declared, nil) {
				continue
			}
			source := sources[i]
			if _, seen := bySource[source]; !seen {
				order = append(order, source)
			}
			bySource[source] = append(bySource[source], member)
		}
	}
	result := make([]escape, 0, len(order))
	for _, source := range order {
		result = append(result, escape{t: c.GetUnionType(bySource[source]), source: source})
	}
	return result
}

// channelAssignableTo checks the whole channel before inspecting a conditional's
// branches. Alias variance can reject two different instantiations of Exclude
// even when both possible source branches fit the target (C-7). Checking both
// branches with the checker proves the same upper bound without assuming that
// a particular conditional branch will be selected.
func channelAssignableTo(c *checker.Checker, source, target *checker.Type, visiting map[*checker.Type]bool) bool {
	if c.IsTypeAssignableTo(source, target) {
		return true
	}
	if source.Flags()&checker.TypeFlagsConditional == 0 || visiting[source] {
		return false
	}
	if visiting == nil {
		visiting = map[*checker.Type]bool{}
	}
	visiting[source] = true
	defer delete(visiting, source)
	return channelAssignableTo(c, c.GetTrueTypeOfConditionalType(source), target, visiting) &&
		channelAssignableTo(c, c.GetFalseTypeOfConditionalType(source), target, visiting)
}

// contractTextAt writes contract, an Effect<A, E, R>, with escape joined to
// the given channel, using the ! form. It names types at escape's source:
// a member that its bare name does not reach there is written through its
// module, replacing the channel member that only shares its name (VIP-14:
// a contract's bare FileSystem is the DOM's when the DOM lib is loaded).
func contractTextAt(c *checker.Checker, contract *checker.Type, channel int, escape escape) string {
	channels := []*checker.Type{successType(c, contract), channelType(c, contract, "_E"), channelType(c, contract, "_R")}
	if namesake := ambientNamesake(c, channels[channel], escape.t, escape.source); namesake != nil {
		var kept []*checker.Type
		for _, member := range unionMembers(channels[channel]) {
			if member != namesake {
				kept = append(kept, member)
			}
		}
		channels[channel] = c.GetUnionType(kept)
	}
	channels[channel] = c.GetUnionType([]*checker.Type{channels[channel], escape.t})
	texts := make([]string, len(channels))
	for i, t := range channels {
		texts[i] = typeTextAt(c, t, escape.source)
	}
	return bangText(texts...)
}

// noteAmbientNamesake explains d when the contract's channel declared names,
// by the same bare name, an ambient type where escape needs Effect's: the
// DOM's FileSystem in R where the body reads Effect's FileSystem service.
func noteAmbientNamesake(c *checker.Checker, d *ast.Diagnostic, declared *checker.Type, escape escape) {
	namesake := ambientNamesake(c, declared, escape.t, escape.source)
	if namesake == nil {
		return
	}
	name := namesake.Symbol().Name()
	note(d, "In a type position the bare name {0} is the ambient {0} type, not Effect's (VIP-14); Effect's {0} type is {0}.{0}.", name)
}

// functionDisplayName names fn in a diagnostic: its name, the name of the
// variable it initializes, or "this function".
func functionDisplayName(fn *ast.Node) string {
	if name := functionName(fn); name != "" {
		return name
	}
	return "this function"
}
