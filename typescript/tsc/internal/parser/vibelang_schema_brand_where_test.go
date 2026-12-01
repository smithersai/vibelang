package parser_test

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func parseAndPrintVip77(t *testing.T, src string) (*ast.SourceFile, string) {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute("/vip77.vibe"),
		PathKey:  tspath.PathKey("/vip77.vibe"),
	}, src, core.ScriptKindTS)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return file, p.EmitSourceFile(file)
}

func TestVibeLangSchemaBrandAndWhereLowering(t *testing.T) {
	src := `
export schema NoteId = brand string
export schema CustomId = brand "app/CustomId" string
export schema Port = int where 1..65535
export schema Ratio = number where 0..<1
export schema Delta = number where -10..10
export schema HalfFloat = number where 0.5..10
export schema FloatUpper = number where 0..1.5
export schema FloatBoth = number where -10.5..10.5
export schema Email = brand string where /^[^@\s]+@[^@\s]+\.[^@\s]+$/
export schema Slug = string where /^[a-z0-9-]+$/ && (s) => s.length <= 64
export schema User {
  readonly id: brand string
  readonly age: int where 0..150
  readonly bio?: string where (s) => s.length <= 500
}
`
	file, out := parseAndPrintVip77(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	wantSubstrings := []string{
		`Schema.String.pipe(Schema.brand("NoteId"))`,
		`Schema.String.pipe(Schema.brand("app/CustomId"))`,
		`Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 65535 })))`,
		`Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1, exclusiveMaximum: true })))`,
		`Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: -10, maximum: 10 })))`,
		`Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: 0.5, maximum: 10 })))`,
		`Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1.5 })))`,
		`Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: -10.5, maximum: 10.5 })))`,
		`Schema.String.pipe(Schema.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)), Schema.brand("Email"))`,
		`Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9-]+$/)), Schema.check(Schema.makeFilter((s) => s.length <= 64)))`,
		`Schema.brand("User.id")`,
		`Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 150 })))`,
		`Schema.optional(Schema.String.pipe(Schema.check(Schema.makeFilter((s) => s.length <= 500))))`,
	}
	compact := strings.Join(strings.Fields(out), " ")
	for _, want := range wantSubstrings {
		if !strings.Contains(compact, strings.Join(strings.Fields(want), " ")) {
			t.Errorf("expected output to contain %q\ngot:\n%s", want, out)
		}
	}
}

func TestVibeLangSchemaBrandWhereIdentifiersUnaffected(t *testing.T) {
	src := `
const brand = "acme"
const where = 42
const int = 7
type Alias = { brand: string; where: number; int: number }
type BrandList = brand[]
type BrandGen = brand<string>
type BrandIdx = brand["k"]
type BrandUnion = brand | undefined
type BrandBoth = brand & {}
interface Plain { brand: string; where: number; int: number; tag: brand | null }
function pick(a: brand | undefined, b: brand & {}): brand | null { return a ?? b }
export schema brand { readonly brand: string; readonly where: number; readonly int: number }
export schema AliasToBrand = brand
export schema ListOfBrand = brand[]
export schema BrandOrNumber = brand | number
export schema Holder { readonly value: brand | number; readonly both: brand & Extra }
export function compute(brand: string, where: number, int: number) {
  return { brand, where, int }
}
`
	file, out := parseAndPrintVip77(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("ordinary brand/where/int identifiers produced diagnostics: %v\n%s", file.Diagnostics(), out)
	}
	if strings.Contains(out, `Schema.brand(`) {
		t.Fatalf("bare `schema AliasToBrand = brand` / `brand[]` should not trigger VIP-77 brand lowering:\n%s", out)
	}
}

func TestVibeLangSchemaBrandWhereParserDiagnostics(t *testing.T) {
	cases := []struct {
		name string
		src  string
		code int32
	}{
		{"brand-on-type-alias", `export type Bad = brand string`, 7701},
		{"where-on-type-alias", `export type Bad = number where 1..10`, 7701},
		{"brand-on-interface-field", `export interface Bad { readonly id: brand string }`, 7701},
		{"where-on-interface-field", `export interface Bad { readonly age: number where 0..150 }`, 7701},
		{"inverted-range", `export schema Bad = int where 10..5`, 7702},
		{"empty-half-open", `export schema Bad = int where 5..<5`, 7702},
		{"range-on-string", `export schema Bad = string where 1..10`, 7702},
		{"regex-on-int", `export schema Bad = int where /^[0-9]+$/`, 7703},
		{"regex-on-number", `export schema Bad = number where /^[0-9]+$/`, 7703},
		{"duplicate-brand", `export schema Bad = brand brand string`, 7706},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			file, _ := parseAndPrintVip77(t, tc.src)
			found := false
			for _, d := range file.Diagnostics() {
				if d.Code() == tc.code {
					found = true
				}
			}
			if !found {
				t.Fatalf("expected EK%d for %q, got %v", tc.code, tc.src, file.Diagnostics())
			}
		})
	}
}

// A user type named `brand` stays a type reference when a union or
// intersection operator follows it.
func TestVibeLangSchemaBrandBeforeUnionOrIntersection(t *testing.T) {
	src := `
type brand = string
interface Tagged { tag: string }
type T = brand | null
type U = brand & Tagged
interface I { b: brand & Tagged; c: brand | undefined }
export schema Holder { readonly b: brand | null }
`
	file, out := parseAndPrintVip77(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("`brand |` / `brand &` type references produced diagnostics: %v\n%s", file.Diagnostics(), out)
	}
	if strings.Contains(out, `Schema.brand(`) {
		t.Fatalf("`brand | null` must not lower to a brand modifier:\n%s", out)
	}
	if !strings.Contains(out, "type T = brand | null") || !strings.Contains(out, "brand & Tagged") {
		t.Fatalf("type references to `brand` were dropped:\n%s", out)
	}
}
