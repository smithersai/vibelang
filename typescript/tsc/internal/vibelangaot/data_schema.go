package vibelangaot

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// collectDataSchemas extracts `data` and `schema` declarations from files.
func (p *Program) collectDataSchemas(files []*ast.SourceFile) {
	for _, f := range files {
		if f == nil {
			continue
		}
		for _, stmt := range f.Statements.Nodes {
			switch {
			case parser.IsDataDeclaration(stmt):
				p.registerData(f, stmt)
			case stmt.Kind == ast.KindVariableStatement:
				p.collectSchemaStmt(f, stmt)
			}
		}
	}
}

func (p *Program) registerData(file *ast.SourceFile, alias *ast.Node) {
	decl := &DataDecl{Name: alias.Name().Text(), Node: alias}
	for i, v := range parser.DataVariants(alias) {
		name, ok := staticPropertyName(v.Name())
		if !ok {
			continue
		}
		decl.Variants = append(decl.Variants, DataVariant{
			Name:   name,
			TagID:  i + 1,
			Fields: extractTypeLiteralFields(file, v.Type()),
		})
	}
	p.addData(decl)
}

func (p *Program) addData(decl *DataDecl) {
	if _, dup := p.DataByName[decl.Name]; dup {
		return
	}
	p.DataDecls = append(p.DataDecls, decl)
	p.DataByName[decl.Name] = decl
}

func (p *Program) collectSchemaStmt(file *ast.SourceFile, stmt *ast.Node) {
	list := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	for _, d := range list.Declarations.Nodes {
		vd := d.AsVariableDeclaration()
		if vd.Name() == nil || vd.Name().Kind != ast.KindIdentifier || vd.Initializer == nil {
			continue
		}
		init := ast.SkipParentheses(vd.Initializer)
		if !ast.IsCallExpression(init) {
			continue
		}
		name := vd.Name().Text()
		switch q := QualifiedCallee(init.Expression()); {
		case q == "Schema.Struct" && len(init.Arguments()) == 1:
			fields := schemaFields(file, init.Arguments()[0])
			p.addSchema(&SchemaDecl{Name: name, Fields: fields, Node: d, WireLayout: ComputeWireLayout(name, 0, fields)})
		case q == "Schema.TaggedUnion" && len(init.Arguments()) == 1:
			p.addData(schemaTaggedUnion(file, name, d, init.Arguments()[0]))
		case strings.HasPrefix(q, "Schema."):
			p.addSchema(&SchemaDecl{Name: name, AliasText: SourceSlice(file, init), Node: d})
		}
	}
}

func (p *Program) addSchema(decl *SchemaDecl) {
	if _, dup := p.SchemaByName[decl.Name]; dup {
		return
	}
	p.SchemaDecls = append(p.SchemaDecls, decl)
	p.SchemaByName[decl.Name] = decl
}

func schemaTaggedUnion(file *ast.SourceFile, name string, node, obj *ast.Node) *DataDecl {
	decl := &DataDecl{Name: name, Node: node}
	if obj.Kind != ast.KindObjectLiteralExpression {
		return decl
	}
	for i, prop := range obj.AsObjectLiteralExpression().Properties.Nodes {
		vname, val := ExtractObjPropKV(file, prop)
		if vname == "" {
			continue
		}
		decl.Variants = append(decl.Variants, DataVariant{Name: vname, TagID: i + 1, Fields: schemaFields(file, val)})
	}
	return decl
}

// schemaFields reads `{ field: Schema... }` back to source-level field types.
func schemaFields(file *ast.SourceFile, obj *ast.Node) []FieldDecl {
	if obj == nil || obj.Kind != ast.KindObjectLiteralExpression {
		return nil
	}
	var fields []FieldDecl
	for _, prop := range obj.AsObjectLiteralExpression().Properties.Nodes {
		name, val := ExtractObjPropKV(file, prop)
		if name == "" || val == nil {
			continue
		}
		fields = append(fields, FieldDecl{Name: name, TypeText: schemaFieldType(SourceSlice(file, val))})
	}
	return fields
}

// schemaFieldType maps `id: number` (VibeLang source) or `Schema.Number`
// (hand-written Effect) to a TypeScript type name.
func schemaFieldType(text string) string {
	if _, after, ok := strings.Cut(text, ":"); ok && !strings.HasPrefix(text, "Schema.") {
		return strings.TrimRight(strings.TrimSpace(after), ";,")
	}
	switch strings.TrimPrefix(text, "Schema.") {
	case "Number":
		return "number"
	case "String":
		return "string"
	case "Boolean":
		return "boolean"
	case "Int":
		return "int32"
	}
	return text
}

// DataWireLayout returns the SAB layout of the largest variant of a data
// declaration, which bounds the stride of every variant.
func DataWireLayout(decl *DataDecl) WireLayout {
	best := WireLayout{TypeName: decl.Name, ByteSize: 4, Alignment: 4}
	for _, v := range decl.Variants {
		if l := ComputeWireLayout(decl.Name+"."+v.Name, v.TagID, v.Fields); l.ByteSize > best.ByteSize {
			best = l
		}
	}
	return best
}

// collectEffectfulLayer records Layer.effect / Layer.scoped(Service, eff).
// The statement stays in TopLevelStmts because its effect must still run.
func (p *Program) collectEffectfulLayer(varName, q string, expr *ast.Node) {
	if (q != "Layer.effect" && q != "Layer.scoped") || len(expr.Arguments()) != 2 {
		return
	}
	svc := expr.Arguments()[0]
	if svc.Kind != ast.KindIdentifier {
		return
	}
	p.ServiceImpls[svc.Text()] = &ServiceImpl{ServiceName: svc.Text(), ImplExpr: expr.Arguments()[1], LayerName: varName}
	p.LayerAliases[varName] = []string{svc.Text()}
	if q == "Layer.scoped" {
		p.UsesScopes = true
	}
}

// collectRegions records scope frames (`scoped`, `acquireRelease`,
// `ensuring`, `onExit`) and interruption mask regions in every file.
func (p *Program) collectRegions() {
	for _, f := range p.SourceFiles {
		for _, stmt := range f.Statements.Nodes {
			p.visitRegions(stmt, 0, -1)
		}
	}
	if len(p.ScopeSpecs) > 0 {
		p.UsesScopes = true
	}
}

func (p *Program) visitRegions(n *ast.Node, maskDepth, scope int) {
	if kind := maskKindOf(n); kind != "" {
		maskDepth++
		p.MaskSpecs = append(p.MaskSpecs, MaskRegionSpec{Node: n, Kind: kind, Depth: maskDepth})
	}
	switch {
	case IsNamedCall(n, "scoped"):
		p.ScopeSpecs = append(p.ScopeSpecs, ScopeFrameSpec{Node: n, InlineTryFinal: true})
		scope = len(p.ScopeSpecs) - 1
	case IsNamedCall(n, "acquireRelease") || IsNamedCall(n, "ensuring") || IsNamedCall(n, "onExit"):
		if scope < 0 {
			p.ScopeSpecs = append(p.ScopeSpecs, ScopeFrameSpec{Node: n, InlineTryFinal: true})
			scope = len(p.ScopeSpecs) - 1
		}
		frame := &p.ScopeSpecs[scope]
		frame.ReleaseCount++
		if args := n.Arguments(); len(args) > 1 && containsAsync(args[len(args)-1]) {
			frame.HasAsyncRelease = true
			frame.InlineTryFinal = false
		}
	case scope >= 0 && (IsNamedCall(n, "fork") || IsIntrinsicCall(n, "$forkDetach") || IsIntrinsicCall(n, "$forkScoped") || IsIntrinsicCall(n, "$forkIn")):
		p.ScopeSpecs[scope].InlineTryFinal = false
	}
	n.ForEachChild(func(ch *ast.Node) bool {
		p.visitRegions(ch, maskDepth, scope)
		return false
	})
}

// maskKindOf returns the mask kind of a mask block or a mask combinator call
// (`uninterruptible(e)`, `mask.uninterruptible(e)`, `restore(e)`).
func maskKindOf(n *ast.Node) string {
	if kind := MaskBlockKind(n); kind != "" {
		return kind
	}
	for _, kind := range []string{"uninterruptible", "interruptible", "restore"} {
		if IsNamedCall(n, kind) {
			return kind
		}
	}
	return ""
}

func containsAsync(n *ast.Node) bool {
	found := false
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if found {
			return
		}
		if n.Kind == ast.KindAwaitExpression || IsNamedCall(n, "sleep") || IsNamedCall(n, "promise") ||
			IsNamedCall(n, "tryPromise") || IsNamedCall(n, "timeout") {
			found = true
			return
		}
		n.ForEachChild(func(ch *ast.Node) bool { walk(ch); return found })
	}
	walk(n)
	return found
}
