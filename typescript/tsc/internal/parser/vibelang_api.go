package parser

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

type apiTypedSchema struct {
	typeNode  *ast.TypeNode
	isVoid    bool
	hasStatus bool
	status    int
	loc       core.TextRange
}

type apiParsedInputs struct {
	pathType    *ast.TypeNode
	queryType   *ast.TypeNode
	headersType *ast.TypeNode
	bodyType    *ast.TypeNode
}

type apiParsedEndpoint struct {
	methodWord string
	methodFn   string
	name       string
	route      apiRouteInfo
	pathLoc    core.TextRange
	loc        core.TextRange
	inputs     apiParsedInputs
	success    apiTypedSchema
	errors     []apiTypedSchema
	duplicate  bool
}

type apiParsedGroup struct {
	name      string
	loc       core.TextRange
	endpoints []*apiParsedEndpoint
	duplicate bool
}

type apiParsedBody struct {
	hasBase     bool
	basePath    string
	baseLoc     core.TextRange
	flatGroup   apiParsedGroup
	namedGroups []apiParsedGroup
}

// scanStartOfVibeLangApi reports whether the current token (`api`) begins an
// `api Name { ... }` declaration on the same line, keeping `api` an ordinary
// identifier in every other syntactic position.
func (p *Parser) scanStartOfVibeLangApi() bool {
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "api" {
		return false
	}
	p.nextToken() // api
	if p.hasPrecedingLineBreak() || !p.isIdentifier() {
		return false
	}
	if p.token == ast.KindAsKeyword || p.token == ast.KindSatisfiesKeyword || p.token == ast.KindIsKeyword {
		return false
	}
	p.nextToken() // Name
	return p.token == ast.KindOpenBraceToken
}

// parseApiDeclaration parses `export? api Name { ... }` and lowers it directly
// to Effect 4.1.6 `HttpApi` / `HttpApiGroup` / `HttpApiEndpoint` / `HttpApiSchema`.
func (p *Parser) parseApiDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList) *ast.Node {
	apiWord := p.tokenRange()
	if p.scanner.HasUnicodeEscape() || p.scanner.HasExtendedUnicodeEscape() {
		p.parseErrorAtCurrentToken(diagnostics.Keywords_cannot_contain_escape_characters)
	}
	p.nextToken() // api
	name := p.parseBindingIdentifier()
	ambient := p.isVibeLangAmbientService(modifiers)
	if ambient {
		p.reportApiError(apiWord, apiCodeAmbientApi, "An api declaration creates a runtime HttpApi value and cannot appear in an ambient context. Use native declare const/type declarations for an ambient API.")
	}
	form := VibeSyntax{
		Kind:    VibeSyntaxDeclaration,
		Name:    VibeSyntaxApi,
		Head:    core.NewTextRange(apiWord.Pos(), name.End()),
		Ambient: ambient,
	}
	body := p.parseApiBody(name, &form)
	p.parseOptional(ast.KindSemicolonToken)
	form.Range = core.NewTextRange(scanner.SkipTrivia(p.sourceText, pos), p.nodePos())
	p.recordVibeSyntax(form)

	var expr *ast.Node
	declEnd := name.End()
	if !ambient {
		expr = p.lowerApiExpression(apiWord, name, body)
		declEnd = max(expr.End(), name.End())
	}
	declRange := core.NewTextRange(name.Pos(), declEnd)
	decl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, nil, expr), declRange)
	list := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(declRange, []*ast.Node{decl}), ast.NodeFlagsConst), declRange)
	statement := p.factory.NewVariableStatement(modifiers, list)
	p.finishNode(statement, pos)
	p.withJSDoc(statement, jsdoc)
	return statement
}

func (p *Parser) parseApiBody(apiName *ast.Node, form *VibeSyntax) apiParsedBody {
	body := apiParsedBody{
		flatGroup: apiParsedGroup{name: apiName.Text(), loc: apiName.Loc},
	}
	flatTracker := newApiGroupTracker(apiName.Text())
	seenGroups := map[string]bool{}
	form.Open = p.tokenRange()
	p.parseExpected(ast.KindOpenBraceToken)
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.parseOptional(ast.KindSemicolonToken) {
			continue
		}
		if p.token == ast.KindIdentifier {
			word := p.scanner.TokenText()
			if word == "base" {
				p.parseApiBaseClause(&body)
				continue
			}
			if word == "group" {
				grp := p.parseApiGroup(apiName.Text(), seenGroups, len(body.flatGroup.endpoints) > 0)
				body.namedGroups = append(body.namedGroups, grp)
				continue
			}
			if _, ok := apiMethodEndpointName(word); ok {
				if seenGroups[apiName.Text()] {
					p.reportApiError(p.tokenRange(), apiCodeDuplicateRoute, "Cannot mix flat endpoints with an explicit group named '"+apiName.Text()+"'.")
				}
				ep := p.parseApiEndpoint(flatTracker)
				body.flatGroup.endpoints = append(body.flatGroup.endpoints, ep)
				continue
			}
		}
		p.parseErrorAtCurrentToken(diagnostics.Declaration_or_statement_expected)
		p.nextToken()
	}
	if p.token == ast.KindCloseBraceToken {
		form.Close = p.tokenRange()
	}
	p.parseExpected(ast.KindCloseBraceToken)
	return body
}

func (p *Parser) parseApiBaseClause(body *apiParsedBody) {
	baseLoc := p.tokenRange()
	p.nextToken() // base
	if p.token != ast.KindStringLiteral {
		p.reportApiError(baseLoc, apiCodeMalformedPath, "API base clause expects a string literal path starting with '/'.")
		return
	}
	strLoc := p.tokenRange()
	raw := p.scanner.TokenValue()
	p.nextToken()
	p.parseOptional(ast.KindSemicolonToken)
	if errMsg := validateApiBasePath(raw); errMsg != "" {
		p.reportApiError(strLoc, apiCodeMalformedPath, errMsg)
		return
	}
	body.hasBase = true
	body.basePath = raw
	body.baseLoc = strLoc
}

func (p *Parser) parseApiGroup(apiName string, seenGroups map[string]bool, hasFlat bool) apiParsedGroup {
	grpStart := p.tokenRange()
	p.nextToken() // group
	grpName := p.parseBindingIdentifier()
	grp := apiParsedGroup{name: grpName.Text(), loc: core.NewTextRange(grpStart.Pos(), grpName.End())}
	if grp.name != "" {
		if seenGroups[grp.name] || (hasFlat && grp.name == apiName) {
			p.reportApiError(grpName.Loc, apiCodeDuplicateRoute, "Duplicate api group '"+grp.name+"'.")
			grp.duplicate = true
		}
		seenGroups[grp.name] = true
	}
	tracker := newApiGroupTracker(grp.name)
	p.parseExpected(ast.KindOpenBraceToken)
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.parseOptional(ast.KindSemicolonToken) {
			continue
		}
		if p.token == ast.KindIdentifier {
			if _, ok := apiMethodEndpointName(p.scanner.TokenText()); ok {
				grp.endpoints = append(grp.endpoints, p.parseApiEndpoint(tracker))
				continue
			}
		}
		p.parseErrorAtCurrentToken(diagnostics.Declaration_or_statement_expected)
		p.nextToken()
	}
	p.parseExpected(ast.KindCloseBraceToken)
	p.parseOptional(ast.KindSemicolonToken)
	return grp
}

func (p *Parser) parseApiEndpoint(tracker *apiGroupTracker) *apiParsedEndpoint {
	methodWord := p.scanner.TokenText()
	methodFn, _ := apiMethodEndpointName(methodWord)
	startLoc := p.tokenRange()
	p.nextToken() // HTTP method
	ep := &apiParsedEndpoint{methodWord: methodWord, methodFn: methodFn, pathLoc: startLoc}
	if p.token == ast.KindStringLiteral {
		ep.pathLoc = p.tokenRange()
		raw := p.scanner.TokenValue()
		p.nextToken()
		ep.route = parseApiRoutePath(raw)
		if ep.route.errMsg != "" {
			p.reportApiError(ep.pathLoc, apiCodeMalformedPath, ep.route.errMsg)
		}
	} else {
		p.reportApiError(startLoc, apiCodeMalformedPath, "Endpoint requires a route path string literal starting with '/'.")
		ep.route = apiRouteInfo{raw: "/", normalized: "/", errMsg: "missing"}
	}
	nameLoc := ep.pathLoc
	if p.token == ast.KindAsKeyword {
		p.nextToken()
		id := p.parseIdentifierName()
		ep.name = id.Text()
		nameLoc = id.Loc
	} else {
		ep.name = deriveApiEndpointName(methodWord, ep.route.staticParts)
	}
	if dupMsg := tracker.recordEndpoint(ep.name, methodWord, ep.route.normalized); dupMsg != "" {
		p.reportApiError(nameLoc, apiCodeDuplicateRoute, dupMsg)
		ep.duplicate = true
	}
	if p.token == ast.KindOpenParenToken {
		ep.inputs = p.parseApiInputSpec(methodWord)
	}
	if ep.route.errMsg == "" && ep.inputs.pathType != nil {
		if mismatch := checkApiPathParamsMatch(ep.route.params, ep.inputs.pathType); mismatch != "" {
			p.reportApiError(ep.inputs.pathType.Loc, apiCodePathMismatch, mismatch)
		}
	}
	if p.parseApiArrow() {
		ep.success, ep.errors = p.parseApiOutputSpec()
	} else {
		ep.success = apiTypedSchema{isVoid: true, loc: startLoc}
	}
	p.parseOptional(ast.KindSemicolonToken)
	ep.loc = core.NewTextRange(startLoc.Pos(), max(p.nodePos(), startLoc.End()))
	return ep
}

func (p *Parser) parseApiInputSpec(methodWord string) apiParsedInputs {
	var inputs apiParsedInputs
	p.nextToken() // (
	for p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile {
		if p.token != ast.KindIdentifier {
			p.parseErrorAtCurrentToken(diagnostics.Identifier_expected)
			p.nextToken()
			continue
		}
		secLoc := p.tokenRange()
		section := p.scanner.TokenText()
		p.nextToken()
		if !p.parseExpected(ast.KindColonToken) {
			break
		}
		typeNode := p.parseApiSchemaTypeExpr(false)
		p.assignApiInputSection(&inputs, methodWord, section, secLoc, typeNode)
		if p.parseOptional(ast.KindCommaToken) {
			continue
		}
		if p.token != ast.KindCloseParenToken {
			p.parseErrorAtCurrentToken(diagnostics.X_0_expected, ",")
			break
		}
	}
	p.parseExpected(ast.KindCloseParenToken)
	return inputs
}

func (p *Parser) assignApiInputSection(inputs *apiParsedInputs, methodWord, section string, secLoc core.TextRange, typeNode *ast.TypeNode) {
	switch section {
	case "path":
		inputs.pathType = typeNode
	case "query":
		inputs.queryType = typeNode
	case "headers":
		inputs.headersType = typeNode
	case "body":
		if apiMethodForbidsBody(methodWord) {
			p.reportApiError(core.NewTextRange(secLoc.Pos(), max(typeNode.End(), secLoc.End())), apiCodeBodyForbidden, methodWord+" endpoints cannot declare a request body.")
			return
		}
		inputs.bodyType = typeNode
	default:
		p.reportApiError(secLoc, apiCodeMalformedPath, "Unknown api input section '"+section+"'; expected path, query, headers, or body.")
	}
}

func (p *Parser) parseApiArrow() bool {
	if p.token == ast.KindMinusToken {
		end := p.scanner.TokenEnd()
		p.nextToken()
		if p.token == ast.KindGreaterThanToken && p.scanner.TokenStart() == end {
			p.nextToken()
			return true
		}
	}
	p.parseErrorAtCurrentToken(diagnostics.X_0_expected, "->")
	return false
}

func (p *Parser) parseApiOutputSpec() (apiTypedSchema, []apiTypedSchema) {
	var success apiTypedSchema
	if p.token == ast.KindVoidKeyword {
		success = apiTypedSchema{isVoid: true, loc: p.tokenRange()}
		p.nextToken()
	} else {
		t := p.parseApiSchemaTypeExpr(false)
		success = apiTypedSchema{typeNode: t, loc: t.Loc}
	}
	if code, ok := p.parseApiStatusAnnotation(false); ok {
		success.hasStatus = true
		success.status = code
	}
	var errs []apiTypedSchema
	if p.parseOptional(ast.KindExclamationToken) {
		for p.token != ast.KindEndOfFile && p.token != ast.KindCloseBraceToken {
			et := p.parseApiSchemaTypeExpr(true)
			entry := apiTypedSchema{typeNode: et, loc: et.Loc}
			if code, ok := p.parseApiStatusAnnotation(true); ok {
				entry.hasStatus = true
				entry.status = code
			}
			errs = append(errs, entry)
			if !p.parseOptional(ast.KindBarToken) {
				break
			}
		}
	}
	return success, errs
}

func (p *Parser) parseApiStatusAnnotation(isError bool) (int, bool) {
	if p.token != ast.KindAtToken {
		return 0, false
	}
	atLoc := p.tokenRange()
	p.nextToken() // @
	neg := p.parseOptional(ast.KindMinusToken)
	if p.token != ast.KindNumericLiteral {
		p.reportApiError(atLoc, apiCodeInvalidStatus, "Expected numeric HTTP status code after '@'.")
		return 0, false
	}
	numLoc := core.NewTextRange(atLoc.Pos(), p.scanner.TokenEnd())
	raw := p.scanner.TokenText()
	p.nextToken()
	code, err := strconv.Atoi(raw)
	if err != nil {
		p.reportApiError(numLoc, apiCodeInvalidStatus, "HTTP status code '"+raw+"' must be an integer.")
		return 0, false
	}
	if neg {
		code = -code
	}
	if errMsg := validateApiStatusCode(code, isError); errMsg != "" {
		p.reportApiError(numLoc, apiCodeInvalidStatus, errMsg)
		return 0, false
	}
	return code, true
}

func (p *Parser) parseApiSchemaTypeExpr(singleError bool) *ast.TypeNode {
	savedReadonly := p.vibelangImplicitReadonly
	savedFieldMode := p.vibelangSchemaFieldMode
	savedDeclName := p.vibelangSchemaDeclName
	p.vibelangImplicitReadonly = true
	p.vibelangSchemaFieldMode = true
	p.vibelangSchemaDeclName = ""
	hasBrand, brandTag, brandLoc := p.parseSchemaBrandPrefix("")
	var typeNode *ast.TypeNode
	if p.isStartOfFunctionTypeOrConstructorType() {
		typeNode = p.parseFunctionOrConstructorType()
	} else if singleError {
		typeNode = p.parseIntersectionTypeOrHigher()
	} else {
		typeNode = p.parseUnionTypeOrHigher()
	}
	constraints := p.parseSchemaWhereSuffix()
	p.vibelangImplicitReadonly = savedReadonly
	p.vibelangSchemaFieldMode = savedFieldMode
	p.vibelangSchemaDeclName = savedDeclName
	if hasBrand || len(constraints) > 0 {
		endPos := typeNode.End()
		if len(constraints) > 0 {
			endPos = constraints[len(constraints)-1].loc.End()
		}
		if p.vibelangSchemaRefinements == nil {
			p.vibelangSchemaRefinements = make(map[*ast.Node]*vibelangSchemaRefinement)
		}
		p.vibelangSchemaRefinements[typeNode] = &vibelangSchemaRefinement{
			hasBrand: hasBrand, brandTag: brandTag, brandLoc: brandLoc, constraints: constraints, endPos: endPos,
		}
	}
	return typeNode
}
