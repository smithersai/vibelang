package vibelangmapper

import "github.com/microsoft/TypeScript/tsc/internal/ast"

// FormDiagnostics resolves editor form choices on an existing, immutable AST.
// It builds no lowering plan, renders no virtual file, and reads no package
// metadata, so an open-file suggestion need not pay for a full projection.
func FormDiagnostics(file *ast.SourceFile) []Diagnostic {
	p := &projector{file: file, text: file.Text(), forms: newFormResolver(file), names: newNames(file, file.Text()), sources: map[*ast.Node]bool{}, services: map[string]*ast.Node{}}
	for _, statement := range file.Statements.Nodes {
		if isServiceClass(statement) {
			p.services[statement.Name().Text()] = statement
		}
	}
	var visit func(*ast.Node)
	visit = func(n *ast.Node) {
		if isErasedProofSyntax(n) {
			return
		}
		if ast.IsCallExpression(n) {
			if block := blockArgument(n); block != nil {
				p.choice(p.forms.Block(n), block)
			}
		}
		if awaitOperationHelper(n) != "" {
			p.retiredAwaitDiagnostic(n)
			return
		}
		n.ForEachChild(func(child *ast.Node) bool {
			visit(child)
			return false
		})
	}
	file.AsNode().ForEachChild(func(n *ast.Node) bool { visit(n); return false })
	return p.diagnostics
}
