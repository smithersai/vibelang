package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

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
// compares a written key with, or nil when it compares with none. Only a
// literal written in the pattern counts. A constant or an enum member has a
// literal type too, but its comparison is not typed against the subject, so
// TypeScript reports no TS2367 for it and the arm must not hide EK4701.
func armLiteralTest(c *checker.Checker, property parser.MatchMemberProperty) *checker.Type {
	value := armTestValue(property)
	if value == nil || property.Computed || !isWrittenLiteral(value) {
		return nil
	}
	written := c.GetTypeAtLocation(value)
	if written == nil || written.Flags()&checker.TypeFlagsUnion != 0 || !isLiteralTagType(written) {
		return nil
	}
	return written
}

// isWrittenLiteral reports whether node is a string, template, number,
// bigint or boolean literal, or a signed number or bigint literal.
func isWrittenLiteral(node *ast.Node) bool {
	node = ast.SkipParentheses(node)
	if ast.IsPrefixUnaryExpression(node) {
		operator := node.AsPrefixUnaryExpression().Operator
		operand := ast.SkipParentheses(node.AsPrefixUnaryExpression().Operand)
		return (operator == ast.KindMinusToken || operator == ast.KindPlusToken) && (operand.Kind == ast.KindNumericLiteral || operand.Kind == ast.KindBigIntLiteral)
	}
	switch node.Kind {
	case ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral, ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword:
		return true
	}
	return false
}

// mistypedArmsStandFor reports whether the arms of the match that call, a
// $noMatch call, ends that match no case of domain (armMistypedKeys) stand
// for every case in left, count cases in all, so that the match reports the
// comparisons alone (#691): EK4701 beside TS2367 would name a case as if no
// arm stood for it. all lists every case of the subject. Each case left
// needs a mistyped arm of its own (armStandsFor), so the match keeps EK4701
// when it leaves more cases than it has mistyped arms, or when two cases
// could only share one arm:
//
//	type S = { status: "a" } | { status: "b" } | { status: "c" }
//	match (s) { when { status: "a" }: 1; when { status: "bb" }: 2; }   // TS2367, and EK4701 for b and c
//
//	type S = { status: "a"; mode: "x" } | { status: "b" } | { status: "c" }
//	match (s) { when { status: "a" }: 1; when { status: "bb" }: 2; when { mode: "xx" }: 3; }
//	// TS2367 twice, and EK4701: "xx" mistypes a mode, which neither b nor c has
func mistypedArmsStandFor(c *checker.Checker, call *ast.Node, domain *checker.Type, all, left []*checker.Type, count int) bool {
	arms := parser.MatchMemberArms(call)
	var mistyped [][]string
	for _, arm := range arms {
		found := armMistypedKeys(c, arm, domain)
		if found == nil && arm.Advisory != nil {
			found = armMistypedKeys(c, *arm.Advisory, domain)
		}
		if found != nil {
			mistyped = append(mistyped, found)
		}
	}
	if len(mistyped) == 0 || len(mistyped) < count {
		return false
	}
	var covered []*checker.Type
	for _, each := range all {
		if !slices.ContainsFunc(left, func(leftCase *checker.Type) bool { return leftCase == each || c.IsTypeAssignableTo(leftCase, each) }) {
			covered = append(covered, each)
		}
	}
	// One arm for each case: assign arms to cases along augmenting paths.
	taken := make([]int, len(mistyped))
	for i := range taken {
		taken[i] = -1
	}
	var assign func(leftIndex int, seen []bool) bool
	assign = func(leftIndex int, seen []bool) bool {
		for armIndex, keys := range mistyped {
			if seen[armIndex] || !armStandsFor(c, arms, keys, left[leftIndex], covered) {
				continue
			}
			seen[armIndex] = true
			if taken[armIndex] < 0 || assign(taken[armIndex], seen) {
				taken[armIndex] = leftIndex
				return true
			}
		}
		return false
	}
	for leftIndex := range left {
		if !assign(leftIndex, make([]bool, len(mistyped))) {
			return false
		}
	}
	return true
}

// armStandsFor reports whether an arm that mistypes keys was meant for
// leftCase: at one of those keys the case has a literal value that no arm
// tests (caseValueUntested) and that no covered case has. Correcting the
// arm's literal to that value then covers the case and nothing covered
// before. A case that shares the value with a covered case differs from it
// on another property, which the mistyped arm does not test:
//
//	type S = { status: "a"; mode: "m1" | "m2" } | { status: "b" }
//	match (s) { when { mode: "m1" }: 1; when { status: "b" }: 2; when { status: "bb" }: 3; }
//	// TS2367, and EK4701 for a/m2: the covered a/m1 has its status
func armStandsFor(c *checker.Checker, arms []parser.MatchMemberArm, keys []string, leftCase *checker.Type, covered []*checker.Type) bool {
	return slices.ContainsFunc(keys, func(key string) bool {
		if !caseValueUntested(c, arms, leftCase, key) {
			return false
		}
		field := c.GetTypeOfPropertyOfType(leftCase, key)
		return !slices.ContainsFunc(covered, func(other *checker.Type) bool {
			otherField := c.GetTypeOfPropertyOfType(other, key)
			return otherField != nil && slices.ContainsFunc(members(field), func(value *checker.Type) bool { return c.IsTypeAssignableTo(value, otherField) })
		})
	})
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
