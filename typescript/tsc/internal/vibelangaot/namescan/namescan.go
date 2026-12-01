// Package namescan reads the AOT compiler's Go sources and lists every
// VibeLang name a backend or the analyzer matches by spelling. Tests use it
// as a source of intrinsic names independent of the list the shadow check
// keeps, so a name an emitter matches but the list omits is still tested.
package namescan

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
)

// MatchedNames parses the non-test Go files in dirs and returns each
// identifier-like string a callee name is compared against, mapped to the
// position of the first comparison: arguments to IsNamedCall, `name == "…"`
// and `q == "…"` comparisons (without a dot), and the cases of
// isEffectBuiltinName.
func MatchedNames(dirs ...string) (map[string]string, error) {
	fset := token.NewFileSet()
	matched := map[string]string{}
	for _, dir := range dirs {
		files, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil {
			return nil, err
		}
		for _, path := range files {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				return nil, err
			}
			collect(f, fset, matched)
		}
	}
	return matched, nil
}

func collect(f *ast.File, fset *token.FileSet, matched map[string]string) {
	add := func(lit ast.Expr) {
		b, ok := lit.(*ast.BasicLit)
		if !ok || b.Kind != token.STRING {
			return
		}
		s, err := strconv.Unquote(b.Value)
		if err != nil || s == "" || s[0] == '$' || strings.Contains(s, ".") {
			return
		}
		if _, seen := matched[s]; !seen {
			matched[s] = fset.Position(b.Pos()).String()
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			if id, ok := n.Fun.(*ast.SelectorExpr); ok && id.Sel.Name == "IsNamedCall" && len(n.Args) == 2 {
				add(n.Args[1])
			}
		case *ast.BinaryExpr:
			if id, ok := n.X.(*ast.Ident); ok && (id.Name == "name" || id.Name == "q") && n.Op == token.EQL {
				add(n.Y)
			}
		case *ast.FuncDecl:
			if n.Name.Name == "isEffectBuiltinName" {
				ast.Inspect(n.Body, func(c ast.Node) bool {
					if cc, ok := c.(*ast.CaseClause); ok {
						for _, e := range cc.List {
							add(e)
						}
					}
					return true
				})
			}
		}
		return true
	})
}
