package parser

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

func (p *Parser) lowerApiExpression(apiWord core.TextRange, apiName *ast.Node, body apiParsedBody) *ast.Node {
	at := p.vibelangCalleeAnchor(apiWord)
	expr := p.vibelangApiCall("HttpApi", "make", at, p.vibelangApiString(apiName.Text(), apiName.Loc))
	var groups []*ast.Node
	if len(body.flatGroup.endpoints) > 0 {
		groups = append(groups, p.lowerApiGroup(body.flatGroup, apiWord))
	}
	for _, grp := range body.namedGroups {
		if !grp.duplicate {
			groups = append(groups, p.lowerApiGroup(grp, apiWord))
		}
	}
	if len(groups) > 0 {
		expr = p.vibelangApiMethodCall(expr, "add", at, groups...)
	}
	if body.hasBase {
		expr = p.vibelangApiMethodCall(expr, "prefix", body.baseLoc, p.vibelangApiString(body.basePath, body.baseLoc))
	}
	return expr
}

func (p *Parser) lowerApiGroup(grp apiParsedGroup, fallback core.TextRange) *ast.Node {
	anchor := grp.loc
	if anchor.End() <= anchor.Pos() {
		anchor = fallback
	}
	at := p.vibelangCalleeAnchor(anchor)
	expr := p.vibelangApiCall("HttpApiGroup", "make", at, p.vibelangApiString(grp.name, anchor))
	var eps []*ast.Node
	for _, ep := range grp.endpoints {
		if !ep.duplicate {
			eps = append(eps, p.lowerApiEndpoint(ep, fallback))
		}
	}
	if len(eps) > 0 {
		expr = p.vibelangApiMethodCall(expr, "add", at, eps...)
	}
	return expr
}

func (p *Parser) lowerApiEndpoint(ep *apiParsedEndpoint, fallback core.TextRange) *ast.Node {
	anchor := ep.pathLoc
	if anchor.End() <= anchor.Pos() {
		anchor = fallback
	}
	at := p.vibelangCalleeAnchor(anchor)
	routePath := ep.route.raw
	if ep.route.errMsg != "" {
		routePath = "/"
	}
	props := p.lowerApiEndpointOptions(ep, anchor)
	opts := p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), true), anchor)
	return p.vibelangApiCall(
		"HttpApiEndpoint",
		ep.methodFn,
		at,
		p.vibelangApiString(ep.name, anchor),
		p.vibelangApiString(routePath, anchor),
		opts,
	)
}

func (p *Parser) lowerApiEndpointOptions(ep *apiParsedEndpoint, anchor core.TextRange) []*ast.Node {
	var props []*ast.Node
	if ep.inputs.pathType != nil {
		props = append(props, p.vibelangApiProp("params", p.lowerApiSchemaExpr(ep.inputs.pathType, anchor), ep.inputs.pathType.Loc))
	} else if len(ep.route.params) > 0 && ep.route.errMsg == "" {
		props = append(props, p.vibelangApiProp("params", p.lowerApiAutoParams(ep.route.params, anchor), anchor))
	}
	if ep.inputs.queryType != nil {
		props = append(props, p.vibelangApiProp("query", p.lowerApiSchemaExpr(ep.inputs.queryType, anchor), ep.inputs.queryType.Loc))
	}
	if ep.inputs.headersType != nil {
		props = append(props, p.vibelangApiProp("headers", p.lowerApiSchemaExpr(ep.inputs.headersType, anchor), ep.inputs.headersType.Loc))
	}
	if ep.inputs.bodyType != nil {
		props = append(props, p.vibelangApiProp("payload", p.lowerApiSchemaExpr(ep.inputs.bodyType, anchor), ep.inputs.bodyType.Loc))
	}
	props = append(props, p.vibelangApiProp("success", p.lowerApiSuccess(ep.success, anchor), anchor))
	if len(ep.errors) == 1 {
		props = append(props, p.vibelangApiProp("error", p.lowerApiErrorEntry(ep.errors[0], anchor), ep.errors[0].loc))
	} else if len(ep.errors) > 1 {
		items := make([]*ast.Node, len(ep.errors))
		for i, entry := range ep.errors {
			items[i] = p.lowerApiErrorEntry(entry, anchor)
		}
		arr := p.vibelangSpanning(p.factory.NewArrayLiteralExpression(p.newNodeList(anchor, items), false), anchor)
		props = append(props, p.vibelangApiProp("error", arr, anchor))
	}
	return props
}

func (p *Parser) lowerApiAutoParams(params []string, anchor core.TextRange) *ast.Node {
	props := make([]*ast.Node, 0, len(params))
	at := p.vibelangCalleeAnchor(anchor)
	for _, name := range params {
		strSchema := p.vibelangSchemaMember(nil, "String", at)
		props = append(props, p.vibelangApiProp(name, strSchema, anchor))
	}
	obj := p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), false), anchor)
	return p.vibelangSchemaCall("Struct", at, obj)
}

func (p *Parser) lowerApiSuccess(s apiTypedSchema, fallback core.TextRange) *ast.Node {
	anchor := s.loc
	if anchor.End() <= anchor.Pos() {
		anchor = fallback
	}
	at := p.vibelangCalleeAnchor(anchor)
	if s.isVoid {
		if s.hasStatus && s.status != 204 {
			num := p.vibelangSynthesized(p.factory.NewNumericLiteral(strconv.Itoa(s.status), ast.TokenFlagsNone), anchor)
			return p.vibelangApiCall("HttpApiSchema", "Empty", at, num)
		}
		return p.vibelangApiMember("HttpApiSchema", "NoContent", at)
	}
	expr := p.lowerApiSchemaExpr(s.typeNode, anchor)
	if s.hasStatus {
		return p.lowerApiWithStatus(expr, s.status, anchor)
	}
	return expr
}

func (p *Parser) lowerApiErrorEntry(e apiTypedSchema, fallback core.TextRange) *ast.Node {
	anchor := e.loc
	if anchor.End() <= anchor.Pos() {
		anchor = fallback
	}
	expr := p.lowerApiSchemaExpr(e.typeNode, anchor)
	if e.hasStatus {
		return p.lowerApiWithStatus(expr, e.status, anchor)
	}
	return expr
}

func (p *Parser) lowerApiWithStatus(schemaExpr *ast.Node, status int, anchor core.TextRange) *ast.Node {
	at := p.vibelangCalleeAnchor(anchor)
	num := p.vibelangSynthesized(p.factory.NewNumericLiteral(strconv.Itoa(status), ast.TokenFlagsNone), anchor)
	statusFn := p.vibelangApiCall("HttpApiSchema", "status", at, num)
	return p.vibelangSpanning(p.factory.NewCallExpression(statusFn, nil, nil, p.newNodeList(anchor, []*ast.Node{schemaExpr}), ast.NodeFlagsNone), anchor)
}

func (p *Parser) lowerApiSchemaExpr(typeNode *ast.TypeNode, fallback core.TextRange) *ast.Node {
	if typeNode == nil {
		return p.vibelangSchemaMember(nil, "Unknown", p.vibelangCalleeAnchor(fallback))
	}
	savedBody := p.vibelangSchemaBody
	p.vibelangSchemaBody = true
	expr := p.vibelangSchemaOf(typeNode)
	p.vibelangSchemaBody = savedBody
	p.checkApiUnsupportedSchema(expr)
	return expr
}

func (p *Parser) checkApiUnsupportedSchema(node *ast.Node) {
	if node == nil {
		return
	}
	if node.Kind == ast.KindPropertyAccessExpression && node.Flags&ast.NodeFlagsVibeLang != 0 {
		if name := node.Name(); name != nil && (name.Text() == "Unknown" || name.Text() == "Never") {
			p.reportApiError(node.Loc, apiCodeNonSchemaType, "Non-schema type cannot be used in an api endpoint declaration.")
			node.Flags &^= ast.NodeFlagsVibeLang
			return
		}
	}
	node.ForEachChild(func(child *ast.Node) bool {
		p.checkApiUnsupportedSchema(child)
		return false
	})
}

func (p *Parser) vibelangApiMember(intrinsic, member string, at core.TextRange) *ast.Node {
	obj := p.vibelangIntrinsic(intrinsic, at)
	return p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(obj, nil, p.vibelangSynthesized(p.factory.NewIdentifier(member), at), ast.NodeFlagsNone), at)
}

func (p *Parser) vibelangApiCall(intrinsic, method string, at core.TextRange, args ...*ast.Node) *ast.Node {
	callee := p.vibelangApiMember(intrinsic, method, at)
	return p.vibelangSpanning(p.factory.NewCallExpression(callee, nil, nil, p.newNodeList(at, args), ast.NodeFlagsNone), at)
}

func (p *Parser) vibelangApiMethodCall(target *ast.Node, method string, at core.TextRange, args ...*ast.Node) *ast.Node {
	callee := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(target, nil, p.vibelangSynthesized(p.factory.NewIdentifier(method), at), ast.NodeFlagsNone), at)
	return p.vibelangSpanning(p.factory.NewCallExpression(callee, nil, nil, p.newNodeList(at, args), ast.NodeFlagsNone), at)
}

func (p *Parser) vibelangApiString(text string, anchor core.TextRange) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewStringLiteral(text, ast.TokenFlagsNone), anchor)
}

func (p *Parser) vibelangApiProp(key string, value *ast.Node, anchor core.TextRange) *ast.Node {
	k := p.vibelangSynthesized(p.factory.NewIdentifier(key), anchor)
	return p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, k, nil, nil, value), anchor)
}
