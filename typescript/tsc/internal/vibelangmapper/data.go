package vibelangmapper

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Data declarations (VIP-16, VIP-28, D307): tagged unions backed by Effect's
// Data.TaggedEnum type and Data.taggedEnum constructors.
//
//	data Delivery {
//	  Waiting
//	  Sent { tracking: string }
//	}
//
// projects to:
//
//	type Delivery = Data.TaggedEnum<{
//	  Waiting: {}
//	  Sent: { readonly tracking: string }
//	}>; const Delivery = Data.taggedEnum<Delivery>();
//
// A generic data declaration also emits its hygienic WithGenerics interface and
// typed GenericConstructor constant:
//
//	data Option<T> { None; Some { value: T } }
//	type Option<T> = Data.TaggedEnum<{ None: {}; Some: { readonly value: T } }>;
//	interface $Option$Definition extends Data.TaggedEnum.WithGenerics<1> { readonly taggedEnum: Option<this["A"]>; }
//	const Option: Data.TaggedEnum.GenericConstructor<$Option$Definition> = Data.taggedEnum<$Option$Definition>();

// dataGenericNames are the type parameters Data.TaggedEnum.WithGenerics declares.
var dataGenericNames = []string{"A", "B", "C", "D"}

// dataReservedVariants are the members of Data.taggedEnum's constructors object
// that a data variant cannot name (VIP-16, EK1602).
var dataReservedVariants = []string{"$is", "$match"}

// isDataDefinition reports whether node is the interface a generic data
// declaration writes for Data.taggedEnum, $Name$Definition.
func isDataDefinition(node *ast.Node) bool {
	if node.Kind != ast.KindInterfaceDeclaration || node.Flags&ast.NodeFlagsReparsed == 0 {
		return false
	}
	clauses := node.AsInterfaceDeclaration().HeritageClauses
	if clauses == nil || len(clauses.Nodes) != 1 {
		return false
	}
	types := clauses.Nodes[0].AsHeritageClause().Types.Nodes
	return len(types) == 1 && types[0].Expression().Kind == ast.KindPropertyAccessExpression && types[0].Expression().Name().Text() == "WithGenerics"
}

// dataDeclaration projects a data declaration's type alias into its Effect
// TypeScript form, preserving source spans for the declaration name, type
// parameters, variant names, and payload fields. The parser's synthesized
// constructor constant and WithGenerics interface siblings are skipped here and
// emitted alongside the type alias.
func (p *projector) dataDeclaration(node *ast.Node) {
	if !parser.IsDataDeclaration(node) {
		return
	}
	alias := node.AsTypeAliasDeclaration()
	name := alias.Name()
	if name == nil {
		return
	}
	keywordStart, ok := p.keywordBefore(name, "data")
	if !ok {
		p.unprojected(node)
		return
	}
	ambient := ast.HasSyntacticModifier(node, ast.ModifierFlagsAmbient)
	if ambient {
		p.diagnostics = append(p.diagnostics, Diagnostic{
			Start:   keywordStart,
			Length:  len("data"),
			Code:    1607,
			Message: parser.VibeLangAmbientDataMessage,
		})
	}

	// Replace only the `data` keyword with `type`; leading modifiers (such as
	// `export`) and any trivia before the name remain verbatim.
	p.plan.replace(keywordStart, name.Pos(), "type")

	head := name.End()
	var typeParams []*ast.Node
	if alias.TypeParameters != nil {
		typeParams = alias.TypeParameters.Nodes
		p.visitList(typeParams, env{})
		closing := scanner.SkipTrivia(p.text, alias.TypeParameters.End())
		if closing < len(p.text) && p.text[closing] == '>' {
			head = closing + 1
		}
	}
	p.checkDataTypeParameters(name.Text(), typeParams)

	data := p.names.prelude("Data")
	prefix := dataCompanionModifiers(node)

	var body *ast.Node
	if ref := alias.Type; ref != nil && ref.Kind == ast.KindTypeReference && len(ref.TypeArguments()) == 1 && ref.TypeArguments()[0].Kind == ast.KindTypeLiteral {
		body = ref.TypeArguments()[0]
	}
	open := -1
	if body != nil {
		cand := p.tokenStart(body)
		if cand >= head && cand < len(p.text) && p.text[cand] == '{' {
			open = cand
		}
	}
	if open < 0 {
		// Missing variant body (parser reports EK1604, or EK1607 when ambient).
		// Emit an empty TaggedEnum so subsequent statements keep valid syntax.
		p.plan.insert(node.End(), " = "+data+".TaggedEnum<{}>;"+p.dataCompanions(node, name.Text(), typeParams, data, prefix, ambient))
		return
	}

	if strings.TrimSpace(p.text[head:open]) == "" {
		p.plan.replace(head, open, " = "+data+".TaggedEnum<")
	} else {
		gap := " = "
		if open > head && (p.text[open-1] == ' ' || p.text[open-1] == '\t' || p.text[open-1] == '\n' || p.text[open-1] == '\r') {
			gap = "= "
		}
		p.plan.insert(open, gap+data+".TaggedEnum<")
	}

	for _, variant := range parser.DataVariants(node) {
		vName := variant.Name()
		if vName == nil {
			continue
		}
		variantName := vName.Text()
		if slices.Contains(dataReservedVariants, variantName) {
			p.syntaxDiagnostic(vName, 1602, variantName+" cannot name a variant: Data.taggedEnum gives every data type its own "+variantName+". Rename the variant and its references.")
		}
		fields := variant.Type()
		switch {
		case fields == nil || fields.Flags&ast.NodeFlagsReparsed != 0:
			// Unit variant: `Waiting` -> `Waiting: {}`
			p.plan.insert(vName.End(), ": {}")
		case fields.Flags&ast.NodeFlagsVibeLang != 0:
			// Malformed parenthesized variant: `A(x: number)` -> `A: {}` + EK1606.
			p.syntaxDiagnostic(fields, 1606, variantName+" lists its payload in parentheses: a variant's payload is a field list in braces, "+variantName+" { x: number }.")
			p.plan.replace(vName.End(), fields.End(), ": {}")
		default:
			// Payload variant: `Sent { tracking: string }` -> `Sent: { readonly tracking: string }`
			p.plan.insert(vName.End(), ":")
			p.checkDataVariantFields(fields)
			p.visit(fields, env{})
		}
	}

	closingBrace := ""
	if end := node.End(); end <= open+1 || p.text[end-1] != '}' {
		closingBrace = "}"
	}
	p.plan.insert(node.End(), closingBrace+">;"+p.dataCompanions(node, name.Text(), typeParams, data, prefix, ambient))
}

// dataCompanions renders the WithGenerics definition interface (for generic
// data) and the Data.taggedEnum constructor constant following the type alias.
func (p *projector) dataCompanions(alias *ast.Node, name string, typeParams []*ast.Node, data string, prefix string, ambient bool) string {
	var out strings.Builder
	if len(typeParams) > 0 {
		defName := p.dataDefinitionName(name)
		args := make([]string, len(typeParams))
		for i := range typeParams {
			if i < len(dataGenericNames) {
				args[i] = `this["` + dataGenericNames[i] + `"]`
			} else {
				args[i] = "unknown"
			}
		}
		withCount := strconv.Itoa(min(len(typeParams), len(dataGenericNames)))
		out.WriteString(" " + prefix + "interface " + defName + " extends " + data + ".TaggedEnum.WithGenerics<" + withCount + "> { readonly taggedEnum: " + name + "<" + strings.Join(args, ", ") + ">; }")
		if dataHasSynthesizedConstructors(alias) {
			if ambient {
				out.WriteString(" " + prefix + "const " + name + ": " + data + ".TaggedEnum.GenericConstructor<" + defName + ">;")
			} else {
				out.WriteString(" " + prefix + "const " + name + ": " + data + ".TaggedEnum.GenericConstructor<" + defName + "> = " + data + ".taggedEnum<" + defName + ">();")
			}
		}
		return out.String()
	}
	if dataHasSynthesizedConstructors(alias) {
		if ambient {
			out.WriteString(" " + prefix + "const " + name + ": " + data + ".TaggedEnum.Constructor<" + name + ">;")
		} else {
			out.WriteString(" " + prefix + "const " + name + " = " + data + ".taggedEnum<" + name + ">();")
		}
	}
	return out.String()
}

// dataDefinitionName chooses the hygienic helper interface name for a generic
// data declaration (VIP-28, detail 83): `$Name$Definition`, or
// `$Name$Definition$2`, `$Name$Definition$3`, ... when already taken.
func (p *projector) dataDefinitionName(name string) string {
	base := parser.DataDefinitionName(name)
	taken := func(candidate string) bool {
		return p.names.declared[candidate] || p.dataDefinitions[candidate]
	}
	candidate := base
	for i := 2; taken(candidate); i++ {
		candidate = base + "$" + strconv.Itoa(i)
	}
	if p.dataDefinitions == nil {
		p.dataDefinitions = map[string]bool{}
	}
	p.dataDefinitions[candidate] = true
	return candidate
}

// dataCompanionModifiers returns the modifiers (`export `, `declare `) copied
// onto a data declaration's companion interface and constructor constant.
func dataCompanionModifiers(node *ast.Node) string {
	var out strings.Builder
	if ast.HasSyntacticModifier(node, ast.ModifierFlagsExport) {
		out.WriteString("export ")
	}
	if ast.HasSyntacticModifier(node, ast.ModifierFlagsAmbient) {
		out.WriteString("declare ")
	}
	return out.String()
}

// dataHasSynthesizedConstructors reports whether alias still has its
// parser-synthesized `const Name = Data.taggedEnum<...>()` sibling in the
// enclosing statement list. When the user writes `const Name =
// Data.taggedEnum<Name>()` beside a nongeneric data declaration (foldkit-15),
// the parser drops the synthesized companion so the written constant keeps its
// own position, docs, and export status.
func dataHasSynthesizedConstructors(alias *ast.Node) bool {
	if alias.Parent == nil || !alias.Parent.CanHaveStatements() {
		return true
	}
	statements := alias.Parent.Statements()
	i := slices.Index(statements, alias)
	if i <= 0 {
		return false
	}
	prev := statements[i-1]
	if !parser.IsDataConstructors(prev) {
		return false
	}
	decl := prev.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
	return decl.Name() != nil && decl.Name().Text() == alias.Name().Text()
}

// checkDataTypeParameters reports VIP-28 errors on a generic data declaration's
// type parameters: more than four parameters (EK2801), constraints (EK2126),
// and defaults (EK2803).
func (p *projector) checkDataTypeParameters(name string, params []*ast.Node) {
	for i, parameter := range params {
		if i == len(dataGenericNames) {
			p.syntaxDiagnostic(parameter, 2801, "data "+name+" has "+strconv.Itoa(len(params))+" type parameters, and Data.TaggedEnum.WithGenerics passes at most four.")
		}
		tp := parameter.AsTypeParameterDeclaration()
		if tp.Constraint != nil {
			p.syntaxDiagnostic(tp.Constraint, 2126, parameter.Name().Text()+" cannot have a constraint: Data.TaggedEnum.WithGenerics passes a data type's type parameters unconstrained.")
		}
		if tp.DefaultType != nil {
			p.syntaxDiagnostic(tp.DefaultType, 2803, parameter.Name().Text()+" cannot have a default in a data declaration. Write the default on a type alias, or write this declaration as its Effect TypeScript.")
		}
	}
}

// checkDataVariantFields reports VIP-16 field errors on a variant's payload
// type literal: non-field members, untyped fields, mutable fields (EK1606), and
// fields named _tag (EK1601).
func (p *projector) checkDataVariantFields(fields *ast.Node) {
	for _, field := range fields.Members() {
		switch {
		case field.Kind != ast.KindPropertySignature:
			p.syntaxDiagnostic(field, 1606, dataMemberText(p.text, p.tokenStart(field), field.End())+" is not a field: a variant holds only fields, each written name: Type or name?: Type.")
		case field.Type() == nil:
			fieldName := p.text[p.tokenStart(field.Name()):field.Name().End()]
			p.syntaxDiagnostic(field.Name(), 1606, fieldName+" has no type: write "+fieldName+": Type.")
		case !dataFieldHasReadonly(field):
			fieldName := p.text[p.tokenStart(field.Name()):field.Name().End()]
			p.syntaxDiagnostic(field.Name(), 1606, fieldName+" cannot be mutable: Data.TaggedEnum makes every field of a variant readonly.")
		case dataFieldNameIsTag(field.Name()):
			p.syntaxDiagnostic(field.Name(), 1601, "_tag cannot name a field: a variant's constructor sets _tag to the variant's name. Rename the field.")
		}
	}
}

// dataFieldHasReadonly reports whether field carries a readonly modifier (either
// written or synthesized by the parser's implicit-readonly mode).
func dataFieldHasReadonly(field *ast.Node) bool {
	modifiers := field.Modifiers()
	if modifiers == nil {
		return false
	}
	return slices.ContainsFunc(modifiers.Nodes, func(m *ast.Node) bool {
		return m.Kind == ast.KindReadonlyKeyword
	})
}

// dataFieldNameIsTag reports whether name statically spells `_tag`.
func dataFieldNameIsTag(name *ast.Node) bool {
	if name == nil {
		return false
	}
	if ast.IsIdentifier(name) || ast.IsStringLiteral(name) {
		return name.Text() == "_tag"
	}
	if name.Kind == ast.KindComputedPropertyName {
		expr := name.AsComputedPropertyName().Expression
		return ast.IsStringLiteral(expr) && expr.Text() == "_tag"
	}
	return false
}

// dataMemberText returns the first trimmed line of a malformed member for EK1606.
func dataMemberText(source string, start int, end int) string {
	if start < 0 || end > len(source) || start >= end {
		return ""
	}
	text := strings.TrimSpace(source[start:end])
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = text[:i]
	}
	return strings.TrimRight(text, ";, ")
}
