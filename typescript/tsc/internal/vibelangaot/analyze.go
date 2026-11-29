package vibelangaot

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Analyze performs whole-program static Effect analysis on parsed VibeLang
// source files and constructs the AOT Program IR.
func Analyze(entry *ast.SourceFile, files []*ast.SourceFile) (*Program, error) {
	p := &Program{
		EntryFile:        entry,
		SourceFiles:      files,
		ErrorByName:      map[string]*ErrorDecl{},
		ServiceByName:    map[string]*ServiceDecl{},
		ServiceImpls:     map[string]*ServiceImpl{},
		LayerAliases:     map[string][]string{},
		DataByName:       map[string]*DataDecl{},
		SchemaByName:     map[string]*SchemaDecl{},
		EffectFnByName:   map[string]*EffectFn{},
		EffectFnByNode:   map[*ast.Node]*EffectFn{},
		PlainFnByName:    map[string]*PlainFn{},
		KernelByCallNode: map[*ast.Node]*ParallelKernel{},
	}
	for _, f := range files {
		p.collectDeclarations(f)
	}
	p.collectDataSchemas(files)
	for _, f := range files {
		p.scanBodies(f)
	}
	p.propagateCallGraph()
	p.detectParallelKernels()
	p.collectRegions()
	p.detectColdEscapes()
	return p, nil
}

// collectDeclarations extracts top-level error, service, data, layer, effect
// function, and plain function declarations in source order.
func (p *Program) collectDeclarations(file *ast.SourceFile) {
	if file == nil {
		return
	}
	for _, stmt := range file.Statements.Nodes {
		switch stmt.Kind {
		case ast.KindClassDeclaration:
			p.collectClassDecl(file, stmt)
		case ast.KindFunctionDeclaration:
			p.collectFunctionDecl(file, stmt)
		case ast.KindVariableStatement:
			p.collectVariableStmt(file, stmt)
		case ast.KindImportDeclaration:
			// Effect/platform imports are replaced by the AOT runtime.
			if !isEffectRuntimeImport(stmt) {
				p.TopLevelStmts = append(p.TopLevelStmts, stmt)
			}
		default:
			p.TopLevelStmts = append(p.TopLevelStmts, stmt)
		}
	}
}

func isEffectRuntimeImport(stmt *ast.Node) bool {
	if stmt.Kind != ast.KindImportDeclaration {
		return false
	}
	spec := stmt.AsImportDeclaration().ModuleSpecifier
	if spec == nil || spec.Kind != ast.KindStringLiteral {
		return false
	}
	mod := spec.Text()
	return mod == "effect" || strings.HasPrefix(mod, "effect/") ||
		strings.HasPrefix(mod, "@effect/") || mod == "vibelang-runtime"
}

func (p *Program) collectClassDecl(file *ast.SourceFile, node *ast.Node) {
	switch {
	case IsErrorDecl(node):
		p.registerError(file, node)
	case IsServiceDecl(node):
		p.registerService(file, node)
	default:
		p.TopLevelStmts = append(p.TopLevelStmts, node)
	}
}

func (p *Program) registerError(file *ast.SourceFile, node *ast.Node) {
	name := node.Name().Text()
	decl := &ErrorDecl{
		Name:  name,
		TagID: len(p.Errors) + 1,
		Node:  node,
	}
	ext := ast.GetClassExtendsHeritageElement(node)
	if ext != nil {
		for _, ta := range ext.TypeArguments() {
			decl.Fields = append(decl.Fields, extractTypeLiteralFields(file, ta)...)
		}
	}
	p.Errors = append(p.Errors, decl)
	p.ErrorByName[name] = decl
}

func extractTypeLiteralFields(file *ast.SourceFile, typeNode *ast.Node) []FieldDecl {
	if typeNode == nil || typeNode.Kind != ast.KindTypeLiteral {
		return nil
	}
	var fields []FieldDecl
	for _, m := range typeNode.AsTypeLiteralNode().Members.Nodes {
		if m.Kind != ast.KindPropertySignature {
			continue
		}
		fname, ok := staticPropertyName(m.Name())
		if !ok || fname == "_tag" {
			continue
		}
		fields = append(fields, FieldDecl{
			Name:     fname,
			TypeText: CleanTypeText(file, m.Type()),
			Readonly: ast.HasSyntacticModifier(m, ast.ModifierFlagsReadonly),
			Optional: m.QuestionToken() != nil,
		})
	}
	return fields
}

func (p *Program) registerService(file *ast.SourceFile, node *ast.Node) {
	name := node.Name().Text()
	svc := &ServiceDecl{Name: name, Key: name, Node: node}
	for _, m := range node.Members() {
		switch m.Kind {
		case ast.KindMethodDeclaration, ast.KindMethodSignature:
			if name, ok := staticPropertyName(m.Name()); ok {
				svc.Methods = append(svc.Methods, extractMethodSig(file, m, name))
			}
		case ast.KindPropertyDeclaration:
			pd := m.AsPropertyDeclaration()
			if key, _ := staticPropertyName(pd.Name()); key == "key" && pd.Initializer != nil {
				svc.Key = strings.Trim(SourceSlice(file, pd.Initializer), `"'`)
			}
		}
	}
	p.Services = append(p.Services, svc)
	p.ServiceByName[name] = svc
}

func extractMethodSig(file *ast.SourceFile, m *ast.Node, name string) MethodSig {
	sig := MethodSig{Name: name}
	sig.Params = ExtractParams(file, m.Parameters())
	if m.Type() != nil {
		sig.ReturnText = CleanTypeText(file, m.Type())
		sig.SuccessTy, sig.ErrorTy = splitEffectTypeText(file, m.Type())
		sig.CanFail = sig.ErrorTy != "" && sig.ErrorTy != "never"
	} else {
		sig.SuccessTy = "unknown"
	}
	return sig
}

func (p *Program) collectFunctionDecl(file *ast.SourceFile, node *ast.Node) {
	if node.Name() == nil {
		return
	}
	name := node.Name().Text()
	if IsMarkedEffect(node) {
		fn := p.makeEffectFn(file, name, node, IsExported(node))
		p.EffectFns = append(p.EffectFns, fn)
		p.EffectFnByName[name] = fn
		p.EffectFnByNode[node] = fn
		return
	}
	pf := &PlainFn{
		Name:       name,
		Node:       node,
		Params:     ExtractParams(file, node.Parameters()),
		ReturnType: CleanTypeText(file, node.Type()),
		Exported:   IsExported(node),
		PureCPU:    isPureCPUFunction(node),
	}
	p.PlainFns = append(p.PlainFns, pf)
	p.PlainFnByName[name] = pf
}

func (p *Program) makeEffectFn(file *ast.SourceFile, name string, node *ast.Node, exported bool) *EffectFn {
	succ, errTy := splitEffectTypeText(file, node.Type())
	fn := &EffectFn{
		Name:      name,
		Node:      node,
		Params:    ExtractParams(file, node.Parameters()),
		SuccessTy: succ,
		ErrorTy:   errTy,
		Exported:  exported,
	}
	if errTy != "" && errTy != "never" {
		fn.CanFail = true
	}
	return fn
}

func (p *Program) collectVariableStmt(file *ast.SourceFile, stmt *ast.Node) {
	declList := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	kept := false
	for _, decl := range declList.Declarations.Nodes {
		vd := decl.AsVariableDeclaration()
		if vd.Name() == nil || vd.Name().Kind != ast.KindIdentifier || vd.Initializer == nil {
			kept = true
			continue
		}
		name := vd.Name().Text()
		init := ast.SkipParentheses(vd.Initializer)
		if IsMarkedEffect(init) && !IsEffectBlock(init) {
			fn := p.makeEffectFn(file, name, init, IsExported(stmt))
			p.EffectFns = append(p.EffectFns, fn)
			p.EffectFnByName[name] = fn
			p.EffectFnByNode[init] = fn
			continue
		}
		if p.tryCollectLayerDecl(name, init) {
			continue
		}
		kept = true
	}
	if kept {
		p.TopLevelStmts = append(p.TopLevelStmts, stmt)
	}
}

func (p *Program) tryCollectLayerDecl(varName string, expr *ast.Node) bool {
	if !ast.IsCallExpression(expr) {
		return false
	}
	q := QualifiedCallee(expr.Expression())
	switch q {
	case "Layer.succeed":
		if len(expr.Arguments()) == 2 && expr.Arguments()[0].Kind == ast.KindIdentifier {
			svc := expr.Arguments()[0].Text()
			p.ServiceImpls[svc] = &ServiceImpl{
				ServiceName: svc,
				ImplExpr:    expr.Arguments()[1],
				LayerName:   varName,
			}
			p.LayerAliases[varName] = []string{svc}
			return true
		}
	case "Layer.effect", "Layer.scoped":
		p.collectEffectfulLayer(varName, q, expr)
	case "Layer.merge", "Layer.mergeAll", "Layer.provide":
		var svcs []string
		for _, arg := range expr.Arguments() {
			if arg.Kind == ast.KindIdentifier {
				svcs = append(svcs, p.LayerAliases[arg.Text()]...)
			}
		}
		if len(svcs) > 0 {
			p.LayerAliases[varName] = svcs
			return true
		}
	}
	return false
}
