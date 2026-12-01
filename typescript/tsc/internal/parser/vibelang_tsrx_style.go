package parser

import (
	"fmt"
	"hash/fnv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// TSRX <style> and <script> raw-body handling (VIP-76):
//   - <style> inside a template scope computes a deterministic compile-time
//     scope class `tsrx-<8hex>` and attaches it to sibling/descendant
//     intrinsic elements in the same scope.
//   - Assigned `<style>` expressions (`const theme = <style>...</style>`)
//     lower to a typed frozen class map `{ $class, ...classes } as const`.
//   - <style apply={theme} /> applies `theme.$class` to sibling elements.
//   - <script> inside TSRX reads raw script text verbatim up to `</script>`.

type tsrxStyleScope struct {
	classes []*ast.Node
}

// isTsrxRawTag reports whether an opening JSX tag is <style> or <script>.
func isTsrxRawTag(opening *ast.Node) (string, bool) {
	if opening == nil || opening.Kind != ast.KindJsxOpeningElement {
		return "", false
	}
	tag := opening.TagName()
	if tag == nil || !ast.IsIdentifier(tag) {
		return "", false
	}
	name := tag.Text()
	return name, name == "style" || name == "script"
}

// parseVibeLangTsrxRawElement scans raw body text up to </style> or </script>
// and lowers it according to VIP-76.
func (p *Parser) parseVibeLangTsrxRawElement(opening *ast.Node, tagName string, pos int, inExpressionContext bool) *ast.Expression {
	bodyStart := opening.End()
	rawBody, endPos, found := scanTsrxRawClose(p.sourceText, bodyStart, tagName)
	if !found {
		p.reportTsrxError(opening.Loc, 7603, "Unclosed `<"+tagName+">` element in TSRX template.")
		endPos = len(p.sourceText)
	}
	p.scanner.ResetPos(endPos)
	if inExpressionContext {
		p.nextToken()
	} else {
		p.scanJsxText()
	}
	loc := core.NewTextRange(pos, endPos)
	var out *ast.Expression
	if tagName == "script" {
		out = p.lowerTsrxScriptElement(opening, rawBody, loc)
	} else {
		out = p.lowerTsrxStyleElement(opening, rawBody, loc, inExpressionContext)
	}
	if !inExpressionContext && out.Kind != ast.KindJsxElement && out.Kind != ast.KindJsxSelfClosingElement && out.Kind != ast.KindJsxFragment && out.Kind != ast.KindJsxExpression {
		return p.vibelangSpanning(p.factory.NewJsxExpression(nil, out), loc)
	}
	return out
}

// scanTsrxRawClose finds the closing </tagName> in source starting at start.
func scanTsrxRawClose(source string, start int, tagName string) (string, int, bool) {
	if start < 0 || start > len(source) {
		return "", len(source), false
	}
	rest := source[start:]
	needle := "</" + tagName
	lower := strings.ToLower(rest)
	idx := strings.Index(lower, needle)
	if idx < 0 {
		return rest, len(source), false
	}
	closeStart := start + idx
	afterName := closeStart + len(needle)
	for afterName < len(source) && isTsrxSpace(source[afterName]) {
		afterName++
	}
	if afterName < len(source) && source[afterName] == '>' {
		return source[start:closeStart], afterName + 1, true
	}
	return source[start:closeStart], afterName, false
}

// lowerTsrxScriptElement emits a raw <script> element with verbatim text.
func (p *Parser) lowerTsrxScriptElement(opening *ast.Node, rawBody string, loc core.TextRange) *ast.Expression {
	if p.vibelangTsrxBuilder == nil {
		textNode := p.vibelangSpanning(p.factory.NewJsxText(rawBody, false), loc)
		children := p.newNodeList(loc, []*ast.Node{textNode})
		closing := p.vibelangSpanning(p.factory.NewJsxClosingElement(p.mIdent("script", loc)), loc)
		return p.vibelangSpanning(p.factory.NewJsxElement(opening, children, closing), loc)
	}
	recv := p.tsrxPropertyAccess(p.cloneTsrxBuilder(loc), "script", loc)
	recv = p.lowerTsrxIntrinsicAttrs(recv, opening.Attributes())
	if rawBody != "" {
		recv = p.mCall(p.tsrxPropertyAccess(recv, "children", loc), []*ast.Node{p.mString(rawBody, loc)}, loc)
	}
	return recv
}

// lowerTsrxStyleElement validates scoped <style> CSS and either attaches its
// hash class to the active scope or returns a frozen theme class map.
func (p *Parser) lowerTsrxStyleElement(opening *ast.Node, rawBody string, loc core.TextRange, asValue bool) *ast.Expression {
	if strings.Contains(strings.ToLower(rawBody), "@import") {
		p.reportTsrxError(loc, 7607, "`@import` is not allowed inside a scoped TSRX `<style>` block.")
	}
	applyExprs := p.extractTsrxStyleApply(opening.Attributes())
	p.vibelangTsrxStyleSeq++
	hashClass := tsrxStyleHash(string(p.opts.FileName), p.vibelangTsrxStyleSeq, rawBody)
	classes := tsrxExtractClassSelectors(rawBody)
	if asValue {
		return p.buildTsrxStyleThemeMap(hashClass, classes, loc)
	}
	p.registerTsrxScopeClasses(hashClass, applyExprs, loc)
	return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), loc)
}

// lowerTsrxSelfClosingStyle handles `<style apply={theme} />`.
func (p *Parser) lowerTsrxSelfClosingStyle(opening *ast.Node, loc core.TextRange) *ast.Expression {
	applyExprs := p.extractTsrxStyleApply(opening.Attributes())
	p.registerTsrxScopeClasses("", applyExprs, loc)
	return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), loc)
}

// registerTsrxScopeClasses appends scope classes to the active TSRX scope.
func (p *Parser) registerTsrxScopeClasses(hashClass string, applyExprs []*ast.Node, loc core.TextRange) {
	if len(p.vibelangTsrxScopes) == 0 {
		return
	}
	top := p.vibelangTsrxScopes[len(p.vibelangTsrxScopes)-1]
	if hashClass != "" {
		top.classes = append(top.classes, p.mString(hashClass, loc))
	}
	for _, target := range applyExprs {
		top.classes = append(top.classes, p.tsrxPropertyAccess(target, "$class", target.Loc))
	}
}

// extractTsrxStyleApply validates and extracts `apply={theme}` or `apply={[a, b]}`.
func (p *Parser) extractTsrxStyleApply(attrs *ast.Node) []*ast.Node {
	if attrs == nil {
		return nil
	}
	var out []*ast.Node
	for _, attr := range attrs.AsJsxAttributes().Properties.Nodes {
		if attr.Kind != ast.KindJsxAttribute {
			continue
		}
		nameNode := attr.AsJsxAttribute().Name()
		if !ast.IsIdentifier(nameNode) || nameNode.Text() != "apply" {
			continue
		}
		init := attr.AsJsxAttribute().Initializer
		if init == nil || init.Kind != ast.KindJsxExpression || init.Expression() == nil {
			p.reportTsrxError(attr.Loc, 7609, "`<style apply={...}>` requires a non-empty expression container.")
			continue
		}
		expr := init.Expression()
		if expr.Kind == ast.KindArrayLiteralExpression {
			out = append(out, expr.AsArrayLiteralExpression().Elements.Nodes...)
		} else {
			out = append(out, expr)
		}
	}
	return out
}

// buildTsrxStyleThemeMap emits `{ $class: "tsrx-...", cls: "cls tsrx-..." } as const`.
func (p *Parser) buildTsrxStyleThemeMap(hashClass string, classes []string, loc core.TextRange) *ast.Expression {
	props := []*ast.Node{
		p.tsrxObjectProp("$class", p.mString(hashClass, loc), loc),
	}
	for _, cls := range classes {
		if cls == "$class" {
			p.reportTsrxError(loc, 7608, "An assigned `<style>` theme must not declare a `.$class` selector.")
			continue
		}
		props = append(props, p.tsrxObjectProp(cls, p.mString(cls+" "+hashClass, loc), loc))
	}
	obj := p.vibelangSpanning(p.factory.NewObjectLiteralExpression(p.newNodeList(loc, props), false), loc)
	constType := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("const", loc), nil), loc)
	return p.vibelangSpanning(p.factory.NewAsExpression(obj, constType), loc)
}

// tsrxStyleHash returns a deterministic 8-hex-digit scope class name.
func tsrxStyleHash(fileName string, seq int, css string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(fileName))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(fmt.Sprintf("%d", seq)))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strings.TrimSpace(css)))
	return fmt.Sprintf("tsrx-%08x", h.Sum32())
}

// tsrxExtractClassSelectors extracts distinct `.name` class selectors from CSS.
func tsrxExtractClassSelectors(css string) []string {
	var out []string
	seen := map[string]bool{}
	depth := 0
	for i := 0; i < len(css); i++ {
		if css[i] == '{' {
			depth++
			continue
		}
		if css[i] == '}' {
			if depth > 0 {
				depth--
			}
			continue
		}
		if depth != 0 || css[i] != '.' || i+1 >= len(css) {
			continue
		}
		j := i + 1
		for j < len(css) && (isTsrxIdentPart(css[j]) || css[j] == '-') {
			j++
		}
		if j > i+1 {
			name := css[i+1 : j]
			if !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
			i = j - 1
		}
	}
	return out
}

func isTsrxSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}

func isTsrxIdentPart(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '$'
}
