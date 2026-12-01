package vibelang

import (
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// VIP-83: `brand` declarations, `is` narrowing, and program-global brands.
var (
	// EK8301: `x is Name` on a nominal brand (no runtime predicate). {0} is the brand name.
	EK8301 = message(8301, errorCategory, "Nominal brand `{0}` has no runtime predicate and cannot be narrowed with `is`. Construct explicitly with `{0}(x)`.")
	// EK8302: `export default brand Name = ...` (reported in parser/vibelang_default_error_export.go).
	EK8302 = message(parser.VibeLangDefaultBrandExportCode, errorCategory, parser.VibeLangDefaultBrandExportMessage)
	// EK8303: incomplete or generic `brand` declaration (reported in parser/vibelang_brand.go).
	EK8303 = message(parser.VibeLangBrandHeaderCode, errorCategory, parser.VibeLangBrandIncompleteMessage)
	// EK8304: `where` predicate contains `try`, `await`, or `throw`. {0} is the forbidden construct.
	EK8304 = message(8304, errorCategory, "A `brand` `where` predicate must be synchronous and pure; `{0}` is not allowed here.")
	// EK8305: two `global brand` declarations in one program claim the same bare name. {0} is the brand name.
	EK8305 = message(8305, errorCategory, "Duplicate `global brand` `{0}`: another module in this program already declares a global brand with that name.")
	// EK8306: composed `brand Name = A & B` where operands are not brands over a common base. {0} is the brand name.
	EK8306 = message(8306, errorCategory, "Composed brand `{0}` requires brands over a common base type.")
)

func init() {
	fileChecks = append(fileChecks, checkBrands)
}

type globalBrandEntry struct {
	name string
	file *ast.SourceFile
	stmt *ast.Node
	decl *ast.Node
}

type globalBrandIndex struct {
	byName     map[string][]globalBrandEntry
	programLen int
}

var (
	globalBrandMu    sync.Mutex
	globalBrandCache = map[*checker.Checker]*globalBrandIndex{}
)

func globalBrandsOf(c *checker.Checker) *globalBrandIndex {
	program := c.Program()
	if program == nil {
		return &globalBrandIndex{byName: map[string][]globalBrandEntry{}}
	}
	files := program.SourceFiles()
	globalBrandMu.Lock()
	cached := globalBrandCache[c]
	if cached != nil && cached.programLen == len(files) {
		globalBrandMu.Unlock()
		return cached
	}
	globalBrandMu.Unlock()

	idx := &globalBrandIndex{
		byName:     map[string][]globalBrandEntry{},
		programLen: len(files),
	}
	for _, sf := range files {
		if !isVibeLangFile(sf) {
			continue
		}
		for _, stmt := range sf.Statements.Nodes {
			if !parser.IsGlobalBrandDeclaration(sf, stmt) {
				continue
			}
			decl := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
			if decl.Name() == nil || !ast.IsIdentifier(decl.Name()) {
				continue
			}
			name := decl.Name().Text()
			idx.byName[name] = append(idx.byName[name], globalBrandEntry{
				name: name,
				file: sf,
				stmt: stmt,
				decl: decl,
			})
		}
	}

	globalBrandMu.Lock()
	globalBrandCache[c] = idx
	globalBrandMu.Unlock()
	return idx
}

// resolveGlobalBrand resolves a `global brand Name = ...` declared in any
// VibeLang module of the program when no local scope shadows it (VIP-83).
func resolveGlobalBrand(c *checker.Checker, location *ast.Node, name string, meaning ast.SymbolFlags) *ast.Symbol {
	file := ast.GetSourceFileOfNode(location)
	if !isVibeLangFile(file) {
		return nil
	}
	// Core JS/TS globals keep their bare names per VIP-14.
	if meaning&ast.SymbolFlagsType != 0 && meaning&ast.SymbolFlagsVariable == 0 && c.GlobalSymbol(name, ast.SymbolFlagsType) != nil {
		return nil
	}
	entries := globalBrandsOf(c).byName[name]
	if len(entries) == 0 {
		return nil
	}
	owner := entries[0]
	if owner.file == file {
		return nil
	}
	modSym := owner.file.Symbol
	if modSym == nil {
		return nil
	}
	exported := c.TryGetMemberInModuleExports(name, modSym)
	if exported != nil && hasMeaning(c, exported, meaning) {
		return exported
	}
	return nil
}

// checkBrands validates VIP-83 rules on every `brand` declaration and every
// `$is(Brand, x)` narrowing expression in file.
func checkBrands(c *checker.Checker, file *ast.SourceFile) {
	if !isVibeLangFile(file) {
		return
	}
	// 1. Check duplicate global brands (EK8305).
	idx := globalBrandsOf(c)
	for _, stmt := range file.Statements.Nodes {
		if !parser.IsGlobalBrandDeclaration(file, stmt) {
			continue
		}
		decl := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
		if decl.Name() == nil || !ast.IsIdentifier(decl.Name()) {
			continue
		}
		if entries := idx.byName[decl.Name().Text()]; len(entries) > 1 {
			report(c, decl.Name(), EK8305, decl.Name().Text())
		}
	}

	// 2. Walk AST for brand declarations and `$is(matcher, subject)` calls.
	var visit ast.Visitor
	visit = func(node *ast.Node) bool {
		if node == nil {
			return false
		}
		if parser.IsBrandCall(node) {
			kind := parser.BrandCallKind(node)
			if kind == "$brandRefined" && len(node.Arguments()) > 0 {
				checkBrandPredicatePurity(c, node.Arguments()[0])
			}
			if kind == "$brandAll" {
				checkComposedBrandArgs(c, node)
			}
		}
		if node.Kind == ast.KindCallExpression {
			callee := node.Expression()
			if ast.IsIdentifier(callee) && callee.Text() == "$is" && callee.Flags&ast.NodeFlagsVibeLangIntrinsic != 0 && len(node.Arguments()) >= 2 {
				matcher := node.Arguments()[0]
				if isNominalBrandExpr(c, matcher) {
					name := matcher.Text()
					if !ast.IsIdentifier(matcher) {
						name = "brand"
					}
					report(c, matcher, EK8301, name)
				}
			}
		}
		node.ForEachChild(visit)
		return false
	}
	file.ForEachChild(visit)
}

func checkBrandPredicatePurity(c *checker.Checker, pred *ast.Node) {
	var walk ast.Visitor
	walk = func(node *ast.Node) bool {
		if node == nil {
			return false
		}
		switch node.Kind {
		case ast.KindAwaitExpression:
			report(c, node, EK8304, "await")
		case ast.KindThrowStatement:
			report(c, node, EK8304, "throw")
		case ast.KindCallExpression:
			if callee := node.Expression(); ast.IsIdentifier(callee) && callee.Flags&ast.NodeFlagsVibeLangIntrinsic != 0 {
				switch callee.Text() {
				case "$throw":
					report(c, node, EK8304, "throw")
				case "$try", "$run":
					report(c, node, EK8304, "try")
				}
			}
		case ast.KindYieldExpression:
			if node.Flags&ast.NodeFlagsVibeLang != 0 {
				report(c, node, EK8304, "try")
			}
		}
		node.ForEachChild(walk)
		return false
	}
	walk(pred)
}

func isNominalBrandExpr(c *checker.Checker, matcher *ast.Node) bool {
	if matcher == nil {
		return false
	}
	t := c.GetTypeAtLocation(matcher)
	if t == nil {
		return false
	}
	return c.GetPropertyOfType(t, "_vibeNominalBrand") != nil
}

func checkComposedBrandArgs(c *checker.Checker, call *ast.Node) {
	args := call.Arguments()
	if len(args) < 2 {
		return
	}
	for _, arg := range args {
		t := c.GetTypeAtLocation(arg)
		if t == nil || c.GetPropertyOfType(t, "brand") == nil {
			brandName := "brand"
			if call.Parent != nil && ast.IsVariableDeclaration(call.Parent) && call.Parent.Name() != nil && ast.IsIdentifier(call.Parent.Name()) {
				brandName = call.Parent.Name().Text()
			}
			report(c, arg, EK8306, brandName)
		}
	}
}
