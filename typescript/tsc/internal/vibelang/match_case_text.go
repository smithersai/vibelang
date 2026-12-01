package vibelang

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// EK4701 names the subject's type and the cases left. TypeScript prints an
// object type that has no name by its whole structure, so a missing case of
//
//	type S = { status: "a"; x: string } | { status: "b"; y: number }
//
// read `{ status: "b"; y: number; }`, and a union an alias computes read as
// every member's structure. A case is what its literal fields say, so such a
// member is named by them, `status: "b"`, and the subject's type by the name
// its annotation writes (#691). A type TypeScript prints by name keeps it.

// matchCaseText names member, one case of a match's subject, for EK4701.
func matchCaseText(c *checker.Checker, member *checker.Type, enclosing *ast.Node) string {
	text := matchTypeText(c, member, enclosing)
	if !spellsStructure(member, text) {
		return text
	}
	if fields := matchCaseFields(c, member, enclosing, 0); len(fields) != 0 {
		return strings.Join(fields, ", ")
	}
	return text
}

// matchTypeText prints t as TypeScript prints a type at enclosing.
func matchTypeText(c *checker.Checker, t *checker.Type, enclosing *ast.Node) string {
	return c.TypeToStringEx(t, enclosing, checker.TypeFormatFlagsUseAliasDefinedOutsideCurrentScope, nil)
}

// matchCaseFields lists what tells member, an object type without a name,
// from the other cases: each required property whose type is one literal,
// `status: "b"`, and each whose type is again one such object,
// `value: { type: "b" }`, which is how a case of a nested union reads.
func matchCaseFields(c *checker.Checker, member *checker.Type, enclosing *ast.Node, depth int) []string {
	var fields []string
	for _, property := range c.GetPropertiesOfType(member) {
		if property.Flags()&ast.SymbolFlagsOptional != 0 {
			continue
		}
		value := c.GetTypeOfSymbol(property)
		if value == nil {
			continue
		}
		value = c.GetReducedType(value)
		switch {
		case value.Flags()&checker.TypeFlagsUnion != 0:
		case isLiteralTagType(value):
			fields = append(fields, property.Name()+": "+matchTypeText(c, value, enclosing))
		case depth < 3 && isFiniteMatchObjectType(value) && spellsStructure(value, matchTypeText(c, value, enclosing)):
			if nested := matchCaseFields(c, value, enclosing, depth+1); len(nested) != 0 {
				fields = append(fields, property.Name()+": { "+strings.Join(nested, ", ")+" }")
			}
		}
	}
	return fields
}

// spellsStructure reports whether text, how TypeScript prints t, spells an
// object type's members instead of a name: an object type literal, a mapped
// type over one, or an intersection that refines one.
func spellsStructure(t *checker.Type, text string) bool {
	if !strings.Contains(text, "{") {
		return false
	}
	if strings.HasPrefix(text, "{") || t.Flags()&checker.TypeFlagsIntersection != 0 {
		return true
	}
	return t.Flags()&checker.TypeFlagsObject != 0 && t.ObjectFlags()&(checker.ObjectFlagsAnonymous|checker.ObjectFlagsMapped) != 0
}

// matchCasesText names the cases of left, what a match leaves, for EK4701.
// A long list is cut to its first cases.
func matchCasesText(c *checker.Checker, left *checker.Type, enclosing *ast.Node) string {
	cases := members(left)
	names := make([]string, len(cases))
	changed := false
	for i, member := range cases {
		names[i] = matchCaseText(c, member, enclosing)
		changed = changed || spellsStructure(member, matchTypeText(c, member, enclosing))
	}
	if !changed {
		return diagnosticUnionText(c, left, enclosing)
	}
	return diagnosticListText(names, " | ")
}

// matchSubjectText names declared, the type of the subject of call, a
// $noMatch call, for EK4701: as TypeScript prints it when that is a name,
// or else as the subject's annotation names it, or by its cases.
func matchSubjectText(c *checker.Checker, declared *checker.Type, call *ast.Node) string {
	text := diagnosticUnionText(c, declared, call)
	structural := false
	for _, member := range members(declared) {
		structural = structural || spellsStructure(member, matchTypeText(c, member, call))
	}
	if !structural {
		return text
	}
	if symbol := c.GetSymbolAtLocation(declaredSubject(c, call.Arguments()[0])); symbol != nil {
		if declaration := symbol.ValueDeclaration(); declaration != nil && (ast.IsParameterDeclaration(declaration) || ast.IsVariableDeclaration(declaration) || ast.IsPropertyDeclaration(declaration)) {
			// The annotation names the subject's type only while no test before the match narrowed it.
			if annotation := declaration.Type(); annotation != nil && annotation.Kind == ast.KindTypeReference && c.GetReducedType(c.GetTypeFromTypeNode(annotation)) == c.GetReducedType(declared) {
				return scanner.GetTextOfNode(annotation)
			}
		}
	}
	return matchCasesText(c, declared, call)
}

// armMistypedKeys returns the keys of the properties that arm, an object
// pattern, tests against a literal that no member of domain has there, a
// mistyped case, and nil when it tests none:
//
//	match (s) { when { status: "a" }: 1; when { status: "bb" }: 2; }   // "bb" is no status
//
// TypeScript reports that comparison (TS2367). It reports none against null
// or undefined, nor for a signed zero, which is no === test, so those
// literals are not counted here. An or pattern is mistyped when each of its
// alternatives is.
func armMistypedKeys(c *checker.Checker, arm parser.MatchMemberArm, domain *checker.Type) []string {
	var keys []string
	for _, alternative := range arm.Alternatives {
		mistyped := armMistypedKeys(c, alternative, domain)
		if mistyped == nil {
			return nil
		}
		keys = append(keys, mistyped...)
	}
	if len(arm.Alternatives) != 0 {
		return keys
	}
	for _, property := range arm.Properties {
		written := armLiteralTest(c, property)
		if written == nil || written.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined) != 0 || parser.IsSignedNumberZero(armTestValue(property)) {
			continue
		}
		declares, admits := false, false
		for _, member := range members(domain) {
			field := c.GetTypeOfPropertyOfType(member, property.Key.Text())
			if field == nil {
				continue
			}
			declares = true
			admits = admits || !isLiteralTagType(field) || c.IsTypeAssignableTo(written, field)
		}
		if declares && !admits {
			keys = append(keys, property.Key.Text())
		}
	}
	return keys
}

// armTestValue returns the expression property's pattern compares with, or nil.
func armTestValue(property parser.MatchMemberProperty) *ast.Node {
	if property.Value == nil && property.Pattern != nil {
		return property.Pattern.Value
	}
	return property.Value
}

// armLiteralTest returns the type of the one literal that property's pattern
// compares a written key with, or nil when it compares with none.
func armLiteralTest(c *checker.Checker, property parser.MatchMemberProperty) *checker.Type {
	value := armTestValue(property)
	if value == nil || property.Computed {
		return nil
	}
	written := c.GetTypeAtLocation(value)
	if written == nil || written.Flags()&checker.TypeFlagsUnion != 0 || !isLiteralTagType(written) {
		return nil
	}
	return written
}

// mistypedArmsStandFor reports whether the arms of the match that call, a
// $noMatch call, ends that match no case of domain (armMistypedKeys) stand
// for every case in left, count cases in all. A mistyped arm stands for a
// case when no arm tests the case's own value of the key it mistypes: the
// arm was meant to cover that case, EK4701 beside TS2367 would name the case
// as if no arm stood for it, and the match reports the comparisons alone
// (#691). A case with no such arm stays EK4701, and so does every case when
// the match leaves more cases than it has mistyped arms:
//
//	type S = { status: "a" } | { status: "b" } | { status: "c" }
//	match (s) { when { status: "a" }: 1; when { status: "bb" }: 2; }   // TS2367, and EK4701 for b and c
//
//	type S = { status: "a"; mode: "m1" | "m2" } | { status: "b" }
//	match (s) { when { status: "a", mode: "m1" }: 1; when { status: "b" }: 2; when { status: "bb" }: 3; }
//	// TS2367, and EK4701 for m2: arms test the status of that case, "a"
func mistypedArmsStandFor(c *checker.Checker, call *ast.Node, domain *checker.Type, left []*checker.Type, count int) bool {
	arms := parser.MatchMemberArms(call)
	mistyped := 0
	var keys []string
	for _, arm := range arms {
		found := armMistypedKeys(c, arm, domain)
		if found == nil && arm.Advisory != nil {
			found = armMistypedKeys(c, *arm.Advisory, domain)
		}
		if found != nil {
			mistyped++
			keys = append(keys, found...)
		}
	}
	if mistyped == 0 || mistyped < count {
		return false
	}
	for _, leftCase := range left {
		if !slices.ContainsFunc(keys, func(key string) bool { return caseValueUntested(c, arms, leftCase, key) }) {
			return false
		}
	}
	return true
}

// caseValueUntested reports whether leftCase has a literal value at key that
// no arm compares key with.
func caseValueUntested(c *checker.Checker, arms []parser.MatchMemberArm, leftCase *checker.Type, key string) bool {
	field := c.GetTypeOfPropertyOfType(leftCase, key)
	if field == nil || !isLiteralTagType(field) {
		return false
	}
	var tested func(arm parser.MatchMemberArm, value *checker.Type) bool
	tested = func(arm parser.MatchMemberArm, value *checker.Type) bool {
		if arm.Advisory != nil && tested(*arm.Advisory, value) {
			return true
		}
		if slices.ContainsFunc(arm.Alternatives, func(alternative parser.MatchMemberArm) bool { return tested(alternative, value) }) {
			return true
		}
		return slices.ContainsFunc(arm.Properties, func(property parser.MatchMemberProperty) bool {
			written := armLiteralTest(c, property)
			return written != nil && property.Key.Text() == key && c.IsTypeAssignableTo(value, written)
		})
	}
	return slices.ContainsFunc(members(field), func(value *checker.Type) bool {
		return !slices.ContainsFunc(arms, func(arm parser.MatchMemberArm) bool { return tested(arm, value) })
	})
}

// leftCaseCount counts the cases of left, what the arms of call, a $noMatch
// call, leave of a tagged union: one for each member, and for a member whose
// _tag is itself a union, one for each tag no arm covers.
func leftCaseCount(c *checker.Checker, call *ast.Node, left *checker.Type) int {
	arms := parser.MatchMemberArms(call)
	count := 0
	for _, member := range members(left) {
		var tag *checker.Type
		if isFiniteMatchObjectType(member) {
			tag = c.GetTypeOfPropertyOfType(member, "_tag")
		}
		if tag == nil || !isLiteralTagType(tag) || tag.Flags()&checker.TypeFlagsUnion == 0 {
			count++
			continue
		}
		for _, tagCase := range members(tag) {
			if !slices.ContainsFunc(arms, func(arm parser.MatchMemberArm) bool { return memberArmCovers(c, arm, member, tagCase) }) {
				count++
			}
		}
	}
	return count
}
