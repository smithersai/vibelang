package parser

import "github.com/microsoft/TypeScript/tsc/internal/ast"

// MatchMemberProperty retains a source key and its finite-case sub-pattern.
type MatchMemberProperty struct {
	Key      *ast.Node
	Computed bool
	Value    *ast.Node       // nil for a presence test or irrefutable capture
	Pattern  *MatchMemberArm // recursive advisory coverage only
	Nested   *MatchMemberArm // an object pattern on the property that tests no value: it counts when the property's type cannot fail it
}

// MatchMemberArm retains coverage independently of generated flow narrowing.
// Unsupported patterns contribute no proof.
type MatchMemberArm struct {
	Value        *ast.Node
	Irrefutable  bool
	Advisory     *MatchMemberArm // does not participate in EK4701 or lowering
	Properties   []MatchMemberProperty
	Alternatives []MatchMemberArm
}

var matchMemberArmsKey = ast.NewSourceFileDataKey[map[*ast.Node][]MatchMemberArm]()

func MatchMemberArms(call *ast.Node) []MatchMemberArm {
	file := ast.GetSourceFileOfNode(call)
	if file == nil {
		return nil
	}
	return file.GetOrComputeData(matchMemberArmsKey, func(*ast.SourceFile) map[*ast.Node][]MatchMemberArm { return nil })[call]
}

func memberCoverageArm(pat *pattern) MatchMemberArm {
	pat = coveragePattern(pat)
	if pat == nil {
		return MatchMemberArm{}
	}
	if pat.kind == patternLiteral || pat.kind == patternValue {
		return MatchMemberArm{Value: pat.expr}
	}
	if pat.kind == patternOr {
		out := MatchMemberArm{}
		for _, item := range pat.items {
			out.Alternatives = append(out.Alternatives, memberCoverageArm(item))
		}
		return out
	}
	if pat.kind != patternObject || len(pat.items) != 0 || pat.rest != nil && coveragePattern(pat.rest).kind != patternBinding {
		return MatchMemberArm{}
	}
	out := MatchMemberArm{}
	for _, clause := range pat.clauses {
		if clause.key == nil {
			return MatchMemberArm{}
		}
		property := MatchMemberProperty{Key: clause.key, Computed: clause.computed}
		sub := coveragePattern(clause.pattern)
		if sub != nil && sub.kind != patternBinding {
			nested, ok := presenceCoverageArm(sub)
			switch {
			case ok && !clause.optional:
				property.Nested = &nested
			case sub.kind != patternLiteral && sub.kind != patternValue:
				return MatchMemberArm{}
			default:
				property.Value = sub.expr
			}
		}
		out.Properties = append(out.Properties, property)
	}
	return out
}

// presenceCoverageArm returns the properties of pat when it is an object
// pattern that tests no value: each clause names a required key and binds it,
// only requires it, or matches it with such an object pattern again.
//
//	when { _tag: "A", inner: { let x } }: x;        // inner: { let x } tests no value
//	when { _tag: "A", inner: { x: "on" } }: 1;      // a literal can fail: not one
//
// Whether the pattern can fail is then a question of the property's type,
// which the checker answers (memberArmCovers in package vibelang).
func presenceCoverageArm(pat *pattern) (MatchMemberArm, bool) {
	if pat.kind != patternObject || len(pat.items) != 0 || pat.rest != nil && coveragePattern(pat.rest).kind != patternBinding {
		return MatchMemberArm{}, false
	}
	out := MatchMemberArm{}
	for _, clause := range pat.clauses {
		if clause.key == nil || clause.computed || clause.optional {
			return MatchMemberArm{}, false
		}
		property := MatchMemberProperty{Key: clause.key}
		if sub := coveragePattern(clause.pattern); sub != nil && sub.kind != patternBinding {
			nested, ok := presenceCoverageArm(sub)
			if !ok {
				return MatchMemberArm{}, false
			}
			property.Nested = &nested
		}
		out.Properties = append(out.Properties, property)
	}
	return out, true
}

func (p *Parser) recordMatchMemberArms(call *ast.Node, info *matchInfo) {
	if p.vibelangMatchMemberArms == nil {
		p.vibelangMatchMemberArms = map[*ast.Node][]MatchMemberArm{}
	}
	for _, arm := range info.arms {
		member := memberCoverageArm(arm.pattern)
		advisory := advisoryCoverageArm(arm.pattern)
		member.Advisory = &advisory
		p.vibelangMatchMemberArms[call] = append(p.vibelangMatchMemberArms[call], member)
	}
}

func (p *Parser) attachMatchMemberArms(file *ast.SourceFile) {
	file.GetOrComputeData(matchMemberArmsKey, func(*ast.SourceFile) map[*ast.Node][]MatchMemberArm { return p.vibelangMatchMemberArms })
}

// advisoryCoverageArm retains nested literal object patterns for warnings.
// The existing finite-case metadata and all executable tests stay unchanged.
func advisoryCoverageArm(pat *pattern) MatchMemberArm {
	pat = coveragePattern(pat)
	if pat == nil {
		return MatchMemberArm{}
	}
	switch pat.kind {
	case patternBinding:
		return MatchMemberArm{Irrefutable: true}
	case patternLiteral, patternValue:
		return MatchMemberArm{Value: pat.expr}
	case patternOr:
		out := MatchMemberArm{}
		for _, item := range pat.items {
			out.Alternatives = append(out.Alternatives, advisoryCoverageArm(item))
		}
		return out
	case patternObject:
		if len(pat.items) != 0 || pat.rest != nil && coveragePattern(pat.rest).kind != patternBinding {
			return MatchMemberArm{}
		}
		out := MatchMemberArm{}
		for _, clause := range pat.clauses {
			if clause.key == nil {
				return MatchMemberArm{}
			}
			sub := advisoryCoverageArm(clause.pattern)
			if clause.pattern == nil {
				sub = MatchMemberArm{Irrefutable: true}
			}
			out.Properties = append(out.Properties, MatchMemberProperty{Key: clause.key, Computed: clause.computed, Pattern: &sub})
		}
		return out
	}
	return MatchMemberArm{}
}
