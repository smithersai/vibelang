package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Brand declarations (VIP-83): nominal, refined, subtype, composed, and
// program-global branded types lowered to Effect 4's Brand via vibelang-runtime.
//
//	brand UserId = string
//	brand Selector = Bytes4
//	brand Uint8 = bigint where (n) => n >= 0n && n <= 255n || "expected 0..255"
//	brand PositiveInt = Positive & Int
//	export global brand Address = Uint8Array where (b) => b.length === 20
//
// Each parses into a companion TypeAliasDeclaration (in reparseList) and a
// const VariableStatement calling $brandNominal, $brandRefined, or $brandAll.

const (
	// VibeSyntaxBrand is the Name recorded for a `brand Name = ...` declaration.
	VibeSyntaxBrand = "brand"
	// VibeSyntaxGlobalBrand is the Name recorded for a `global brand Name = ...` declaration.
	VibeSyntaxGlobalBrand = "global brand"
)

const (
	// VibeLangDefaultBrandExportCode is EK8302.
	VibeLangDefaultBrandExportCode int32 = 8302
	// VibeLangDefaultBrandExportMessage is EK8302's diagnostic text.
	VibeLangDefaultBrandExportMessage = "A `brand` declaration cannot follow `export default`; write a named declaration and `export { Name as default }`."
	// VibeLangBrandHeaderCode is EK8303.
	VibeLangBrandHeaderCode int32 = 8303
	// VibeLangBrandGenericMessage is EK8303's diagnostic text for generic brands.
	VibeLangBrandGenericMessage = "A `brand` declaration cannot declare type parameters."
	// VibeLangBrandIncompleteMessage is EK8303's diagnostic text for incomplete brands.
	VibeLangBrandIncompleteMessage = "A `brand` declaration needs `= BaseType` (and an optional `where (x) => predicate`)."
)

// IsBrandDeclaration reports whether node is the VariableStatement of a
// VIP-83 `brand` or `global brand` declaration.
func IsBrandDeclaration(node *ast.Node) bool {
	if node == nil || node.Kind != ast.KindVariableStatement {
		return false
	}
	list := node.AsVariableStatement().DeclarationList
	if list == nil || len(list.AsVariableDeclarationList().Declarations.Nodes) != 1 {
		return false
	}
	init := list.AsVariableDeclarationList().Declarations.Nodes[0].Initializer()
	return IsBrandCall(init)
}

// IsBrandCall reports whether node is the $brandNominal / $brandRefined /
// $brandAll call emitted by parseBrandDeclaration.
func IsBrandCall(node *ast.Node) bool {
	if node == nil || node.Kind != ast.KindCallExpression || node.Flags&ast.NodeFlagsVibeLang == 0 {
		return false
	}
	callee := node.Expression()
	if !ast.IsIdentifier(callee) {
		return false
	}
	switch callee.Text() {
	case "$brandNominal", "$brandRefined", "$brandAll":
		return true
	}
	return false
}

// BrandCallKind returns "$brandNominal", "$brandRefined", "$brandAll", or "".
func BrandCallKind(node *ast.Node) string {
	if !IsBrandCall(node) {
		return ""
	}
	return node.Expression().Text()
}

// IsGlobalBrandDeclaration reports whether node is a `global brand` declaration
// (VIP-83), identified by its recorded VibeSyntaxGlobalBrand entry or marker.
func IsGlobalBrandDeclaration(file *ast.SourceFile, node *ast.Node) bool {
	if file == nil || !IsBrandDeclaration(node) {
		return false
	}
	// Check whether the source text before `brand` has `global` on the declaration's range.
	text := file.Text()
	start := scanner.SkipTrivia(text, node.Pos())
	end := min(node.End(), len(text))
	if start >= end {
		return false
	}
	// Walk modifiers (`export`, `global`) up to `brand`.
	head := text[start:end]
	if idx := findWordInHead(head, "global"); idx >= 0 {
		brandIdx := findWordInHead(head, "brand")
		return brandIdx > idx
	}
	return false
}

func findWordInHead(head, word string) int {
	n := len(word)
	for i := 0; i+n <= len(head); i++ {
		if head[i] == '=' || head[i] == '\n' {
			return -1
		}
		if head[i:i+n] == word {
			beforeOk := i == 0 || !isIdentByte(head[i-1])
			afterOk := i+n == len(head) || !isIdentByte(head[i+n])
			if beforeOk && afterOk {
				return i
			}
		}
	}
	return -1
}

func isIdentByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '$'
}

// scanStartOfGlobalBrand reports whether the current token `global` starts
// `global brand Name` on the same line. Call through lookAhead.
func (p *Parser) scanStartOfGlobalBrand() bool {
	if p.token != ast.KindGlobalKeyword {
		return false
	}
	p.nextToken()
	if p.hasPrecedingLineBreak() || p.token != ast.KindIdentifier || p.scanner.TokenValue() != "brand" {
		return false
	}
	p.nextToken()
	return !p.hasPrecedingLineBreak() && p.isIdentifier()
}

// parseBrandDeclaration parses `[global] brand Name = Base [where predicate]`.
func (p *Parser) parseBrandDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, isGlobal bool) *ast.Node {
	headStart := p.tokenRange()
	if isGlobal {
		p.nextToken() // global
	}
	brandWord := p.tokenRange()
	if p.scanner.HasUnicodeEscape() || p.scanner.HasExtendedUnicodeEscape() {
		p.parseErrorAtCurrentToken(diagnostics.Keywords_cannot_contain_escape_characters)
	}
	p.nextToken() // brand
	name := p.parseBindingIdentifier()

	// Reject generic brand Name<T> = ... (EK8303).
	if p.token == ast.KindLessThanToken {
		tpStart := p.scanner.TokenStart()
		p.parseTypeParameters()
		p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, core.NewTextRange(tpStart, p.nodePos()), "EK", diagnostics.CategoryError, VibeLangBrandHeaderCode, VibeLangBrandGenericMessage))
		p.hasParseError = true
	}

	var baseType *ast.Node
	var predicate *ast.Node
	if p.parseOptional(ast.KindEqualsToken) {
		baseType = p.parseType()
		if p.token == ast.KindIdentifier && p.scanner.TokenValue() == "where" && !p.hasPrecedingLineBreak() {
			p.nextToken() // where
			predicate = p.parseAssignmentExpressionOrHigher()
		}
	} else {
		p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, name.Loc, "EK", diagnostics.CategoryError, VibeLangBrandHeaderCode, VibeLangBrandIncompleteMessage))
		p.hasParseError = true
		baseType = p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindUnknownKeyword), name.Loc)
	}
	p.parseSemicolon()

	syntaxName := VibeSyntaxBrand
	if isGlobal {
		syntaxName = VibeSyntaxGlobalBrand
	}
	p.recordVibeSyntax(VibeSyntax{
		Kind:    VibeSyntaxDeclaration,
		Name:    syntaxName,
		Ambient: p.isVibeLangAmbientService(modifiers),
		Head:    core.NewTextRange(headStart.Pos(), name.End()),
		Range:   core.NewTextRange(scanner.SkipTrivia(p.sourceText, pos), p.nodePos()),
	})

	// Detect composed brand `brand Name = A & B` (intersection of named brand types with no `where`).
	var composedRefs []*ast.Node
	if predicate == nil && baseType.Kind == ast.KindIntersectionType {
		types := baseType.AsIntersectionTypeNode().Types.Nodes
		allIdent := len(types) >= 2
		for _, member := range types {
			if member.Kind != ast.KindTypeReference || !ast.IsIdentifier(member.AsTypeReferenceNode().TypeName) || member.AsTypeReferenceNode().TypeArguments != nil {
				allIdent = false
				break
			}
			composedRefs = append(composedRefs, p.vibelangSynthesized(p.factory.NewIdentifier(member.AsTypeReferenceNode().TypeName.Text()), member.Loc))
		}
		if !allIdent {
			composedRefs = nil
		}
	}

	// Build companion type alias:
	//   composed: type Name = A & B
	//   others:   type Name = Base & Brand.Brand<"<file>#Name">
	brandKey := string(p.opts.FileName) + "#" + name.Text()
	var aliasType *ast.Node
	if len(composedRefs) > 0 {
		aliasType = baseType
	} else {
		brandNs := p.vibelangIntrinsic("Brand", brandWord)
		brandMember := p.vibelangSynthesized(p.factory.NewIdentifier("Brand"), brandWord)
		brandQName := p.vibelangSynthesized(p.factory.NewQualifiedName(brandNs, brandMember), brandWord)
		keyLit := p.vibelangSynthesized(p.factory.NewLiteralTypeNode(p.vibelangSynthesized(p.factory.NewStringLiteral(brandKey, ast.TokenFlagsNone), name.Loc)), name.Loc)
		brandRef := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(brandQName, p.newNodeList(brandWord, []*ast.Node{keyLit})), brandWord)
		aliasType = p.vibelangSpanning(p.factory.NewIntersectionTypeNode(p.newNodeList(baseType.Loc, []*ast.Node{baseType, brandRef})), baseType.Loc)
	}

	// Build value initializer: $brandAll<Name>(A, B), $brandRefined<Name, Base>(pred), or $brandNominal<Name, Base>().
	nameTypeRef := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangSynthesized(p.factory.NewIdentifier(name.Text()), name.Loc), nil), name.Loc)
	var initCall *ast.Node
	switch {
	case len(composedRefs) > 0:
		callee := p.vibelangIntrinsic("$brandAll", brandWord)
		typeArgs := p.newNodeList(brandWord, []*ast.Node{nameTypeRef})
		args := p.newNodeList(baseType.Loc, composedRefs)
		initCall = p.vibelangSpanning(p.factory.NewCallExpression(callee, nil, typeArgs, args, ast.NodeFlagsNone), core.NewTextRange(brandWord.Pos(), baseType.End()))
	case predicate != nil:
		callee := p.vibelangIntrinsic("$brandRefined", brandWord)
		baseClone := p.vibelangBrandInputType(baseType)
		typeArgs := p.newNodeList(brandWord, []*ast.Node{nameTypeRef, baseClone})
		args := p.newNodeList(predicate.Loc, []*ast.Node{predicate})
		initCall = p.vibelangSpanning(p.factory.NewCallExpression(callee, nil, typeArgs, args, ast.NodeFlagsNone), core.NewTextRange(brandWord.Pos(), predicate.End()))
	default:
		callee := p.vibelangIntrinsic("$brandNominal", brandWord)
		baseClone := p.vibelangBrandInputType(baseType)
		typeArgs := p.newNodeList(brandWord, []*ast.Node{nameTypeRef, baseClone})
		args := p.newNodeList(brandWord, nil)
		initCall = p.vibelangSpanning(p.factory.NewCallExpression(callee, nil, typeArgs, args, ast.NodeFlagsNone), core.NewTextRange(brandWord.Pos(), baseType.End()))
	}
	initCall.Flags |= ast.NodeFlagsVibeLang

	// For `global brand`, ensure the declaration is exported so other modules in the program can import it.
	effectiveMods := modifiers
	if isGlobal {
		effectiveMods = p.vibelangModifiers(effectiveMods, name, ast.KindExportKeyword)
	}

	declRange := core.NewTextRange(name.Pos(), initCall.End())
	decl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, nil, initCall), declRange)
	list := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(declRange, []*ast.Node{decl}), ast.NodeFlagsConst), declRange)
	statement := p.factory.NewVariableStatement(effectiveMods, list)
	p.finishNode(statement, pos)
	p.withJSDoc(statement, jsdoc)

	// Emit companion `type Name = ...` via reparseList.
	var aliasModifiers *ast.ModifierList
	if effectiveMods != nil {
		var copies []*ast.Node
		for _, m := range effectiveMods.Nodes {
			if ast.IsDecorator(m) {
				continue
			}
			copies = append(copies, p.vibelangSynthesized(p.factory.NewModifier(m.Kind), brandWord))
		}
		aliasModifiers = p.newModifierList(brandWord, copies)
	}
	aliasName := p.vibelangSynthesized(p.factory.NewIdentifier(name.Text()), name.Loc)
	alias := p.factory.NewTypeAliasDeclaration(aliasModifiers, aliasName, nil, aliasType)
	p.reparseList = append(p.reparseList, p.vibelangSynthesized(alias, brandWord))
	return statement
}

// vibelangBrandInputType clones a simple TypeNode so it can appear both in the
// companion type alias and as the second type argument of $brandNominal/$brandRefined
// without sharing one AST parent pointer.
func (p *Parser) vibelangBrandInputType(t *ast.Node) *ast.Node {
	if t == nil {
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindUnknownKeyword), core.NewTextRange(0, 1))
	}
	switch t.Kind {
	case ast.KindStringKeyword, ast.KindNumberKeyword, ast.KindBigIntKeyword, ast.KindBooleanKeyword, ast.KindSymbolKeyword, ast.KindUnknownKeyword, ast.KindAnyKeyword:
		return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(t.Kind), t.Loc)
	case ast.KindTypeReference:
		ref := t.AsTypeReferenceNode()
		if ast.IsIdentifier(ref.TypeName) && ref.TypeArguments == nil {
			return p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangSynthesized(p.factory.NewIdentifier(ref.TypeName.Text()), ref.TypeName.Loc), nil), t.Loc)
		}
	}
	// Fallback: Brand.Unbranded<Name> is inferred by default if we omit or pass a fresh node.
	return p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindAnyKeyword), t.Loc)
}
