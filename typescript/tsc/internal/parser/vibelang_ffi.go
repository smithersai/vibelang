package parser

import (
	"fmt"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-81: Built-in zero-dependency native FFI syntax:
//   1. `@repr("C") export? schema Name { readonly field: u32; ... }`
//   2. `export? foreign "c" from "libname" { pure fn ...; effect fn ... }`
//
// All contextual words use p.scanner.TokenText() so `foreign`, `pure`, `mut`,
// `ptr`, `slice`, and scalar ABI names stay ordinary identifiers everywhere else.

// VibeSyntaxForeign and VibeSyntaxReprCSchema identify VIP-81 syntax forms.
const (
	VibeSyntaxForeign     = "foreign"
	VibeSyntaxReprCSchema = "repr C schema"
)

func (p *Parser) scanStartOfVibeLangForeign() bool {
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "foreign" {
		return false
	}
	p.nextToken()
	if p.hasPrecedingLineBreak() || p.token != ast.KindStringLiteral {
		return false
	}
	p.nextToken()
	if p.hasPrecedingLineBreak() || p.token != ast.KindFromKeyword {
		return false
	}
	p.nextToken()
	if p.hasPrecedingLineBreak() || p.token != ast.KindStringLiteral {
		return false
	}
	p.nextToken()
	return p.token == ast.KindOpenBraceToken
}

func (p *Parser) isStartOfVibeLangForeign() bool {
	return p.isVibeLangFile() && p.lookAhead((*Parser).scanStartOfVibeLangForeign)
}

func (p *Parser) extractVibeLangReprCDecorator(modifiers *ast.ModifierList) (*ast.ModifierList, core.TextRange, bool) {
	if modifiers == nil {
		return nil, core.TextRange{}, false
	}
	var kept []*ast.Node
	var reprRange core.TextRange
	found := false
	for _, mod := range modifiers.Nodes {
		if !found && isVibeReprCDecorator(mod) {
			found = true
			reprRange = mod.Loc
			continue
		}
		kept = append(kept, mod)
	}
	if !found {
		return modifiers, core.TextRange{}, false
	}
	if len(kept) == 0 {
		return nil, reprRange, true
	}
	loc := core.NewTextRange(kept[0].Pos(), kept[len(kept)-1].End())
	return p.newModifierList(loc, p.nodeSliceArena.Clone(kept)), reprRange, true
}

func isVibeReprCDecorator(mod *ast.Node) bool {
	if mod == nil || !ast.IsDecorator(mod) {
		return false
	}
	call := mod.Expression()
	if call == nil || !ast.IsCallExpression(call) {
		return false
	}
	callee := call.Expression()
	if callee == nil || !ast.IsIdentifier(callee) || callee.Text() != "repr" {
		return false
	}
	args := call.Arguments()
	return len(args) == 1 && args[0] != nil && args[0].Kind == ast.KindStringLiteral && args[0].Text() == "C"
}

func (p *Parser) parseVibeLangReprCSchemaDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, reprRange core.TextRange) *ast.Node {
	keyword := p.scanner.TokenRange()
	p.nextToken() // schema
	name := p.parseBindingIdentifier()
	schemaName := name.Text()
	form := VibeSyntax{
		Kind:    VibeSyntaxDeclaration,
		Name:    VibeSyntaxReprCSchema,
		Head:    core.NewTextRange(reprRange.Pos(), name.End()),
		Ambient: p.isVibeLangAmbientService(modifiers),
	}
	fields, size, align := p.parseVibeFfiSchemaBody(schemaName, &form)
	if p.vibelangFfiSchemas == nil {
		p.vibelangFfiSchemas = make(map[string]vibeFfiSchemaInfo)
	}
	p.vibelangFfiSchemas[schemaName] = vibeFfiSchemaInfo{size: size, align: align}
	form.Range = core.NewTextRange(scanner.SkipTrivia(p.sourceText, pos), p.nodePos())
	p.recordVibeSyntax(form)

	layoutExpr := p.buildVibeFfiReprCCall(fields, p.buildVibeFfiSchemaConstExpr(fields, size, align, keyword), keyword)
	declRange := core.NewTextRange(name.Pos(), layoutExpr.End())
	decl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, nil, layoutExpr), declRange)
	list := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(declRange, []*ast.Node{decl}), ast.NodeFlagsConst), declRange)
	stmt := p.factory.NewVariableStatement(modifiers, list)
	p.finishNode(stmt, pos)
	p.withJSDoc(stmt, jsdoc)
	p.reparseList = append(p.reparseList, p.buildVibeFfiSchemaTypeAlias(name, fields, modifiers, keyword))
	return stmt
}

func (p *Parser) parseVibeFfiSchemaBody(schemaName string, form *VibeSyntax) ([]vibeFfiFieldOffset, int, int) {
	if p.token != ast.KindOpenBraceToken {
		p.parseExpected(ast.KindOpenBraceToken)
		return nil, 0, 1
	}
	fields := p.parseVibeFfiSchemaFields(schemaName, form)
	size, align := vibeFfiLayoutFields(VibeFfiCompilerTarget, fields)
	return fields, size, align
}

// parseVibeFfiSchemaFields parses the braced field list of a @repr("C")
// schema. Offsets are assigned afterwards by vibeFfiLayoutFields.
func (p *Parser) parseVibeFfiSchemaFields(schemaName string, form *VibeSyntax) []vibeFfiFieldOffset {
	form.Open = p.tokenRange()
	p.nextToken()
	var fields []vibeFfiFieldOffset
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.token == ast.KindSemicolonToken || p.token == ast.KindCommaToken {
			p.nextToken()
			continue
		}
		if p.token == ast.KindReadonlyKeyword {
			p.nextToken()
		}
		fieldStart := p.nodePos()
		fieldName := p.parseIdentifierName()
		if !p.parseExpected(ast.KindColonToken) {
			p.nextToken()
			continue
		}
		ft := p.parseVibeFfiType(schemaName, true)
		if ft.kind == vibeFfiInvalid {
			p.reportVibeFfiError(ft.loc, ft.badCode, ft.badMsg)
		} else {
			fields = append(fields, vibeFfiFieldOffset{
				name: fieldName.Text(),
				typ:  ft,
				loc:  core.NewTextRange(fieldStart, p.nodePos()),
			})
		}
		if p.token == ast.KindSemicolonToken || p.token == ast.KindCommaToken {
			p.nextToken()
		}
	}
	if p.token == ast.KindCloseBraceToken {
		form.Close = p.tokenRange()
		p.nextToken()
	}
	p.parseOptional(ast.KindSemicolonToken)
	return fields
}

func (p *Parser) buildVibeFfiSchemaConstExpr(fields []vibeFfiFieldOffset, size, align int, anchor core.TextRange) *ast.Node {
	offsetProps := make([]*ast.Node, 0, len(fields))
	for _, f := range fields {
		prop := p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent(f.name, anchor), nil, nil, p.vibeFfiNumericLit(f.offset, anchor)), anchor)
		offsetProps = append(offsetProps, prop)
	}
	offsetsObj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, offsetProps), false), anchor)
	props := []*ast.Node{
		p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent("size", anchor), nil, nil, p.vibeFfiNumericLit(size, anchor)), anchor),
		p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent("align", anchor), nil, nil, p.vibeFfiNumericLit(align, anchor)), anchor),
		p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent("offsets", anchor), nil, nil, offsetsObj), anchor),
	}
	obj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), false), anchor)
	constRef := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.mIdent("const", anchor), nil), anchor)
	return p.vibelangSynthesized(p.factory.NewAsExpression(obj, constRef), anchor)
}

func (p *Parser) buildVibeFfiSchemaTypeAlias(name *ast.Node, fields []vibeFfiFieldOffset, modifiers *ast.ModifierList, anchor core.TextRange) *ast.Node {
	members := make([]*ast.Node, 0, len(fields))
	for _, f := range fields {
		roMod := p.vibelangSynthesized(p.factory.NewModifier(ast.KindReadonlyKeyword), anchor)
		mods := p.newModifierList(anchor, []*ast.Node{roMod})
		prop := p.vibelangSynthesized(p.factory.NewPropertySignatureDeclaration(mods, p.mIdent(f.name, anchor), nil, p.lowerVibeFfiFieldTypeNode(f.typ, anchor), nil), anchor)
		members = append(members, prop)
	}
	typeLit := p.vibelangSynthesized(p.factory.NewTypeLiteralNode(p.newNodeList(anchor, members)), anchor)
	var aliasMods *ast.ModifierList
	if modifiers != nil {
		for _, m := range modifiers.Nodes {
			if m.Kind == ast.KindExportKeyword {
				exp := p.vibelangSynthesized(p.factory.NewModifier(ast.KindExportKeyword), anchor)
				aliasMods = p.newModifierList(anchor, []*ast.Node{exp})
				break
			}
		}
	}
	return p.vibelangSynthesized(p.factory.NewTypeAliasDeclaration(aliasMods, p.mIdent(name.Text(), name.Loc), nil, typeLit), anchor)
}

func (p *Parser) parseVibeLangForeignDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList) *ast.Node {
	foreignWord := p.tokenRange()
	p.nextToken() // foreign
	abiNode := p.parseLiteralExpression()
	p.nextToken() // from
	libNode := p.parseLiteralExpression()
	form := VibeSyntax{
		Kind: VibeSyntaxDeclaration,
		Name: VibeSyntaxForeign,
		Head: core.NewTextRange(foreignWord.Pos(), libNode.End()),
	}
	if p.token == ast.KindOpenBraceToken {
		form.Open = p.tokenRange()
		p.nextToken()
	}
	isExported := hasVibeExportModifier(modifiers)
	var decls []*ast.Node
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.token == ast.KindSemicolonToken {
			p.nextToken()
			continue
		}
		if fnDecl := p.parseVibeForeignEntry(isExported, libNode.Text(), abiNode.Loc); fnDecl != nil {
			decls = append(decls, fnDecl)
		} else {
			p.nextToken()
		}
	}
	if p.token == ast.KindCloseBraceToken {
		form.Close = p.tokenRange()
		p.nextToken()
	}
	p.parseOptional(ast.KindSemicolonToken)
	form.Range = core.NewTextRange(scanner.SkipTrivia(p.sourceText, pos), p.nodePos())
	p.recordVibeSyntax(form)

	if len(decls) == 0 {
		empty := p.factory.NewEmptyStatement()
		p.finishNode(empty, pos)
		return empty
	}
	first := decls[0]
	p.withJSDoc(first, jsdoc)
	for _, extra := range decls[1:] {
		p.reparseList = append(p.reparseList, extra)
	}
	return first
}

func hasVibeExportModifier(modifiers *ast.ModifierList) bool {
	if modifiers == nil {
		return false
	}
	for _, m := range modifiers.Nodes {
		if m.Kind == ast.KindExportKeyword {
			return true
		}
	}
	return false
}

func (p *Parser) parseVibeForeignEntry(isExported bool, library string, anchor core.TextRange) *ast.Node {
	entryStart := p.nodePos()
	fn := vibeForeignFn{library: library, mode: "effect"}
	if p.token == ast.KindIdentifier {
		w := p.scanner.TokenText()
		if w == "pure" || w == "effect" {
			fn.mode = w
			p.nextToken()
		}
	}
	if p.token == ast.KindFunctionKeyword || (p.token == ast.KindIdentifier && p.scanner.TokenText() == "fn") {
		p.nextToken()
	} else {
		p.reportVibeFfiError(p.tokenRange(), 8101, "Expected `pure fn` or `effect fn` inside `foreign` block.")
		return nil
	}
	fn.name = p.parseBindingIdentifier()
	fn.params, fn.args = p.parseVibeForeignParams(fn.name.Loc)
	fn.ret = vibeFfiParsedType{kind: vibeFfiScalar, name: "void", size: 0, align: 1, loc: fn.name.Loc}
	if p.token == ast.KindColonToken {
		p.nextToken()
		fn.ret = p.parseVibeForeignValueType()
	}
	if p.token == ast.KindExclamationToken {
		bangLoc := p.tokenRange()
		p.nextToken()
		fn.errType = p.parseType()
		errRange := core.NewTextRange(bangLoc.Pos(), p.nodePos())
		if fn.mode == "pure" {
			p.reportVibeFfiError(errRange, 8104, "`pure fn` foreign call cannot declare typed Effect error (`! E`); use `effect fn` instead (EK8104).")
		} else if !isVibeForeignErrorClass(fn.errType) {
			p.reportVibeFfiError(errRange, 8101, "A `foreign` function's error must name one error class, which its `out_err` code and message construct (EK8101).")
		}
	}
	p.parseOptional(ast.KindSemicolonToken)
	return p.buildVibeForeignFuncDecl(entryStart, isExported, fn, anchor)
}

// parseVibeForeignValueType parses the type of a `foreign` parameter or
// result. A struct crosses the boundary behind a pointer, never by value.
func (p *Parser) parseVibeForeignValueType() vibeFfiParsedType {
	ft := p.parseVibeFfiType("", false)
	if ft.kind == vibeFfiStruct {
		ft = vibeFfiParsedType{kind: vibeFfiInvalid, loc: ft.loc, badCode: 8101, badMsg: fmt.Sprintf("@repr(\"C\") schema `%s` cannot cross a `foreign` signature by value; write `ptr<%s>` or `mut ptr<%s>` (EK8101).", ft.name, ft.name, ft.name)}
	}
	if ft.kind == vibeFfiInvalid {
		p.reportVibeFfiError(ft.loc, ft.badCode, ft.badMsg)
	}
	return ft
}

func (p *Parser) parseVibeForeignParams(anchor core.TextRange) (*ast.NodeList, []vibeFfiParsedType) {
	var params []*ast.Node
	var args []vibeFfiParsedType
	if !p.parseExpected(ast.KindOpenParenToken) {
		return p.newNodeList(anchor, nil), nil
	}
	for p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile {
		pStart := p.nodePos()
		pName := p.parseBindingIdentifier()
		var tsType *ast.Node
		if p.parseExpected(ast.KindColonToken) {
			ft := p.parseVibeForeignValueType()
			args = append(args, ft)
			tsType = p.lowerVibeFfiTypeNode(ft, pName.Loc)
		}
		paramLoc := core.NewTextRange(pStart, p.nodePos())
		param := p.vibelangSpanning(p.factory.NewParameterDeclaration(nil, nil, pName, nil, tsType, nil), paramLoc)
		params = append(params, param)
		if p.token == ast.KindCommaToken {
			p.nextToken()
			continue
		}
		break
	}
	p.parseExpected(ast.KindCloseParenToken)
	return p.newNodeList(anchor, params), args
}

func (p *Parser) buildVibeForeignFuncDecl(entryStart int, isExported bool, fn vibeForeignFn, anchor core.TextRange) *ast.Node {
	var modList *ast.ModifierList
	if isExported {
		modList = p.newModifierList(anchor, []*ast.Node{p.vibelangSynthesized(p.factory.NewModifier(ast.KindExportKeyword), anchor)})
	}
	name := fn.name
	retNode := p.lowerVibeFfiTypeNode(fn.ret, name.Loc)
	if fn.mode == "effect" {
		retNode = p.buildVibeForeignEffectReturn(retNode, fn.errType, name.Loc)
	}
	fnType := p.vibelangSynthesized(p.factory.NewFunctionTypeNode(nil, fn.params, retNode), name.Loc)
	binding := p.buildVibeForeignBinding(fn, name.Loc)
	varDecl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, fnType, binding), core.NewTextRange(name.Pos(), fnType.End()))
	declList := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(varDecl.Loc, []*ast.Node{varDecl}), ast.NodeFlagsConst), varDecl.Loc)
	stmt := p.factory.NewVariableStatement(modList, declList)
	p.finishNode(stmt, entryStart)
	return stmt
}

func (p *Parser) buildVibeForeignEffectReturn(retNode, errType *ast.Node, anchor core.TextRange) *ast.Node {
	ffiErr := p.vibeFfiRuntimeType("$FfiCallError", anchor)
	errChan := ffiErr
	if errType != nil {
		union := p.vibelangSynthesized(p.factory.NewUnionTypeNode(p.newNodeList(anchor, []*ast.Node{errType, ffiErr})), anchor)
		errChan = p.vibelangSynthesized(p.factory.NewParenthesizedTypeNode(union), anchor)
	}
	capFfi := p.vibeFfiRuntimeType("$FfiCapability", anchor)
	effectRef := p.vibelangSynthesized(p.factory.NewQualifiedName(p.vibelangIntrinsic("Effect", anchor), p.mIdent("Effect", anchor)), anchor)
	return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(effectRef, p.newNodeList(anchor, []*ast.Node{retNode, errChan, capFfi})), anchor)
}
