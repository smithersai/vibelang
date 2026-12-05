package vibelang

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// jsdocHosts returns decl and the nodes above it that can carry decl's JSDoc:
// for an arrow function a const initializes, the variable declaration and
// its statement; for a function type a property has, the property.
func jsdocHosts(decl *ast.Node) []*ast.Node {
	var hosts []*ast.Node
	for n := decl; n != nil; n = n.Parent {
		hosts = append(hosts, n)
		// JavaScript attaches JSDoc on an exported function assignment to
		// its expression statement. Follow only a simple assignment value,
		// never an arbitrary binary expression or a nested callable body.
		if ast.IsInJSFile(n) && ast.IsAssignmentExpression(n, true) {
			continue
		}
		switch n.Kind {
		case ast.KindArrowFunction, ast.KindFunctionExpression, ast.KindFunctionType, ast.KindParenthesizedExpression,
			ast.KindParenthesizedType, ast.KindAsExpression, ast.KindSatisfiesExpression,
			ast.KindVariableDeclaration, ast.KindVariableDeclarationList:
			continue
		}
		return hosts
	}
	return hosts
}

// hasTrustedTag reports whether node's JSDoc says `@vibelang trusted`.
func hasTrustedTag(node *ast.Node) bool {
	for _, jsdoc := range node.JSDoc(nil) {
		for _, tag := range jsdocTags(jsdoc) {
			if tag.TagName() != nil && tag.TagName().Text() == "vibelang" && strings.HasPrefix(strings.TrimSpace(jsdocComment(tag)), "trusted") {
				return true
			}
		}
	}
	return false
}

func jsdocTags(jsdoc *ast.Node) []*ast.Node {
	if tags := jsdoc.AsJSDoc().Tags; tags != nil {
		return tags.Nodes
	}
	return nil
}

// jsdocComment returns the text of tag's comment.
func jsdocComment(tag *ast.Node) string {
	list := tag.CommentList()
	if list == nil {
		return ""
	}
	var b strings.Builder
	for _, part := range list.Nodes {
		if part.Kind == ast.KindJSDocText {
			b.WriteString(part.Text())
		}
	}
	return b.String()
}

// hasThrowsTag reports whether node's JSDoc has a `@throws {T}` tag.
func hasThrowsTag(node *ast.Node) bool {
	for _, jsdoc := range node.JSDoc(nil) {
		for _, tag := range jsdocTags(jsdoc) {
			if ast.IsJSDocThrowsTag(tag) && throwsTagType(tag) != nil {
				return true
			}
		}
	}
	return false
}

// throwsTagType returns the type a `@throws {T}` tag writes, or nil when it
// writes none: no braces, as in `@throws if empty`, or empty braces, as in
// `@throws {}`, whose type node the parser leaves without text. Either is
// a tag that names no thrown type, so its callee keeps the untagged
// thrown type, unknown.
func throwsTagType(tag *ast.Node) *ast.Node {
	expression := tag.AsJSDocThrowsTag().TypeExpression
	if expression == nil {
		return nil
	}
	t := expression.AsJSDocTypeExpression().Type
	if t == nil || strings.TrimSpace(scanner.GetTextOfNode(t)) == "" {
		return nil
	}
	return t
}

// throwsOf reads the `@throws {T}` tags of host's JSDoc. Each names a class
// in host's scope whose instances are expected failures; `@throws {never}`
// names none, and `@throws {unknown}` says the function may throw anything
// (VIP-4). It returns the failures, the text of the first type that names no
// class, and whether a tag says unknown.
func throwsOf(c *checker.Checker, host *ast.Node) ([]failure, string, bool) {
	var failures []failure
	for _, jsdoc := range host.JSDoc(nil) {
		for _, tag := range jsdocTags(jsdoc) {
			if !ast.IsJSDocThrowsTag(tag) || tag.AsJSDocThrowsTag().TypeExpression == nil {
				continue
			}
			t := tag.AsJSDocThrowsTag().TypeExpression.AsJSDocTypeExpression().Type
			switch {
			case t != nil && t.Kind == ast.KindNeverKeyword:
				continue
			case t != nil && (t.Kind == ast.KindUnknownKeyword || t.Kind == ast.KindAnyKeyword):
				return nil, "", true
			}
			name := ""
			if t != nil && ast.IsTypeReferenceNode(t) && ast.IsIdentifier(t.AsTypeReferenceNode().TypeName) {
				name = t.AsTypeReferenceNode().TypeName.Text()
			}
			f, ok := classFailure(c, name, c.ResolveName(name, host, ast.SymbolFlagsValue, false /*excludeGlobals*/))
			if !ok {
				file := ast.GetSourceFileOfNode(host)
				return nil, file.Text()[t.Pos():t.End()], false
			}
			failures = append(failures, f)
		}
	}
	return failures, "", false
}

// classFailure makes the failure for symbol, a class named name, or reports
// false when symbol is not a class.
func classFailure(c *checker.Checker, name string, symbol *ast.Symbol) (failure, bool) {
	if name == "" || symbol == nil {
		return failure{}, false
	}
	if symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = c.GetAliasedSymbol(symbol)
	}
	if symbol.Flags()&(ast.SymbolFlagsClass|ast.SymbolFlagsInterface) == 0 || symbol.Flags()&ast.SymbolFlagsValue == 0 {
		return failure{}, false
	}
	global := isGlobalOf(symbol, func(file *ast.SourceFile) bool { return isLibFile(c, file) })
	return failure{name: name, class: c.GetMergedSymbol(symbol), t: c.GetDeclaredTypeOfSymbol(symbol), global: global}, true
}

// builtinTrust returns the trust of the built-in that decl, a lib file's
// declaration, declares: the classes VibeLang's annotation of it lists
// (globalThrowsTable) are expected failures, and a built-in the table does
// not annotate throws unknown (VIP-4). decode on a TextDecoder known to be
// made without fatal: true throws never (replacingDecoderDecode).
func builtinTrust(c *checker.Checker, call *ast.Node, decl *ast.Node) *trust {
	key := globalKey(decl)
	if key == "TextDecoder.decode" && replacingDecoderDecode(c, call) {
		return &trust{kind: trustBuiltin} // throws never
	}
	names, known := globalThrowsOf(key)
	if !known {
		return &trust{kind: trustForeign, promise: returnsPromise(c, call)}
	}
	var failures []failure
	for _, name := range names {
		if f, ok := classFailure(c, name, c.GetGlobalSymbol(name, ast.SymbolFlagsValue, nil /*diagnostic*/)); ok {
			failures = append(failures, f)
		}
	}
	return &trust{kind: trustBuiltin, failures: failures}
}

// boundaryAPIs are the exports of effect's Effect module that are explicit
// boundaries to plain code (D23, D43). Effect.try is declared as try_.
var boundaryAPIs = []string{"try_", "try", "tryPromise", "sync", "promise", "callback"}

// isBoundaryCall reports whether call calls one of Effect's explicit
// boundaries, whose callbacks may call plain TypeScript.
func isBoundaryCall(c *checker.Checker, call *ast.Node) bool {
	return isExportOf(c, call, "effect", "Effect", boundaryAPIs)
}

// isExportOf reports whether the signature call resolves to belongs to an
// export of module in package pkg whose name is one of names.
func isExportOf(c *checker.Checker, call *ast.Node, pkg string, module string, names []string) bool {
	owner := ownerOf(signatureDeclaration(c, call))
	if owner == nil || !slices.Contains(names, declarationName(owner)) {
		return false
	}
	file := ast.GetSourceFileOfNode(owner)
	return moduleOf(file) == module && packageOf(c, file) == pkg
}

// isBoundaryCallback reports whether fn, a function, is passed to a boundary
// such as Effect.try, directly or as a property of its options object.
func isBoundaryCallback(c *checker.Checker, fn *ast.Node) bool {
	s := trustOf(c)
	if inside, ok := s.boundaries[fn]; ok {
		return inside
	}
	call, _ := ownerCall(fn)
	inside := call != nil && ast.IsCallExpression(call) && isBoundaryCall(c, call)
	s.boundaries[fn] = inside
	return inside
}

// outsideFibers reports whether node belongs to native TypeScript code:
// the module, an async function or a plain function. VIP-1 gives argument
// callbacks the same plain body as assigned and returned callbacks, regardless
// of the caller's function kind. Only an explicit Effect activation owns the
// Effect restrictions; passing a plain callback does not change its kind.
func outsideFibers(c *checker.Checker, a *analyzer, node *ast.Node) bool {
	if inHatch(node) {
		return true // a hatch's body is the way back in to TypeScript (D148)
	}
	fn := enclosingFunction(node)
	if fn == nil {
		return true
	}
	if ast.HasSyntacticModifier(fn, ast.ModifierFlagsAsync) {
		return true // its body is TypeScript, and it runs on a Promise (VIP-1)
	}
	if a.isEffect(fn) {
		return false
	}
	return true // every unmarked callback retains its TypeScript body (VIP-1)
}

// inParameterListOf reports whether node stands in a parameter of fn: a
// default, a destructuring default or a computed binding key.
func inParameterListOf(node, fn *ast.Node) bool {
	// Returning defaults move ahead of the source body but keep their
	// parameter-initialization context.
	if body := parser.VibeLangMovedDefaultsSourceBody(fn); body != nil &&
		ast.IsNodeDescendantOf(node, fn.Body()) && !ast.IsNodeDescendantOf(node, body) && !ast.IsNodeDescendantOf(body, node) {
		return true
	}
	for n := node.Parent; n != nil && n != fn; n = n.Parent {
		if n.Kind == ast.KindParameter && n.Parent == fn {
			return true
		}
	}
	return false
}

// foreignCallInEffectParameters is EK0401's text for a call whose throwing
// is unknown in an effect function's or producer's parameter list. {0} is
// the callee.
var foreignCallInEffectParameters = EK0401.With("'{0}' may throw, and an effect function's parameter list runs at the call, before its Effect exists, so nothing there may throw. Compute the value in the body, or move the code to a 'module' block with '@throws' on the function.")

// throwContextParent follows source evaluation rather than member ownership.
// A computed name or decorator runs while defining its class or object, before
// the member callable exists. A nested callable encountered first still owns
// its own code; only the direct head-to-member edge skips that boundary.
func throwContextParent(node *ast.Node) *ast.Node {
	parent := node.Parent
	if parent == nil {
		return nil
	}
	if classDecoratorChild(parent, node) && ast.IsClassLike(parent) {
		return parent.Parent
	}
	if classMemberNameChild(parent, node) || classDecoratorChild(parent, node) {
		return parent.Parent.Parent
	}
	if ast.IsComputedPropertyName(node) && ast.IsFunctionLike(parent) &&
		parent.Parent != nil && ast.IsObjectLiteralExpression(parent.Parent) {
		return parent.Parent
	}
	return parent
}

// enclosingFunction returns the function whose body holds node, or nil at
// the module's top level.
func enclosingFunction(node *ast.Node) *ast.Node {
	for n := throwContextParent(node); n != nil; n = throwContextParent(n) {
		if ast.IsFunctionLike(n) && n.Body() != nil {
			return n
		}
	}
	return nil
}
