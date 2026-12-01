package vibelang

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
)

func TestBrandDeclarations(t *testing.T) {
	packages := map[string]string{
		"effect":           "packages/runtime/node_modules/effect",
		"vibelang-runtime": "packages/runtime",
	}
	opts := `{"target":"ES2022","module":"NodeNext","strict":true,"skipLibCheck":true,"types":[],"declaration":true}`
	source := `
export brand UserId = string
export brand Bytes4 = Uint8Array where (b) => b.length === 4 || "expected 4 bytes"
export brand Selector = Bytes4
export brand Uint8 = bigint where (n) => n >= 0n && n <= 255n || "expected 0..255"
export brand Positive = number where (n) => n > 0
export brand Small = number where (n) => n < 100
export brand SmallPositive = Positive & Small

const id: UserId = UserId("u_42")
const rawStr: string = id

export effect function makeSelector(raw: Uint8Array): Selector!Brand.BrandError {
  const b4 = try Bytes4(raw)
  const sel: Selector = Selector(b4)
  const widened: Bytes4 = sel
  return Selector(widened)
}

export function checkNarrowing(x: unknown): number {
  if (x is Positive) {
    const p: Positive = x
    return p + 1
  }
  return 0
}

export effect function checkComposed(n: number): SmallPositive!Brand.BrandError {
  return try SmallPositive(n)
}
`
	program, file, _, _ := editorProgramAt(t, "main.vibe", opts, source, editorPackageJSON, packages)
	all := append(program.GetSyntacticDiagnostics(t.Context(), file), program.GetSemanticDiagnostics(t.Context(), file)...)
	for _, d := range all {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("unexpected diagnostic %s%d: %s", d.Source(), d.Code(), d.MessageText())
		}
	}
}

func TestBrandDiagnostics(t *testing.T) {
	packages := map[string]string{
		"effect":           "packages/runtime/node_modules/effect",
		"vibelang-runtime": "packages/runtime",
	}
	opts := `{"target":"ES2022","module":"NodeNext","strict":true,"skipLibCheck":true,"types":[]}`
	cases := []struct {
		name   string
		source string
		want   int32
	}{
		{
			name:   "is-on-nominal-brand",
			source: "brand UserId = string\nexport function f(x: unknown) { return x is UserId }\n",
			want:   8301,
		},
		{
			name:   "export-default-brand",
			source: "export default brand UserId = string\n",
			want:   8302,
		},
		{
			name:   "generic-brand",
			source: "brand Box<T> = T\n",
			want:   8303,
		},
		{
			name:   "incomplete-brand",
			source: "brand Missing\n",
			want:   8303,
		},
		{
			name:   "impure-where-throw",
			source: "brand Bad = number where (n) => { throw new Error(\"no\") }\n",
			want:   8304,
		},
		{
			name:   "nominal-type-mismatch",
			source: "brand A = string\nbrand B = string\nexport const x: A = B(\"hi\")\n",
			want:   2322,
		},
		{
			name:   "subtype-forbids-raw-base",
			source: "brand Bytes4 = Uint8Array where (b) => b.length === 4\nbrand Selector = Bytes4\nexport const bad = Selector(new Uint8Array(3))\n",
			want:   2345,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			program, file, _, _ := editorProgramAt(t, "main.vibe", opts, tc.source, editorPackageJSON, packages)
			all := append(program.GetSyntacticDiagnostics(t.Context(), file), program.GetSemanticDiagnostics(t.Context(), file)...)
			found := false
			for _, d := range all {
				if d.Code() == tc.want {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("expected diagnostic %d, got: %v", tc.want, all)
			}
		})
	}
}

func compileMultiFileVibe(t testing.TB, files map[string]string) (*compiler.Program, map[string]*ast.SourceFile) {
	t.Helper()
	dir := t.TempDir()
	root, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "node_modules"), 0755); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{
		"effect":           "packages/runtime/node_modules/effect",
		"vibelang-runtime": "packages/runtime",
	} {
		if err := os.Symlink(filepath.Join(root, target), filepath.Join(dir, "node_modules", name)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(editorPackageJSON), 0600); err != nil {
		t.Fatal(err)
	}
	fileNames := make([]string, 0, len(files))
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		fileNames = append(fileNames, `"`+name+`"`)
	}
	tsconfig := `{"compilerOptions":{"target":"ES2022","module":"NodeNext","strict":true,"skipLibCheck":true,"types":[]},"include":["*.vibe"]}`
	if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0600); err != nil {
		t.Fatal(err)
	}
	fs := bundled.WrapFS(osvfs.FS())
	parsed, diags := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "tsconfig.json"))), &core.CompilerOptions{}, nil, fs, nil)
	if len(diags) > 0 || len(parsed.Errors) > 0 {
		t.Fatalf("tsconfig diagnostics: %v %v", diags, parsed.Errors)
	}
	program := compiler.NewProgram(compiler.ProgramOptions{Config: parsed, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)})
	out := map[string]*ast.SourceFile{}
	for name := range files {
		sf := program.GetSourceFile(tspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, name))))
		if sf == nil {
			t.Fatalf("missing source file %s", name)
		}
		out[name] = sf
	}
	return program, out
}

func TestGlobalBrandAcrossModules(t *testing.T) {
	program, files := compileMultiFileVibe(t, map[string]string{
		"atoms.vibe": `
export global brand EthAddress = Uint8Array where (b) => b.length === 20 || "expected 20 bytes"
`,
		"consumer.vibe": `
export effect function check(raw: Uint8Array): EthAddress!Brand.BrandError {
  return try EthAddress(raw)
}
export function narrow(x: unknown): number {
  if (x is EthAddress) {
    const a: EthAddress = x
    return a.byteLength
  }
  return 0
}
`,
	})
	consumer := files["consumer.vibe"]
	all := append(program.GetSyntacticDiagnostics(t.Context(), consumer), program.GetSemanticDiagnostics(t.Context(), consumer)...)
	for _, d := range all {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("unexpected diagnostic in consumer.vibe %s%d: %s", d.Source(), d.Code(), d.MessageText())
		}
	}
}

func TestGlobalBrandDuplicateDiagnostic(t *testing.T) {
	program, files := compileMultiFileVibe(t, map[string]string{
		"a.vibe": "export global brand DupBrand = string\n",
		"b.vibe": "export global brand DupBrand = string\n",
	})
	all := program.GetSemanticDiagnostics(t.Context(), files["a.vibe"])
	found := false
	for _, d := range all {
		if d.Code() == 8305 {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected EK8305 duplicate global brand diagnostic, got: %v", all)
	}
}
