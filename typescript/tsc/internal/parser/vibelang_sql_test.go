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

func parseAndPrintVip80(t *testing.T, src string) (*ast.SourceFile, string) {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute("/vip80.vibe"),
		PathKey:  tspath.PathKey("/vip80.vibe"),
	}, src, core.ScriptKindTS)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return file, p.EmitSourceFile(file)
}

func TestVibeLangSchemaDatabaseLowering(t *testing.T) {
	src := `
export schema Note {
  readonly id: string
  readonly authorId: string
  readonly title: string
}
export schema User {
  readonly id: string
  readonly name: string
}
export schema database AppDb (dialect: "postgres", naming: "snake_case") {
  table notes: Note {
    primary key (id)
    foreign key (authorId) references users(id)
  }
  table users: User {
    primary key (id)
  }
}
`
	file, out := parseAndPrintVip80(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	wantSubstrings := []string{
		`dialect: "postgres"`,
		`naming: "snake_case"`,
		`notes: Note`,
		`users: User`,
		`primaryKey: ["id"`,
		`refTable: "users"`,
		`Object.assign`,
		`SqlClient.SqlClient.use`,
		`Option.fromUndefinedOr`,
		`Cause.NoSuchElementError`,
		`export type AppDb = typeof AppDb`,
	}
	compact := strings.Join(strings.Fields(out), " ")
	for _, want := range wantSubstrings {
		if !strings.Contains(compact, want) {
			t.Errorf("expected output to contain %q\ngot:\n%s", want, out)
		}
	}
}

func TestVibeLangSchemaDatabaseContextualWordsUnaffected(t *testing.T) {
	src := `
const database = "main"
const table = 1
const primary = true
const foreign = false
const key = "k"
const references = [1, 2]
schema database {
  readonly name: string
}
export const ok = [database, table, primary, foreign, key, references]
`
	file, out := parseAndPrintVip80(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics for contextual words: %v\noutput:\n%s", file.Diagnostics(), out)
	}
}

func TestVibeLangSchemaDatabaseParserDiagnostics(t *testing.T) {
	cases := []struct {
		name     string
		src      string
		wantCode int32
	}{
		{
			name:     "unsupported dialect",
			src:      `schema database BadDb (dialect: "oracle") { table t: T }`,
			wantCode: 8008,
		},
		{
			name:     "missing options",
			src:      `schema database BadDb { table t: T }`,
			wantCode: 8001,
		},
		{
			name:     "unsupported naming",
			src:      `schema database BadDb (dialect: "sqlite", naming: "kebab") { table t: T }`,
			wantCode: 8001,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			file, _ := parseAndPrintVip80(t, tc.src)
			found := false
			for _, d := range file.Diagnostics() {
				if d.Code() == tc.wantCode {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("expected diagnostic code %d, got: %v", tc.wantCode, file.Diagnostics())
			}
		})
	}
}
