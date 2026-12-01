package aotcheck

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// TestShadowedRestoreAndRunnerNamesAreReported checks names the backends
// match by spelling beyond the first list: `restore` compiled a call to the
// user's effect function as an interruption mask, and `race` skipped the
// failure marking of a tried call.
func TestShadowedRestoreAndRunnerNamesAreReported(t *testing.T) {
	for _, name := range []string{"restore", "race", "any", "retry", "exit", "log", "runSyncExit", "runPromiseExit"} {
		t.Run(name, func(t *testing.T) {
			src := "effect function " + name + "(n: number): number { return n + 1 }\neffect function main(): number {\n  return try " + name + "(4)\n}\nconsole.log(await runPromise(main()))\n"
			wantCode(t, check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"), CodeShadowedIntrinsic, "/app/main.vibe:1:")
		})
	}
}

// TestAliasedEffectImportShadows checks that an import from an effect
// module binds the intrinsic only when it imports that very export: an
// alias such as `increment as succeed` is a different function.
func TestAliasedEffectImportShadows(t *testing.T) {
	for name, imp := range map[string]string{
		"alias-number":   `import { increment as succeed } from "effect/Number"`,
		"alias-function": `import { identity as succeed } from "effect/Function"`,
		"other-module":   `import { succeed } from "effect/Option"`,
		"namespace":      `import * as succeed from "effect/Number"`,
	} {
		t.Run(name, func(t *testing.T) {
			src := imp + "\neffect function main(): number {\n  return succeed(4)\n}\nconsole.log(await runPromise(main()))\n"
			wantCode(t, check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"), CodeShadowedIntrinsic, "/app/main.vibe:1:")
		})
	}
	for name, imp := range map[string]string{
		"effect-namespace": `import { Effect } from "effect"`,
		"effect-module":    `import * as Effect from "effect/Effect"`,
		"effect-member":    `import { succeed } from "effect/Effect"`,
	} {
		t.Run(name, func(t *testing.T) {
			src := imp + "\neffect function main(): number {\n  return 4\n}\nconsole.log(await runPromise(main()))\nconst probe = succeed\n"
			if name != "effect-member" {
				src = imp + "\neffect function main(): number {\n  return try Effect.succeed(4)\n}\nconsole.log(await runPromise(main()))\n"
			}
			for _, d := range check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe") {
				if d.Code == CodeShadowedIntrinsic {
					t.Fatalf("unexpected %v", d)
				}
			}
		})
	}
}

// TestLoweredIntrinsicsCoverEveryMatchedName reads the AOT sources and
// checks that every name a backend or the analyzer matches by spelling,
// through IsNamedCall, a `name == "…"` comparison or isEffectBuiltinName, is
// in loweredIntrinsics, so a declaration with that name is reported.
func TestLoweredIntrinsicsCoverEveryMatchedName(t *testing.T) {
	fset := token.NewFileSet()
	matched := map[string]string{}
	for _, dir := range []string{"..", "../bunemit", "../nativeemit"} {
		files, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil {
			t.Fatal(err)
		}
		for _, path := range files {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			collectMatchedNames(f, fset, matched)
		}
	}
	if len(matched) < 20 {
		t.Fatalf("found only %d matched names; the scan no longer recognizes the matching code", len(matched))
	}
	// cFnName renames the C entry point; no VibeLang call is matched by it.
	delete(matched, "main")
	for name, where := range matched {
		if !loweredIntrinsics[name] {
			t.Errorf("%s matches %q by name, but loweredIntrinsics does not list it", where, name)
		}
	}
}

// collectMatchedNames records string literals that f compares a callee
// name against.
func collectMatchedNames(f *ast.File, fset *token.FileSet, matched map[string]string) {
	add := func(lit ast.Expr) {
		if b, ok := lit.(*ast.BasicLit); ok && b.Kind == token.STRING {
			if s, err := strconv.Unquote(b.Value); err == nil && s != "" && s[0] != '$' {
				matched[s] = fset.Position(b.Pos()).String()
			}
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			if id, ok := n.Fun.(*ast.SelectorExpr); ok && id.Sel.Name == "IsNamedCall" && len(n.Args) == 2 {
				add(n.Args[1])
			}
		case *ast.BinaryExpr:
			if id, ok := n.X.(*ast.Ident); ok && id.Name == "name" && n.Op == token.EQL {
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
