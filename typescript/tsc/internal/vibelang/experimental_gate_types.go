package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// gatedReference reports a gated target when node reads a gated property or
// export via member access, qualified name, element access, binding pattern,
// or assignment destructuring pattern (including computed, union, constrained,
// and asserted keys, union receivers, and derived namespace annotations).
func gatedReference(c *checker.Checker, idx *gateIndex, node *ast.Node) (gatedTarget, bool) {
	if len(idx.symbols) == 0 && len(idx.gatedFiles) == 0 {
		return gatedTarget{}, false
	}
	switch {
	case ast.IsPropertyAccessExpression(node) && ast.IsIdentifier(node.Name()):
		if t, ok := lookupGated(c, idx, c.GetSymbolAtLocation(node.Name())); ok {
			return t, true
		}
		if name := node.Name().Text(); gatedName(name) {
			return gatedPropertyOfType(c, idx, c.GetTypeAtLocation(node.Expression()), name)
		}
	case ast.IsQualifiedName(node):
		if right := node.AsQualifiedName().Right; ast.IsIdentifier(right) {
			if t, ok := lookupGated(c, idx, c.GetSymbolAtLocation(right)); ok {
				return t, true
			}
		}
	case ast.IsElementAccessExpression(node):
		access := node.AsElementAccessExpression()
		return gatedAccessByKeys(c, idx, c.GetTypeAtLocation(access.Expression), extractKeyNames(c, access.ArgumentExpression))
	case ast.IsBindingElement(node) && ast.IsObjectBindingPattern(node.Parent):
		key := node.PropertyName()
		if key == nil {
			key = node.Name()
		}
		return gatedAccessByKeys(c, idx, c.GetTypeAtLocation(node.Parent), extractPropertyKeyNames(c, key))
	case (ast.IsPropertyAssignment(node) || ast.IsShorthandPropertyAssignment(node)) &&
		ast.IsArrayLiteralOrObjectLiteralDestructuringPattern(node.Parent):
		return gatedAccessByKeys(c, idx, c.GetTypeOfAssignmentPattern(node.Parent), extractPropertyKeyNames(c, node.Name()))
	}
	return gatedTarget{}, false
}

// gatedTypeNode reports a gated target for type-level queries that select or
// derive gated members of Experimental (indexed access, keyof, mapped types,
// conditional types, and utility types such as Pick/Omit/Readonly).
func gatedTypeNode(c *checker.Checker, idx *gateIndex, node *ast.Node) (gatedTarget, bool) {
	if len(idx.moduleTypes) == 0 && len(idx.expTypes) == 0 {
		return gatedTarget{}, false
	}
	switch {
	case ast.IsIndexedAccessTypeNode(node):
		ia := node.AsIndexedAccessTypeNode()
		objType := c.GetTypeFromTypeNode(ia.ObjectType)
		idxType := c.GetTypeFromTypeNode(ia.IndexType)
		if t, ok := gatedAccessByKeys(c, idx, objType, stringLiteralsOfType(c, idxType)); ok {
			return t, true
		}
		return gatedDerivedType(c, idx, c.GetTypeFromTypeNode(node))
	case ast.IsTypeOperatorNode(node) && node.AsTypeOperatorNode().Operator == ast.KindKeyOfKeyword:
		opType := c.GetTypeFromTypeNode(node.AsTypeOperatorNode().Type)
		if isExperimentalNamespaceType(c, idx, opType) {
			return gatedTarget{"`Experimental.Durable`", gatedModules["Durable"]}, true
		}
	case ast.IsMappedTypeNode(node), ast.IsConditionalTypeNode(node), ast.IsTypeReferenceNode(node):
		return gatedDerivedType(c, idx, c.GetTypeFromTypeNode(node))
	}
	return gatedTarget{}, false
}

// gatedAccessByKeys checks whether reading any gated key in names from
// receiverType reaches a gated symbol or gated module namespace type.
func gatedAccessByKeys(c *checker.Checker, idx *gateIndex, receiverType *checker.Type, names []string) (gatedTarget, bool) {
	if receiverType == nil {
		return gatedTarget{}, false
	}
	for _, name := range names {
		if !gatedName(name) {
			continue
		}
		if t, ok := gatedPropertyOfType(c, idx, receiverType, name); ok {
			return t, true
		}
	}
	return gatedTarget{}, false
}

// gatedPropertyOfType checks property name across receiverType and every union
// constituent, matching both original symbols and derived property types.
func gatedPropertyOfType(c *checker.Checker, idx *gateIndex, receiverType *checker.Type, name string) (gatedTarget, bool) {
	if receiverType == nil {
		return gatedTarget{}, false
	}
	for _, part := range unionParts(c, receiverType) {
		if prop := c.GetPropertyOfType(part, name); prop != nil {
			if t, ok := lookupGated(c, idx, prop); ok {
				return t, true
			}
			if t, ok := typeMatchesGatedModule(c, idx, c.GetTypeOfSymbol(prop)); ok {
				return t, true
			}
		}
		if propType := c.GetTypeOfPropertyOfType(part, name); propType != nil {
			if t, ok := typeMatchesGatedModule(c, idx, propType); ok {
				return t, true
			}
		}
	}
	return gatedTarget{}, false
}

// gatedDerivedType reports a gated target when t is a gated module type or a
// derived object type (such as Pick, Omit, Readonly, or a mapped type over
// typeof Experimental) that exposes a gated module member. Bare Experimental
// namespace aliases are left allowed until a gated member is selected.
func gatedDerivedType(c *checker.Checker, idx *gateIndex, t *checker.Type) (gatedTarget, bool) {
	if t == nil || t == c.GetErrorType() || idx.expTypes[t] {
		return gatedTarget{}, false
	}
	if target, ok := typeMatchesGatedModule(c, idx, t); ok {
		return target, true
	}
	if t.Flags()&checker.TypeFlagsObject == 0 {
		return gatedTarget{}, false
	}
	for _, name := range gatedModuleNames {
		if prop := c.GetPropertyOfType(t, name); prop != nil {
			if target, ok := lookupGated(c, idx, prop); ok {
				return target, true
			}
			if target, ok := typeMatchesGatedModule(c, idx, c.GetTypeOfSymbol(prop)); ok {
				return target, true
			}
		}
	}
	return gatedTarget{}, false
}

func typeMatchesGatedModule(c *checker.Checker, idx *gateIndex, t *checker.Type) (gatedTarget, bool) {
	if t == nil || t == c.GetErrorType() {
		return gatedTarget{}, false
	}
	for _, part := range unionParts(c, t) {
		if target, ok := idx.moduleTypes[part]; ok {
			return target, true
		}
		if sym := part.Symbol(); sym != nil {
			if target, ok := lookupGated(c, idx, sym); ok {
				return target, true
			}
		}
	}
	return gatedTarget{}, false
}

func isExperimentalNamespaceType(c *checker.Checker, idx *gateIndex, t *checker.Type) bool {
	if t == nil {
		return false
	}
	for _, part := range unionParts(c, t) {
		if idx.expTypes[part] {
			return true
		}
	}
	return false
}

// lookupGated resolves symbol through its aliases and checks idx.symbols and
// idx.gatedFiles (covering direct imports, re-exports, .ts/.js/.d.ts bridges,
// and inline module bridges).
func lookupGated(c *checker.Checker, idx *gateIndex, symbol *ast.Symbol) (gatedTarget, bool) {
	if symbol == nil {
		return gatedTarget{}, false
	}
	resolved := c.SkipAlias(symbol)
	if target, ok := idx.symbols[resolved]; ok {
		return target, true
	}
	if file := moduleFileName(resolved); file != "" {
		if target, ok := idx.gatedFiles[file]; ok {
			return target, true
		}
	}
	for _, decl := range resolved.Declarations() {
		if sf := ast.GetSourceFileOfNode(decl); sf != nil {
			if target, ok := idx.gatedFiles[string(sf.FileName())]; ok {
				return target, true
			}
		}
	}
	return gatedTarget{}, false
}

// moduleFileName is the file that declares symbol when it is a module, or "".
func moduleFileName(symbol *ast.Symbol) string {
	if symbol == nil {
		return ""
	}
	declaration := symbol.ValueDeclaration()
	if declaration == nil || !ast.IsSourceFile(declaration) {
		return ""
	}
	return string(declaration.AsSourceFile().FileName())
}

func extractPropertyKeyNames(c *checker.Checker, key *ast.Node) []string {
	if key == nil {
		return nil
	}
	switch {
	case ast.IsIdentifier(key) || ast.IsStringLiteralLike(key):
		return []string{key.Text()}
	case ast.IsComputedPropertyName(key):
		return extractKeyNames(c, key.Expression())
	}
	return nil
}

// extractKeyNames collects literal key names from an element-access or
// computed-property expression, unwrapping parentheses/assertions and
// expanding union or constrained string-literal types.
func extractKeyNames(c *checker.Checker, expr *ast.Node) []string {
	if expr == nil {
		return nil
	}
	var names []string
	inner := expr
	for inner != nil && ast.IsOuterExpression(inner, ast.OEKParentheses|ast.OEKAssertions) {
		inner = inner.Expression()
	}
	if inner != nil && ast.IsStringLiteralLike(inner) {
		names = append(names, inner.Text())
	}
	for _, name := range stringLiteralsOfType(c, c.GetTypeAtLocation(expr)) {
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names
}

func stringLiteralsOfType(c *checker.Checker, t *checker.Type) []string {
	if t == nil {
		return nil
	}
	var names []string
	seen := map[*checker.Type]bool{}
	var collect func(*checker.Type)
	collect = func(cur *checker.Type) {
		if cur == nil || seen[cur] {
			return
		}
		seen[cur] = true
		if cur.IsStringLiteral() {
			if s, ok := cur.AsLiteralType().Value().(string); ok && !slices.Contains(names, s) {
				names = append(names, s)
			}
			return
		}
		if cur.Flags()&checker.TypeFlagsUnion != 0 {
			for _, part := range cur.Types() {
				collect(part)
			}
			return
		}
		if base := c.GetBaseConstraintOfType(cur); base != nil && base != cur {
			collect(base)
		}
	}
	collect(t)
	return names
}

func unionParts(c *checker.Checker, t *checker.Type) []*checker.Type {
	if t == nil {
		return nil
	}
	if t.Flags()&checker.TypeFlagsUnion != 0 {
		return t.Types()
	}
	if base := c.GetBaseConstraintOfType(t); base != nil && base != t && base.Flags()&checker.TypeFlagsUnion != 0 {
		return base.Types()
	}
	return []*checker.Type{t}
}
