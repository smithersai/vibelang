package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// TSRX Builder Mode JSX lowering (VIP-76):
// Lowers JSX elements and fragments inside a builder-bound TSRX region
// directly into typed @effect/ui builder calls on the active helper H:
//   - Intrinsic tags:   <button class="btn" on:click={m}>Go</button>
//                       -> H.button.class("btn").on("click", m).children("Go")
//   - Void elements:    <input value={q} /> -> H.input.value(q)  (no .children)
//   - Components:       <NoteEditor key={id} props={{ note }} />
//                       -> NoteEditor(H, { key: id, props: { note } })
//   - Member parts:     <dialog.trigger><button>Cart</button></dialog.trigger>
//                       -> dialog.trigger(H.button.children("Cart"))
//   - Fragments:        <><a/><b/></> -> [H.a, H.b]

var tsrxBuilderMethodAttrs = map[string]bool{
	"key":           true,
	"class":         true,
	"style":         true,
	"ref":           true,
	"value":         true,
	"checked":       true,
	"selected":      true,
	"open":          true,
	"modal":         true,
	"draggable":     true,
	"dropTarget":    true,
	"onMount":       true,
	"focused":       true,
	"options":       true,
	"selectedIndex": true,
}

// lowerVibeLangTsrxJsx lowers a JSX element, self-closing element, or fragment
// into its exact @effect/ui builder expression when Builder Mode is active.
func (p *Parser) lowerVibeLangTsrxJsx(node *ast.Node) *ast.Expression {
	if node == nil || p.vibelangTsrxBuilder == nil {
		return node
	}
	switch node.Kind {
	case ast.KindJsxElement:
		el := node.AsJsxElement()
		return p.lowerTsrxElement(el.OpeningElement, el.Children, node.Loc)
	case ast.KindJsxSelfClosingElement:
		if tag := node.TagName(); tag != nil && ast.IsIdentifier(tag) && tag.Text() == "style" {
			return p.lowerTsrxSelfClosingStyle(node, node.Loc)
		}
		return p.lowerTsrxElement(node, nil, node.Loc)
	case ast.KindJsxFragment:
		return p.lowerTsrxFragment(node.AsJsxFragment().Children, node.Loc)
	}
	return node
}

// lowerTsrxFragment lowers `<> ... </>` to a flat array literal `[c1, c2, ...]`.
func (p *Parser) lowerTsrxFragment(children *ast.NodeList, loc core.TextRange) *ast.Expression {
	exprs := p.tsrxChildExpressions(children)
	if len(exprs) == 0 {
		return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), loc)
	}
	return p.vibelangSpanning(p.factory.NewArrayLiteralExpression(p.newNodeList(loc, exprs), false), loc)
}

// lowerTsrxElement dispatches intrinsic tags, headless member parts, and components.
func (p *Parser) lowerTsrxElement(opening *ast.Node, children *ast.NodeList, loc core.TextRange) *ast.Expression {
	tag := opening.TagName()
	if tag == nil {
		return opening
	}
	if isTsrxIntrinsicTag(tag) {
		return p.lowerTsrxIntrinsicElement(opening, tag, children, loc)
	}
	if isTsrxLowercaseMemberTag(tag) {
		return p.lowerTsrxMemberPart(opening, tag, children, loc)
	}
	return p.lowerTsrxComponentElement(opening, tag, children, loc)
}

// lowerTsrxIntrinsicElement lowers `<div ...>children</div>` to `H.div....children(...)`.
func (p *Parser) lowerTsrxIntrinsicElement(opening *ast.Node, tag *ast.Node, children *ast.NodeList, loc core.TextRange) *ast.Expression {
	tagText := tsrxTagNameText(tag)
	var recv *ast.Expression
	if strings.Contains(tagText, "-") {
		recv = p.mCall(p.tsrxPropertyAccess(p.cloneTsrxBuilder(tag.Loc), "el", tag.Loc), []*ast.Node{p.mString(tagText, tag.Loc)}, tag.Loc)
	} else {
		recv = p.tsrxPropertyAccess(p.cloneTsrxBuilder(tag.Loc), tagText, tag.Loc)
	}
	recv = p.applyTsrxScopeClasses(recv, tag.Loc)
	recv = p.lowerTsrxIntrinsicAttrs(recv, opening.Attributes())
	if children != nil {
		childExprs := p.tsrxChildExpressions(children)
		if len(childExprs) > 0 {
			recv = p.mCall(p.tsrxPropertyAccess(recv, "children", loc), childExprs, loc)
		}
	}
	return recv
}

// lowerTsrxMemberPart lowers `<dialog.trigger><button>...</button></dialog.trigger>`
// to `dialog.trigger(H.button.children(...))`. A part call takes children
// only, so an attribute has nowhere to go: it is EK7611 instead of being
// dropped with whatever its expression would have run.
func (p *Parser) lowerTsrxMemberPart(opening *ast.Node, tag *ast.Node, children *ast.NodeList, loc core.TextRange) *ast.Expression {
	if attrs := opening.Attributes(); attrs != nil {
		if props := attrs.AsJsxAttributes().Properties; props != nil && len(props.Nodes) != 0 {
			first := props.Nodes[0]
			p.reportTsrxError(core.NewTextRange(scanner.SkipTrivia(p.sourceText, first.Pos()), first.End()), 7611, "A lowercase member part `<"+p.sourceText[scanner.SkipTrivia(p.sourceText, tag.Pos()):tag.End()]+">` takes children only; move the attribute to the child element or call the part directly.")
		}
	}
	args := p.tsrxChildExpressions(children)
	return p.mCall(tag, args, loc)
}

// lowerTsrxComponentElement lowers `<Comp a={1} />` to `Comp(H, { a: 1 })`
// and `<Button onPress={m}>Save</Button>` to `Button(H, { onPress: m }).children("Save")`.
func (p *Parser) lowerTsrxComponentElement(opening *ast.Node, tag *ast.Node, children *ast.NodeList, loc core.TextRange) *ast.Expression {
	args := []*ast.Node{p.cloneTsrxBuilder(tag.Loc)}
	if propsObj := p.lowerTsrxComponentAttrs(opening.Attributes(), opening.Loc); propsObj != nil {
		args = append(args, propsObj)
	}
	call := p.mCall(tag, args, loc)
	if children != nil {
		childExprs := p.tsrxChildExpressions(children)
		if len(childExprs) > 0 {
			call = p.mCall(p.tsrxPropertyAccess(call, "children", loc), childExprs, loc)
		}
	}
	return call
}

// lowerTsrxIntrinsicAttrs chains attribute builder calls onto an intrinsic element.
func (p *Parser) lowerTsrxIntrinsicAttrs(recv *ast.Expression, attrs *ast.Node) *ast.Expression {
	if attrs == nil {
		return recv
	}
	for _, prop := range attrs.AsJsxAttributes().Properties.Nodes {
		recv = p.lowerTsrxIntrinsicAttr(recv, prop)
	}
	return recv
}

// lowerTsrxIntrinsicAttr lowers one JSX attribute or spread onto a builder call.
func (p *Parser) lowerTsrxIntrinsicAttr(recv *ast.Expression, prop *ast.Node) *ast.Expression {
	if prop.Kind == ast.KindJsxSpreadAttribute {
		return p.mCall(p.tsrxPropertyAccess(recv, "attrs", prop.Loc), []*ast.Node{prop.Expression()}, prop.Loc)
	}
	attr := prop.AsJsxAttribute()
	nameNode := attr.Name()
	if nameNode.Kind == ast.KindJsxNamespacedName {
		return p.lowerTsrxNamespacedAttr(recv, nameNode.AsJsxNamespacedName(), attr.Initializer, prop.Loc)
	}
	name := nameNode.Text()
	val := p.tsrxAttrValue(attr.Initializer, prop.Loc, name)
	if name == "popover" {
		return p.lowerTsrxPopoverAttr(recv, val, prop.Loc)
	}
	if tsrxBuilderMethodAttrs[name] {
		return p.mCall(p.tsrxPropertyAccess(recv, name, prop.Loc), []*ast.Node{val}, prop.Loc)
	}
	return p.mCall(p.tsrxPropertyAccess(recv, "attr", prop.Loc), []*ast.Node{p.mString(name, nameNode.Loc), val}, prop.Loc)
}

// lowerTsrxNamespacedAttr handles `on:ev`, `on:ev:prevent`, `on:ev:always`,
// `prop:name`, and `attr:name`.
func (p *Parser) lowerTsrxNamespacedAttr(recv *ast.Expression, ns *ast.JsxNamespacedName, init *ast.Node, loc core.TextRange) *ast.Expression {
	prefix := ns.Namespace.Text()
	rawName := ns.Name().Text()
	val := p.tsrxAttrValue(init, loc, rawName)
	switch prefix {
	case "on":
		return p.lowerTsrxEventAttr(recv, rawName, val, loc)
	case "prop":
		return p.mCall(p.tsrxPropertyAccess(recv, "prop", loc), []*ast.Node{p.mString(rawName, ns.Loc), val}, loc)
	case "attr":
		return p.mCall(p.tsrxPropertyAccess(recv, "attr", loc), []*ast.Node{p.mString(rawName, ns.Loc), val}, loc)
	case "call":
		return p.mCall(p.tsrxPropertyAccess(recv, rawName, loc), []*ast.Node{val}, loc)
	default:
		fullName := prefix + ":" + rawName
		return p.mCall(p.tsrxPropertyAccess(recv, "attr", loc), []*ast.Node{p.mString(fullName, ns.Loc), val}, loc)
	}
}

// lowerTsrxEventAttr lowers `on:click={h}`, `on:keydown:prevent={h}`, and
// `on:keydown={[h, opts]}`.
func (p *Parser) lowerTsrxEventAttr(recv *ast.Expression, rawName string, val *ast.Node, loc core.TextRange) *ast.Expression {
	eventName, modifier, hasMod := strings.Cut(rawName, ":")
	args := []*ast.Node{p.mString(eventName, loc)}
	if hasMod {
		args = append(args, val, p.tsrxEventModifierOptions(modifier, loc))
		return p.mCall(p.tsrxPropertyAccess(recv, "on", loc), args, loc)
	}
	if val.Kind == ast.KindArrayLiteralExpression {
		elems := val.AsArrayLiteralExpression().Elements.Nodes
		if len(elems) == 2 {
			args = append(args, elems[0], elems[1])
			return p.mCall(p.tsrxPropertyAccess(recv, "on", loc), args, loc)
		}
	}
	args = append(args, val)
	return p.mCall(p.tsrxPropertyAccess(recv, "on", loc), args, loc)
}

// tsrxEventModifierOptions builds `{ preventDefault: true | "always" }`.
func (p *Parser) tsrxEventModifierOptions(modifier string, loc core.TextRange) *ast.Expression {
	var optVal *ast.Expression
	switch modifier {
	case "prevent":
		optVal = p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindTrueKeyword), loc)
	case "always":
		optVal = p.mString("always", loc)
	default:
		p.reportTsrxError(loc, 7606, "Unknown TSRX event modifier `:"+modifier+"`; use `:prevent` or `:always`.")
		optVal = p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindTrueKeyword), loc)
	}
	prop := p.tsrxObjectProp("preventDefault", optVal, loc)
	return p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(loc, []*ast.Node{prop}), false), loc)
}

// lowerTsrxPopoverAttr lowers `popover={["manual", open]}` to `.popover("manual", open)`.
func (p *Parser) lowerTsrxPopoverAttr(recv *ast.Expression, val *ast.Node, loc core.TextRange) *ast.Expression {
	if val.Kind == ast.KindArrayLiteralExpression {
		elems := val.AsArrayLiteralExpression().Elements.Nodes
		if len(elems) == 2 {
			return p.mCall(p.tsrxPropertyAccess(recv, "popover", loc), elems, loc)
		}
	}
	return p.mCall(p.tsrxPropertyAccess(recv, "popover", loc), []*ast.Node{val}, loc)
}

// lowerTsrxComponentAttrs builds the options object `{ ... }` for `<Comp ... />`.
func (p *Parser) lowerTsrxComponentAttrs(attrs *ast.Node, loc core.TextRange) *ast.Expression {
	if attrs == nil || len(attrs.AsJsxAttributes().Properties.Nodes) == 0 {
		return nil
	}
	var props []*ast.Node
	for _, prop := range attrs.AsJsxAttributes().Properties.Nodes {
		if prop.Kind == ast.KindJsxSpreadAttribute {
			props = append(props, p.vibelangSpanning(p.factory.NewSpreadAssignment(prop.Expression()), prop.Loc))
			continue
		}
		attr := prop.AsJsxAttribute()
		nameText := tsrxAttrNameText(attr.Name())
		var val *ast.Expression
		if attr.Initializer == nil {
			val = p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindTrueKeyword), prop.Loc)
		} else {
			val = p.tsrxAttrValue(attr.Initializer, prop.Loc, nameText)
		}
		props = append(props, p.tsrxObjectProp(nameText, val, prop.Loc))
	}
	return p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(loc, props), false), loc)
}

// tsrxAttrValue unwraps a JSX attribute initializer into an Expression.
func (p *Parser) tsrxAttrValue(init *ast.Node, loc core.TextRange, attrName string) *ast.Expression {
	if init == nil {
		if tsrxBuilderMethodAttrs[attrName] {
			return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindTrueKeyword), loc)
		}
		return p.mString("", loc)
	}
	if init.Kind == ast.KindJsxExpression {
		if init.Expression() != nil {
			return init.Expression()
		}
		return p.vibelangSynthesized(p.factory.NewIdentifier("undefined"), init.Loc)
	}
	return init
}

// tsrxChildExpressions converts a JSX children NodeList into builder child args.
func (p *Parser) tsrxChildExpressions(children *ast.NodeList) []*ast.Node {
	if children == nil {
		return nil
	}
	var out []*ast.Node
	for _, child := range children.Nodes {
		switch child.Kind {
		case ast.KindJsxText:
			if text, ok := normalizeTsrxJsxText(child.AsJsxText().Text); ok {
				out = append(out, p.mString(text, child.Loc))
			}
		case ast.KindJsxExpression:
			if child.Expression() != nil {
				out = append(out, child.Expression())
			}
		default:
			out = append(out, child)
		}
	}
	return out
}

// applyTsrxScopeClasses attaches active scoped <style> hash classes to recv.
func (p *Parser) applyTsrxScopeClasses(recv *ast.Expression, loc core.TextRange) *ast.Expression {
	for _, scope := range p.vibelangTsrxScopes {
		for _, cls := range scope.classes {
			recv = p.mCall(p.tsrxPropertyAccess(recv, "class", loc), []*ast.Node{cls}, loc)
		}
	}
	return recv
}

// normalizeTsrxJsxText applies standard JSX whitespace trimming to text children.
func normalizeTsrxJsxText(raw string) (string, bool) {
	if raw == "" {
		return "", false
	}
	if !strings.ContainsAny(raw, "\r\n") {
		return raw, true
	}
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var kept []string
	for i, line := range lines {
		trimmed := line
		if i > 0 {
			trimmed = strings.TrimLeft(trimmed, " \t")
		}
		if i < len(lines)-1 {
			trimmed = strings.TrimRight(trimmed, " \t")
		}
		if trimmed != "" {
			kept = append(kept, trimmed)
		}
	}
	if len(kept) == 0 {
		return "", false
	}
	return strings.Join(kept, " "), true
}

func isTsrxIntrinsicTag(tag *ast.Node) bool {
	if tag.Kind == ast.KindJsxNamespacedName {
		return true
	}
	if !ast.IsIdentifier(tag) {
		return false
	}
	name := tag.Text()
	return len(name) > 0 && name[0] >= 'a' && name[0] <= 'z'
}

func isTsrxLowercaseMemberTag(tag *ast.Node) bool {
	if tag.Kind != ast.KindPropertyAccessExpression {
		return false
	}
	root := tag
	for root.Kind == ast.KindPropertyAccessExpression {
		root = root.Expression()
	}
	if !ast.IsIdentifier(root) {
		return false
	}
	name := root.Text()
	return len(name) > 0 && name[0] >= 'a' && name[0] <= 'z'
}

func tsrxTagNameText(tag *ast.Node) string {
	if tag.Kind == ast.KindJsxNamespacedName {
		ns := tag.AsJsxNamespacedName()
		if ns.Namespace.Text() == "svg" && ns.Name().Text() == "text" {
			return "svgText"
		}
		return ns.Name().Text()
	}
	return tag.Text()
}

func tsrxAttrNameText(name *ast.Node) string {
	if name.Kind == ast.KindJsxNamespacedName {
		ns := name.AsJsxNamespacedName()
		return ns.Namespace.Text() + ":" + ns.Name().Text()
	}
	return name.Text()
}

func (p *Parser) tsrxPropertyAccess(recv *ast.Expression, name string, loc core.TextRange) *ast.Expression {
	return p.vibelangSpanning(p.factory.NewPropertyAccessExpression(recv, nil, p.mIdent(name, loc), ast.NodeFlagsNone), loc)
}

func (p *Parser) tsrxObjectProp(name string, value *ast.Expression, loc core.TextRange) *ast.Node {
	var key *ast.Node
	if isValidTsrxIdent(name) {
		key = p.mIdent(name, loc)
	} else {
		key = p.mString(name, loc)
	}
	return p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, key, nil, nil, value), loc)
}

func isValidTsrxIdent(s string) bool {
	if len(s) == 0 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if i == 0 && s[i] >= '0' && s[i] <= '9' {
			return false
		}
		if !isTsrxIdentPart(s[i]) {
			return false
		}
	}
	return true
}
