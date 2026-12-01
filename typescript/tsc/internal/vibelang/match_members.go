package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// A union member need not become never after its tag's last case: TypeScript
// can retain a whole object whose _tag is itself a union, or a union whose
// members all share a tag. Chapter 004 counts each member/tag case separately.
func remainingPatternMembers(c *checker.Checker, call *ast.Node, left *checker.Type) *checker.Type {
	arms := parser.MatchMemberArms(call)
	if len(arms) == 0 || left == c.GetErrorType() {
		return left
	}
	var remaining []*checker.Type
	for _, member := range members(left) {
		// Primitive wrapper declarations can expose _tag, but object patterns
		// reject primitive values before reading any property.
		var tag *checker.Type
		if isFiniteMatchObjectType(member) {
			tag = c.GetTypeOfPropertyOfType(member, "_tag")
		}
		covered := tag != nil && isLiteralTagType(tag)
		if tag == nil && member.Flags()&checker.TypeFlagsUnit != 0 {
			for _, arm := range arms {
				if memberArmCovers(c, arm, member, nil) {
					covered = true
					break
				}
			}
			if covered {
				continue
			}
		}
		if covered && tag != nil {
			for _, tagCase := range members(tag) {
				found := false
				for _, arm := range arms {
					if memberArmCovers(c, arm, member, tagCase) {
						found = true
						break
					}
				}
				if !found {
					covered = false
					break
				}
			}
		}
		if !covered {
			remaining = append(remaining, member)
		}
	}
	return c.GetUnionType(remaining)
}

func memberArmCovers(c *checker.Checker, arm parser.MatchMemberArm, member, tag *checker.Type) bool {
	for _, alternative := range arm.Alternatives {
		if memberArmCovers(c, alternative, member, tag) {
			return true
		}
	}
	if arm.Value != nil {
		if instance := errorDeclarationInstance(c, arm.Value); instance != nil && tag != nil {
			expected := c.GetTypeOfPropertyOfType(instance, "_tag")
			return expected != nil && expected.Flags()&checker.TypeFlagsUnion == 0 && isLiteralTagType(expected) && c.IsTypeAssignableTo(tag, expected)
		}
		if tag == nil && !parser.IsSignedNumberZero(arm.Value) {
			expected := c.GetTypeAtLocation(arm.Value)
			return expected != nil && expected.Flags()&checker.TypeFlagsUnion == 0 && isLiteralTagType(expected) && c.IsTypeAssignableTo(member, expected)
		}
		return false
	}
	if tag == nil || len(arm.Properties) == 0 {
		return false
	}
	hasTag := false
	for _, property := range arm.Properties {
		name := ""
		if property.Computed {
			key := c.GetTypeAtLocation(property.Key)
			if key == nil || key == c.GetErrorType() {
				return false
			}
			if constraint := c.GetBaseConstraintOfType(key); constraint != nil {
				key = constraint
			}
			if !checker.IsTypeUsableAsPropertyName(key) {
				return false
			}
			name = checker.GetPropertyNameFromType(key)
		} else {
			name = property.Key.Text()
		}
		field := c.GetPropertyOfType(member, name)
		if field == nil || field.Flags()&ast.SymbolFlagsOptional != 0 {
			return false
		}
		if property.Nested != nil {
			if !presencePatternCovers(c, *property.Nested, c.GetTypeOfSymbol(field)) {
				return false
			}
			continue
		}
		if property.Value == nil {
			continue
		}
		if name != "_tag" || parser.IsSignedNumberZero(property.Value) {
			return false
		}
		value := c.GetTypeAtLocation(property.Value)
		if value == nil || value.Flags()&checker.TypeFlagsUnion != 0 || !isLiteralTagType(value) || !c.IsTypeAssignableTo(tag, value) {
			return false
		}
		hasTag = true
	}
	return hasTag
}

// presencePatternCovers reports whether every value of t matches arm, an
// object pattern that tests no value (parser.MatchMemberProperty.Nested):
// each member of t is an object type no primitive is assignable to, it
// declares every key the pattern names as a required property, and a nested
// pattern of the same kind covers that property's type (#689). The walk is as
// deep as the pattern is written.
//
//	type T = { _tag: "A"; inner: { x: string } } | { _tag: "B" }
//	when { _tag: "A", inner: { let x } }: x;    // covers A: inner and inner.x are required
//
// A member that may be null, undefined or a primitive fails the pattern's
// object test, and an optional property may be absent, so neither is covered.
// A string is a well-typed { length: number }, and any primitive is a {}, so
// such a structural type is not covered either.
func presencePatternCovers(c *checker.Checker, arm parser.MatchMemberArm, t *checker.Type) bool {
	if t == nil || len(arm.Alternatives) != 0 || arm.Value != nil {
		return false
	}
	t = c.GetReducedType(t)
	for _, member := range members(t) {
		if !isFiniteMatchObjectType(member) || admitsPrimitive(c, member) {
			return false
		}
		for _, property := range arm.Properties {
			field := c.GetPropertyOfType(member, property.Key.Text())
			if property.Computed || property.Value != nil || field == nil || field.Flags()&ast.SymbolFlagsOptional != 0 {
				return false
			}
			if property.Nested != nil && !presencePatternCovers(c, *property.Nested, c.GetTypeOfSymbol(field)) {
				return false
			}
		}
	}
	return true
}

// admitsPrimitive reports whether a string, number, bigint, boolean or symbol
// is assignable to t, as each is to {} and a string is to { length: number }.
func admitsPrimitive(c *checker.Checker, t *checker.Type) bool {
	for _, primitive := range []*checker.Type{c.GetStringType(), c.GetNumberType(), c.GetBigIntType(), c.GetBooleanType(), c.GetESSymbolType()} {
		if c.IsTypeAssignableTo(primitive, t) {
			return true
		}
	}
	return false
}
