package checker

import (
	"cmp"
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// valueReferenceThreshold is the approximate length, in characters, a VibeLang
// declaration's inferred type may reach before it is written again with value
// references. A module of schemas that build on one another otherwise repeats
// every schema's structure at each use, so the declaration file grows
// exponentially with the nesting depth and a wide union passes the length the
// compiler will serialize (TS7056).
const valueReferenceThreshold = 4096

// valueReferences names the constants a declaration's type may refer to with
// typeof instead of repeating their structure.
type valueReferences struct {
	root   *Type
	byType map[*Type]*ast.Symbol
}

// valueReferenceCandidate is one constant in scope of a source file: a
// top-level const of the file, or a const an import of the file names.
type valueReferenceCandidate struct {
	symbol *ast.Symbol
	t      *Type
	// local is true for a const the file declares, which only a later
	// declaration may refer to.
	local bool
	pos   int
	name  string
}

// serializeWithValueReferences serializes a VibeLang variable's type again
// when its structural form is long, writing typeof X wherever a nested type is
// the type of a constant X in scope. typeof X is by definition the type of X,
// so the declaration's type is unchanged.
func (b *NodeBuilderImpl) serializeWithValueReferences(declaration *ast.Node, symbol *ast.Symbol, result *ast.Node) *ast.Node {
	if result == nil || declaration == nil || b.ctx.approximateLength <= valueReferenceThreshold || b.ctx.valueReferences != nil {
		return result
	}
	file := ast.GetSourceFileOfNode(declaration)
	if !ast.IsVariableDeclaration(declaration) || file == nil || !file.IsVibeLang() || b.ctx.encounteredError {
		return result
	}
	if symbol == nil {
		symbol = b.ch.getSymbolOfDeclaration(declaration)
	}
	if symbol == nil {
		return result
	}
	references := b.valueReferencesFor(file, declaration, symbol)
	if len(references.byType) == 0 {
		return result
	}
	length, truncating := b.ctx.approximateLength, b.ctx.truncating
	b.ctx.approximateLength, b.ctx.truncating = 0, false
	b.ctx.valueReferences = references
	shorter := b.serializeTypeForDeclaration(declaration, nil, symbol, true)
	b.ctx.valueReferences = nil
	if shorter == nil || b.ctx.encounteredError || b.ctx.approximateLength >= length {
		b.ctx.approximateLength, b.ctx.truncating = length, truncating
		return result
	}
	return shorter
}

// valueReferencesFor collects the constants the declaration may refer to: the
// file's constants declared before it and the constants the file imports. The
// first constant of a type, in source order and then by name, stands for it.
func (b *NodeBuilderImpl) valueReferencesFor(file *ast.SourceFile, declaration *ast.Node, symbol *ast.Symbol) *valueReferences {
	candidates, ok := b.valueReferenceCandidates[file]
	if !ok {
		candidates = b.collectValueReferenceCandidates(file)
		if b.valueReferenceCandidates == nil {
			b.valueReferenceCandidates = make(map[*ast.SourceFile][]valueReferenceCandidate)
		}
		b.valueReferenceCandidates[file] = candidates
	}
	references := &valueReferences{
		root:   b.ch.getWidenedLiteralType(b.ch.getTypeOfSymbol(symbol)),
		byType: make(map[*Type]*ast.Symbol, len(candidates)),
	}
	for _, candidate := range candidates {
		if candidate.symbol == symbol || candidate.local && candidate.pos >= declaration.Pos() {
			continue
		}
		if _, taken := references.byType[candidate.t]; !taken {
			references.byType[candidate.t] = candidate.symbol
		}
	}
	return references
}

func (b *NodeBuilderImpl) collectValueReferenceCandidates(file *ast.SourceFile) []valueReferenceCandidate {
	var candidates []valueReferenceCandidate
	add := func(symbol *ast.Symbol, name string, local bool) {
		declaration := symbol.ValueDeclaration()
		if declaration == nil || !ast.IsVariableDeclaration(declaration) || !ast.IsVarConst(declaration) || !ast.IsIdentifier(declaration.Name()) {
			return
		}
		if local && (declaration.Parent == nil || declaration.Parent.Parent == nil || declaration.Parent.Parent.Parent != file.AsNode()) {
			return
		}
		t := b.ch.getTypeOfSymbol(symbol)
		if !b.isValueReferenceType(t) {
			return
		}
		candidates = append(candidates, valueReferenceCandidate{symbol: symbol, t: t, local: local, pos: declaration.Pos(), name: name})
	}
	for name, local := range file.AsNode().Locals() {
		if exported := local.ExportSymbol(); exported != nil {
			local = exported
		}
		switch {
		case local.Flags()&ast.SymbolFlagsBlockScopedVariable != 0:
			add(local, name, true)
		case local.Flags()&ast.SymbolFlagsAlias != 0:
			b.addImportedValueReferences(local, name, add)
		}
	}
	slices.SortFunc(candidates, func(left, right valueReferenceCandidate) int {
		if left.local != right.local {
			if left.local {
				return -1
			}
			return 1
		}
		if left.local && left.pos != right.pos {
			return cmp.Compare(left.pos, right.pos)
		}
		return cmp.Compare(left.name, right.name)
	})
	return candidates
}

// addImportedValueReferences adds the const a named import resolves to, or the
// consts a namespace import of a project module exports.
func (b *NodeBuilderImpl) addImportedValueReferences(alias *ast.Symbol, name string, add func(symbol *ast.Symbol, name string, local bool)) {
	target := b.ch.resolveAlias(alias)
	if target == nil || target == b.ch.unknownSymbol {
		return
	}
	if target.Flags()&ast.SymbolFlagsBlockScopedVariable != 0 {
		add(target, name, false)
		return
	}
	if target.Flags()&ast.SymbolFlagsValueModule == 0 {
		return
	}
	module := ast.GetSourceFileOfModule(target)
	if module == nil || b.ch.program.IsSourceFileFromExternalLibrary(module) || module.IsDeclarationFile {
		return
	}
	for exportName, exported := range b.ch.getExportsOfModule(target) {
		if exported.Flags()&ast.SymbolFlagsAlias != 0 {
			exported = b.ch.resolveAlias(exported)
		}
		if exported != nil && exported != b.ch.unknownSymbol && exported.Flags()&ast.SymbolFlagsBlockScopedVariable != 0 {
			add(exported, name+"."+exportName, false)
		}
	}
}

// isValueReferenceType reports whether a constant of the type is worth a
// reference: an object type that is written with its structure, as an
// instantiated generic or an anonymous object is, and not by a short name.
func (b *NodeBuilderImpl) isValueReferenceType(t *Type) bool {
	if t == nil || t.flags&TypeFlagsObject == 0 || t.alias != nil || b.ch.isArrayOrTupleType(t) {
		return false
	}
	if t.objectFlags&ObjectFlagsReference != 0 {
		return len(b.ch.getTypeArguments(t)) != 0
	}
	return t.objectFlags&ObjectFlagsAnonymous != 0 && (t.symbol == nil || t.symbol.Flags()&(ast.SymbolFlagsClass|ast.SymbolFlagsEnum|ast.SymbolFlagsValueModule) == 0)
}

// valueReferenceForType returns typeof X when the type, nested in the
// declaration being serialized, is the type of a constant X in scope.
func (b *NodeBuilderImpl) valueReferenceForType(t *Type) *ast.TypeNode {
	references := b.ctx.valueReferences
	if references == nil || t == references.root || t.flags&TypeFlagsObject == 0 {
		return nil
	}
	symbol := references.byType[t]
	if symbol == nil || !b.ch.IsValueSymbolAccessible(symbol, b.ctx.enclosingDeclaration) {
		return nil
	}
	node := b.symbolToTypeNode(symbol, ast.SymbolFlagsValue, nil)
	if node == nil {
		return nil
	}
	b.ctx.approximateLength += len(symbol.Name()) + 7
	return node
}
