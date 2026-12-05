package parser

import (
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-77: Nominal `brand` and refinement `where` on `schema` declarations.
//
//	export schema NoteId = brand string
//	export schema Port   = int where 1..65535
//	export schema Ratio  = number where 0..<1
//	export schema Email  = brand string where /^[^@\s]+@[^@\s]+\.[^@\s]+$/
//	export schema Slug   = string where /^[a-z0-9-]+$/ && (s) => s.length <= 64
//
// Lowers strictly to Effect 4's `Schema.check(...)` and `Schema.brand(...)`
// chained via `.pipe(...)`, with `where` always applied before `brand`.

type schemaConstraintKind uint8

const (
	schemaConstraintRange schemaConstraintKind = iota + 1
	schemaConstraintRegex
	schemaConstraintFilter
)

type schemaWhereConstraint struct {
	kind       schemaConstraintKind
	loc        core.TextRange
	minExpr    *ast.Node
	maxExpr    *ast.Node
	minVal     float64
	maxVal     float64
	hasBounds  bool
	exclusive  bool
	regexNode  *ast.Node
	filterExpr *ast.Node
}

type vibelangSchemaRefinement struct {
	hasBrand    bool
	brandTag    string
	brandLoc    core.TextRange
	constraints []schemaWhereConstraint
	endPos      int
}

// IsSchemaRefinedPipe reports whether node is a `.pipe(Schema.check(...), Schema.brand(...))`
// call synthesized by VIP-77 for a branded or refined schema.
func IsSchemaRefinedPipe(node *ast.Node) bool {
	if node == nil || node.Kind != ast.KindCallExpression || node.Flags&ast.NodeFlagsReparsed == 0 {
		return false
	}
	callee := node.Expression()
	if callee == nil || callee.Kind != ast.KindPropertyAccessExpression || callee.Name().Text() != "pipe" {
		return false
	}
	for _, arg := range node.Arguments() {
		if arg.Kind != ast.KindCallExpression || arg.Expression() == nil || arg.Expression().Kind != ast.KindPropertyAccessExpression {
			return false
		}
		method := arg.Expression().Name().Text()
		if method != "check" && method != "brand" {
			return false
		}
	}
	return len(node.Arguments()) > 0
}

// parseVibeLangSchemaFieldTypeAnnotation parses `: [brand ["tag"]] Type [where ...]`
// for a field inside a `schema`, `schema data`, or `schema error` body.
func (p *Parser) parseVibeLangSchemaFieldTypeAnnotation(fieldName *ast.Node) *ast.TypeNode {
	if !p.parseOptional(ast.KindColonToken) {
		return nil
	}
	defaultBrand := ""
	if fieldName != nil && ast.IsPropertyNameLiteral(fieldName) {
		if p.vibelangSchemaDeclName != "" {
			defaultBrand = p.vibelangSchemaDeclName + "." + fieldName.Text()
		} else {
			defaultBrand = fieldName.Text()
		}
	}
	return p.parseVibeLangSchemaTypeExpr(defaultBrand)
}

// parseVibeLangSchemaTypeExpr parses `[brand ["tag"]] Type [where Constraint (&& Constraint)*]`
// and records any brand/refinement metadata on the returned TypeNode.
func (p *Parser) parseVibeLangSchemaTypeExpr(defaultBrand string) *ast.TypeNode {
	start := scanner.SkipTrivia(p.sourceText, p.nodePos())
	hasBrand, brandTag, brandLoc := p.parseSchemaBrandPrefix(defaultBrand)
	typeNode := p.parseType()
	constraints := p.parseSchemaWhereSuffix()
	if !hasBrand && len(constraints) == 0 {
		return typeNode
	}
	endPos := typeNode.End()
	if len(constraints) > 0 {
		endPos = constraints[len(constraints)-1].loc.End()
	}
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxSchemaRefinement, Range: core.NewTextRange(start, endPos)})
	if p.vibelangSchemaRefinements == nil {
		p.vibelangSchemaRefinements = make(map[*ast.Node]*vibelangSchemaRefinement)
	}
	p.vibelangSchemaRefinements[typeNode] = &vibelangSchemaRefinement{
		hasBrand:    hasBrand,
		brandTag:    brandTag,
		brandLoc:    brandLoc,
		constraints: constraints,
		endPos:      endPos,
	}
	return typeNode
}

// parseSchemaBrandPrefix parses an optional contextual `brand ["tag"]` prefix
// when followed by a type start on the same line, preserving bare `brand` type references.
func (p *Parser) parseSchemaBrandPrefix(defaultBrand string) (bool, string, core.TextRange) {
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "brand" {
		return false, "", core.TextRange{}
	}
	if !p.lookAhead((*Parser).scanSchemaBrandPrefix) {
		return false, "", core.TextRange{}
	}
	brandLoc := p.tokenRange()
	p.nextToken() // brand
	tag := defaultBrand
	if p.token == ast.KindStringLiteral {
		tag = p.scanner.TokenValue()
		brandLoc = core.NewTextRange(brandLoc.Pos(), p.scanner.TokenEnd())
		p.nextToken()
	}
	for p.token == ast.KindIdentifier && p.scanner.TokenText() == "brand" && p.lookAhead((*Parser).scanSchemaBrandPrefix) {
		p.reportSchemaBrandWhereError(p.tokenRange(), 7706, "Duplicate `brand` modifier on the same schema type.")
		p.nextToken()
		if p.token == ast.KindStringLiteral {
			p.nextToken()
		}
	}
	return true, tag, brandLoc
}

// scanSchemaBrandPrefix reports whether the current `brand` token is followed
// by an optional string literal tag and a schema type start on the same line.
func (p *Parser) scanSchemaBrandPrefix() bool {
	brandEnd := p.scanner.TokenEnd()
	p.nextToken() // consume brand
	if p.hasPrecedingLineBreak() {
		return false
	}
	hasTag := false
	if p.token == ast.KindStringLiteral {
		hasTag = true
		p.nextToken()
		if p.hasPrecedingLineBreak() {
			return false
		}
	}
	if !hasTag {
		// `brand<T>`, `brand | X` and `brand & X` reference a type named `brand`.
		if p.token == ast.KindLessThanToken || p.token == ast.KindBarToken || p.token == ast.KindAmpersandToken {
			return false
		}
		if p.token == ast.KindOpenBracketToken && p.scanner.TokenFullStart() == brandEnd {
			return false
		}
	}
	if p.token == ast.KindIdentifier && p.scanner.TokenText() == "where" {
		return false
	}
	return p.isStartOfType(false)
}

// parseSchemaWhereSuffix parses an optional `where Constraint (&& Constraint)*`
// refinement clause after a schema type.
func (p *Parser) parseSchemaWhereSuffix() []schemaWhereConstraint {
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "where" || p.hasPrecedingLineBreak() {
		return nil
	}
	p.nextToken() // where
	var out []schemaWhereConstraint
	for {
		c, ok := p.parseSchemaWhereConstraint()
		if ok {
			out = append(out, c)
		}
		if !p.parseOptional(ast.KindAmpersandAmpersandToken) {
			break
		}
	}
	return out
}

// parseSchemaWhereConstraint parses one constraint: a numeric range (`a..b` or
// `a..<b`), a regular expression literal (`/.../`), or a filter predicate lambda.
func (p *Parser) parseSchemaWhereConstraint() (schemaWhereConstraint, bool) {
	if p.token == ast.KindSlashToken || p.token == ast.KindSlashEqualsToken {
		p.reScanSlashToken()
	}
	if p.token == ast.KindRegularExpressionLiteral {
		node := p.parseLiteralExpression()
		return schemaWhereConstraint{kind: schemaConstraintRegex, loc: node.Loc, regexNode: node}, true
	}
	if p.token == ast.KindNumericLiteral || (p.token == ast.KindMinusToken && p.lookAhead((*Parser).scanSignedNumericStart)) {
		return p.parseSchemaRangeConstraint()
	}
	pos := p.nodePos()
	expr := p.parseAssignmentExpressionOrHigher()
	if expr == nil {
		return schemaWhereConstraint{}, false
	}
	return schemaWhereConstraint{
		kind:       schemaConstraintFilter,
		loc:        core.NewTextRange(pos, expr.End()),
		filterExpr: expr,
	}, true
}

func (p *Parser) scanSignedNumericStart() bool {
	p.nextToken()
	return p.token == ast.KindNumericLiteral
}

// parseSchemaRangeConstraint parses `a..b` or `a..<b`, handling TypeScript's
// scanner reading `1..65535` as `NumericLiteral("1.")` + `NumericLiteral(".65535")`
// and `0.5..10` as `NumericLiteral("0.5")` + `KindDotToken` + `NumericLiteral(".10")`.
func (p *Parser) parseSchemaRangeConstraint() (schemaWhereConstraint, bool) {
	pos := p.nodePos()
	minExpr, minVal, trailingDot, minOK := p.parseSchemaRangeBound(true)
	if !trailingDot {
		if !p.parseOptional(ast.KindDotToken) {
			p.reportSchemaBrandWhereError(core.NewTextRange(pos, p.nodePos()), 7702, "Invalid `where` range; expected `min..max` or `min..<max`.")
			return schemaWhereConstraint{}, false
		}
	}
	var maxExpr *ast.Node
	var maxVal float64
	var maxOK bool
	exclusive := false
	if p.token == ast.KindNumericLiteral && strings.HasPrefix(p.scanner.TokenText(), ".") {
		maxExpr, maxVal, maxOK = p.parseSchemaLeadingDotBound()
	} else {
		if !p.parseOptional(ast.KindDotToken) {
			p.reportSchemaBrandWhereError(core.NewTextRange(pos, p.nodePos()), 7702, "Invalid `where` range; expected `min..max` or `min..<max`.")
			return schemaWhereConstraint{}, false
		}
		exclusive = p.parseOptional(ast.KindLessThanToken)
		maxExpr, maxVal, _, maxOK = p.parseSchemaRangeBound(false)
	}
	loc := core.NewTextRange(pos, p.nodePos())
	if !minOK || !maxOK {
		p.reportSchemaBrandWhereError(loc, 7702, "Invalid `where` range bound; expected numeric literals in `min..max`.")
		return schemaWhereConstraint{}, false
	}
	return schemaWhereConstraint{
		kind:      schemaConstraintRange,
		loc:       loc,
		minExpr:   minExpr,
		maxExpr:   maxExpr,
		minVal:    minVal,
		maxVal:    maxVal,
		hasBounds: true,
		exclusive: exclusive,
	}, true
}

// parseSchemaLeadingDotBound extracts the upper bound from a token like `".65535"`
// where the leading `.` is the second dot of `..`.
func (p *Parser) parseSchemaLeadingDotBound() (*ast.Node, float64, bool) {
	tokLoc := p.tokenRange()
	raw := strings.TrimPrefix(p.scanner.TokenText(), ".")
	prevEnd := p.scanner.TokenEnd()
	p.nextToken()
	if p.token == ast.KindNumericLiteral && p.scanner.TokenFullStart() == prevEnd && strings.HasPrefix(p.scanner.TokenText(), ".") && !strings.Contains(raw, ".") {
		raw += p.scanner.TokenText()
		tokLoc = core.NewTextRange(tokLoc.Pos(), p.scanner.TokenEnd())
		p.nextToken()
	}
	val, err := strconv.ParseFloat(strings.ReplaceAll(raw, "_", ""), 64)
	if err != nil {
		return nil, 0, false
	}
	lit := p.vibelangSynthesized(p.factory.NewNumericLiteral(raw, ast.TokenFlagsNone), tokLoc)
	return lit, val, true
}

// parseSchemaRangeBound reads one signed or unsigned numeric literal bound.
// When allowTrailingDot is true, a raw literal like `"1."` splits its trailing
// dot as the first `.` of `..`.
func (p *Parser) parseSchemaRangeBound(allowTrailingDot bool) (*ast.Node, float64, bool, bool) {
	neg := false
	negPos := p.nodePos()
	if p.token == ast.KindMinusToken {
		neg = true
		p.nextToken()
	}
	if p.token != ast.KindNumericLiteral {
		return nil, 0, false, false
	}
	tokLoc := p.tokenRange()
	raw := p.scanner.TokenText()
	trailingDot := false
	if allowTrailingDot && strings.HasSuffix(raw, ".") && !strings.Contains(raw[:len(raw)-1], ".") {
		raw = raw[:len(raw)-1]
		trailingDot = true
	}
	p.nextToken()
	val, err := strconv.ParseFloat(strings.ReplaceAll(raw, "_", ""), 64)
	if err != nil {
		return nil, 0, trailingDot, false
	}
	lit := p.vibelangSynthesized(p.factory.NewNumericLiteral(raw, ast.TokenFlagsNone), tokLoc)
	if neg {
		val = -val
		lit = p.vibelangSpanning(p.factory.NewPrefixUnaryExpression(ast.KindMinusToken, lit), core.NewTextRange(negPos, tokLoc.End()))
	}
	return lit, val, trailingDot, true
}

// applyVibeLangSchemaRefinement wraps baseExpr in `.pipe(Schema.check(...), Schema.brand(...))`
// when typeNode carried VIP-77 `brand` or `where` clauses.
func (p *Parser) applyVibeLangSchemaRefinement(typeNode *ast.Node, baseExpr *ast.Node) *ast.Node {
	if p.vibelangSchemaRefinements == nil {
		return baseExpr
	}
	ref := p.vibelangSchemaRefinements[typeNode]
	if ref == nil {
		return baseExpr
	}
	span := core.NewTextRange(baseExpr.Pos(), max(baseExpr.End(), ref.endPos))
	var pipeArgs []*ast.Node
	if len(ref.constraints) > 0 {
		// One `Schema.check` per constraint, in source order (VIP-77 §2).
		for i, check := range p.lowerSchemaWhereChecks(typeNode, ref.constraints) {
			pipeArgs = append(pipeArgs, p.vibelangSchemaCall("check", ref.constraints[i].loc, check))
		}
	}
	if ref.hasBrand {
		tagLit := p.vibelangSynthesized(p.factory.NewStringLiteral(ref.brandTag, ast.TokenFlagsNone), ref.brandLoc)
		pipeArgs = append(pipeArgs, p.vibelangSchemaCall("brand", ref.brandLoc, tagLit))
	}
	if len(pipeArgs) == 0 {
		return baseExpr
	}
	pipeProp := p.vibelangSchemaMember(baseExpr, "pipe", p.vibelangCalleeAnchor(span))
	call := p.vibelangSpanning(p.factory.NewCallExpression(pipeProp, nil, nil, p.newNodeList(span, pipeArgs), ast.NodeFlagsNone), span)
	call.Flags |= ast.NodeFlagsReparsed
	return call
}

func (p *Parser) lowerSchemaWhereChecks(typeNode *ast.Node, constraints []schemaWhereConstraint) []*ast.Node {
	var checks []*ast.Node
	for _, c := range constraints {
		switch c.kind {
		case schemaConstraintRange:
			if !schemaBaseAllowsNumeric(typeNode) || (c.hasBounds && (c.minVal > c.maxVal || (c.exclusive && c.minVal >= c.maxVal))) {
				p.reportSchemaBrandWhereError(c.loc, 7702, "Invalid `where` range: requires a numeric base schema and `min <= max` (or `min < max` for `..<`).")
			}
			checks = append(checks, p.lowerSchemaBetweenCheck(c))
		case schemaConstraintRegex:
			if !schemaBaseAllowsString(typeNode) {
				p.reportSchemaBrandWhereError(c.loc, 7703, "Regex `where /.../` constraint requires a `string` base schema.")
			}
			checks = append(checks, p.vibelangSchemaCall("isPattern", c.loc, c.regexNode))
		case schemaConstraintFilter:
			checks = append(checks, p.vibelangSchemaCall("makeFilter", c.loc, c.filterExpr))
		}
	}
	return checks
}

func (p *Parser) lowerSchemaBetweenCheck(c schemaWhereConstraint) *ast.Node {
	props := []*ast.Node{
		p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, p.mIdent("minimum", c.minExpr.Loc), nil, nil, c.minExpr), c.minExpr.Loc),
		p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, p.mIdent("maximum", c.maxExpr.Loc), nil, nil, c.maxExpr), c.maxExpr.Loc),
	}
	if c.exclusive {
		trueNode := p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindTrueKeyword), c.loc)
		props = append(props, p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, p.mIdent("exclusiveMaximum", c.loc), nil, nil, trueNode), c.loc))
	}
	opts := p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(c.loc, props), false), c.loc)
	return p.vibelangSchemaCall("isBetween", c.loc, opts)
}

func schemaBaseAllowsNumeric(typeNode *ast.Node) bool {
	for typeNode != nil && typeNode.Kind == ast.KindParenthesizedType {
		typeNode = typeNode.AsParenthesizedTypeNode().Type
	}
	if typeNode == nil {
		return true
	}
	switch typeNode.Kind {
	case ast.KindNumberKeyword, ast.KindTypeReference:
		return true
	case ast.KindStringKeyword, ast.KindBooleanKeyword, ast.KindBigIntKeyword, ast.KindSymbolKeyword, ast.KindUndefinedKeyword, ast.KindTypeLiteral, ast.KindArrayType, ast.KindTupleType:
		return false
	}
	return true
}

func schemaBaseAllowsString(typeNode *ast.Node) bool {
	for typeNode != nil && typeNode.Kind == ast.KindParenthesizedType {
		typeNode = typeNode.AsParenthesizedTypeNode().Type
	}
	if typeNode == nil {
		return true
	}
	if typeNode.Kind == ast.KindTypeReference {
		ref := typeNode.AsTypeReferenceNode()
		if ast.IsIdentifier(ref.TypeName) && ref.TypeName.Text() == "int" && ref.TypeArguments == nil {
			return false
		}
		return true
	}
	switch typeNode.Kind {
	case ast.KindStringKeyword:
		return true
	case ast.KindNumberKeyword, ast.KindBooleanKeyword, ast.KindBigIntKeyword, ast.KindSymbolKeyword, ast.KindUndefinedKeyword, ast.KindTypeLiteral, ast.KindArrayType, ast.KindTupleType:
		return false
	}
	return true
}

// isVibeLangIntType reports whether typeNode is the contextual `int` schema type.
func isVibeLangIntType(typeNode *ast.Node) bool {
	if typeNode == nil || typeNode.Kind != ast.KindTypeReference {
		return false
	}
	ref := typeNode.AsTypeReferenceNode()
	return ast.IsIdentifier(ref.TypeName) && ref.TypeName.Text() == "int" && (ref.TypeArguments == nil || len(ref.TypeArguments.Nodes) == 0)
}

func (p *Parser) reportSchemaBrandWhereError(loc core.TextRange, code int32, msg string) {
	start := scanner.SkipTrivia(p.sourceText, loc.Pos())
	end := max(loc.End(), start)
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, core.NewTextRange(start, end), "EK", diagnostics.CategoryError, code, msg))
	p.hasParseError = true
}

// parseVibeLangTypeAliasType parses a non-schema type alias RHS in `.vibe` files
// and diagnoses misplaced VIP-77 `brand` or `where` clauses with EK7701.
func (p *Parser) parseVibeLangTypeAliasType() *ast.TypeNode {
	if p.token == ast.KindIdentifier && p.scanner.TokenText() == "brand" && p.lookAhead((*Parser).scanSchemaBrandPrefix) {
		p.reportSchemaBrandWhereError(p.tokenRange(), 7701, "`brand` can only be used in a `schema` type position; declare a `schema` instead.")
		p.nextToken()
		if p.token == ast.KindStringLiteral {
			p.nextToken()
		}
	}
	typeNode := p.parseType()
	if p.token == ast.KindIdentifier && p.scanner.TokenText() == "where" && !p.hasPrecedingLineBreak() {
		p.reportSchemaBrandWhereError(p.tokenRange(), 7701, "`where` refinements can only be used in a `schema` type position; declare a `schema` instead.")
		_ = p.parseSchemaWhereSuffix()
	}
	return typeNode
}

// parseVibeLangNonSchemaFieldTypeAnnotation parses a `: Type` annotation
// outside a schema in `.vibe` files and diagnoses misplaced `brand`/`where` with EK7701.
func (p *Parser) parseVibeLangNonSchemaFieldTypeAnnotation() *ast.TypeNode {
	if !p.parseOptional(ast.KindColonToken) {
		return nil
	}
	return p.parseVibeLangTypeAliasType()
}

// parseVibeLangClassFieldTypeAnnotation parses `: Type` on a class field. A
// field of a `schema error` body is a schema field and takes VIP-77 `brand`
// and `where`; any other class field is an ordinary type annotation.
func (p *Parser) parseVibeLangClassFieldTypeAnnotation(name *ast.Node) *ast.TypeNode {
	if !p.vibelangFieldBody || p.vibelangSchemaErrorName == "" {
		return p.parseTypeAnnotation()
	}
	savedDeclName, savedFieldMode := p.vibelangSchemaDeclName, p.vibelangSchemaFieldMode
	p.vibelangSchemaDeclName, p.vibelangSchemaFieldMode = p.vibelangSchemaErrorName, true
	typeNode := p.parseVibeLangSchemaFieldTypeAnnotation(name)
	p.vibelangSchemaDeclName, p.vibelangSchemaFieldMode = savedDeclName, savedFieldMode
	return typeNode
}
