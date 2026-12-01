package parser

import (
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

	layoutExpr := p.buildVibeFfiSchemaConstExpr(fields, size, align, keyword)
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
	reprStr := p.vibelangSynthesized(p.factory.NewStringLiteral("C", ast.TokenFlagsNone), anchor)
	props := []*ast.Node{
		p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.mIdent("__vibeRepr", anchor), nil, nil, reprStr), anchor),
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
		prop := p.vibelangSynthesized(p.factory.NewPropertySignatureDeclaration(mods, p.mIdent(f.name, anchor), nil, p.lowerVibeFfiTypeNode(f.typ, anchor), nil), anchor)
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
		Kind:    VibeSyntaxDeclaration,
		Name:    VibeSyntaxForeign,
		Head:    core.NewTextRange(foreignWord.Pos(), libNode.End()),
		Ambient: true,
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
		if fnDecl := p.parseVibeForeignEntry(isExported, abiNode.Loc); fnDecl != nil {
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

func (p *Parser) parseVibeForeignEntry(isExported bool, anchor core.TextRange) *ast.Node {
	entryStart := p.nodePos()
	mode := "effect"
	if p.token == ast.KindIdentifier {
		w := p.scanner.TokenText()
		if w == "pure" || w == "effect" {
			mode = w
			p.nextToken()
		}
	}
	if p.token == ast.KindFunctionKeyword || (p.token == ast.KindIdentifier && p.scanner.TokenText() == "fn") {
		p.nextToken()
	} else {
		p.reportVibeFfiError(p.tokenRange(), 8101, "Expected `pure fn` or `effect fn` inside `foreign` block.")
		return nil
	}
	fnName := p.parseBindingIdentifier()
	params := p.parseVibeForeignParams(fnName.Loc)
	retType := vibeFfiParsedType{kind: vibeFfiScalar, name: "void", size: 0, align: 1, loc: fnName.Loc}
	if p.token == ast.KindColonToken {
		p.nextToken()
		retType = p.parseVibeFfiType("", false)
		if retType.kind == vibeFfiInvalid {
			p.reportVibeFfiError(retType.loc, retType.badCode, retType.badMsg)
		}
	}
	var errType *ast.Node
	if p.token == ast.KindExclamationToken {
		bangLoc := p.tokenRange()
		p.nextToken()
		errType = p.parseType()
		if mode == "pure" {
			errRange := core.NewTextRange(bangLoc.Pos(), p.nodePos())
			p.reportVibeFfiError(errRange, 8104, "`pure fn` foreign call cannot declare typed Effect error (`! E`); use `effect fn` instead (EK8104).")
		}
	}
	p.parseOptional(ast.KindSemicolonToken)
	return p.buildVibeForeignFuncDecl(entryStart, isExported, mode, fnName, params, retType, errType, anchor)
}

func (p *Parser) parseVibeForeignParams(anchor core.TextRange) *ast.NodeList {
	var params []*ast.Node
	if !p.parseExpected(ast.KindOpenParenToken) {
		return p.newNodeList(anchor, nil)
	}
	for p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile {
		pStart := p.nodePos()
		pName := p.parseBindingIdentifier()
		var tsType *ast.Node
		if p.parseExpected(ast.KindColonToken) {
			ft := p.parseVibeFfiType("", false)
			if ft.kind == vibeFfiInvalid {
				p.reportVibeFfiError(ft.loc, ft.badCode, ft.badMsg)
			}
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
	return p.newNodeList(anchor, params)
}

func (p *Parser) buildVibeForeignFuncDecl(entryStart int, isExported bool, mode string, name *ast.Node, params *ast.NodeList, ret vibeFfiParsedType, errType *ast.Node, anchor core.TextRange) *ast.Node {
	var mods []*ast.Node
	if isExported {
		mods = append(mods, p.vibelangSynthesized(p.factory.NewModifier(ast.KindExportKeyword), anchor))
	}
	mods = append(mods, p.vibelangSynthesized(p.factory.NewModifier(ast.KindDeclareKeyword), anchor))
	modList := p.newModifierList(anchor, mods)

	retNode := p.lowerVibeFfiTypeNode(ret, name.Loc)
	if mode == "effect" {
		retNode = p.buildVibeForeignEffectReturn(retNode, errType, name.Loc)
	}
	fnType := p.vibelangSynthesized(p.factory.NewFunctionTypeNode(nil, params, retNode), name.Loc)
	varDecl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, fnType, nil), core.NewTextRange(name.Pos(), fnType.End()))
	declList := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(varDecl.Loc, []*ast.Node{varDecl}), ast.NodeFlagsConst), varDecl.Loc)
	stmt := p.factory.NewVariableStatement(modList, declList)
	p.finishNode(stmt, entryStart)
	stmt.Flags |= ast.NodeFlagsAmbient
	return stmt
}

func (p *Parser) buildVibeForeignEffectReturn(retNode, errType *ast.Node, anchor core.TextRange) *ast.Node {
	ffiErr := p.vibeFfiTaggedType("FfiCallError", anchor)
	errChan := ffiErr
	if errType != nil {
		union := p.vibelangSynthesized(p.factory.NewUnionTypeNode(p.newNodeList(anchor, []*ast.Node{errType, ffiErr})), anchor)
		errChan = p.vibelangSynthesized(p.factory.NewParenthesizedTypeNode(union), anchor)
	}
	capFfi := p.vibeFfiTaggedType("vibe:ffi/Capability.Ffi", anchor)
	effectRef := p.vibelangSynthesized(p.factory.NewQualifiedName(p.vibelangIntrinsic("Effect", anchor), p.mIdent("Effect", anchor)), anchor)
	return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(effectRef, p.newNodeList(anchor, []*ast.Node{retNode, errChan, capFfi})), anchor)
}

func (p *Parser) vibeFfiTaggedType(tag string, anchor core.TextRange) *ast.Node {
	roMod := p.vibelangSynthesized(p.factory.NewModifier(ast.KindReadonlyKeyword), anchor)
	mods := p.newModifierList(anchor, []*ast.Node{roMod})
	strLit := p.vibelangSynthesized(p.factory.NewLiteralTypeNode(p.vibelangSynthesized(p.factory.NewStringLiteral(tag, ast.TokenFlagsNone), anchor)), anchor)
	prop := p.vibelangSynthesized(p.factory.NewPropertySignatureDeclaration(mods, p.mIdent("_tag", anchor), nil, strLit, nil), anchor)
	return p.vibelangSynthesized(p.factory.NewTypeLiteralNode(p.newNodeList(anchor, []*ast.Node{prop})), anchor)
}
