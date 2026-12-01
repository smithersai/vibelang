package parser_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func parseAndPrintVip78(t *testing.T, src string) (*ast.SourceFile, string) {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute("/vip78.vibe"),
		PathKey:  tspath.PathKey("/vip78.vibe"),
	}, src, core.ScriptKindTS)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return file, p.EmitSourceFile(file)
}

func apiDiagCodes(file *ast.SourceFile) []string {
	var codes []string
	for _, d := range file.Diagnostics() {
		codes = append(codes, fmt.Sprintf("%s%d", d.Source(), d.Code()))
	}
	return codes
}

func TestVibeLangApiLowering(t *testing.T) {
	src := `
export api NotesApi {
  base "/api"

  GET    "/notes"      as list   (query: { q?: string; limit?: int }) -> ReadonlyArray<Note>
  GET    "/notes/:id"  as get    (path: { id: NoteId })               -> Note @ 200 ! NoteNotFound @ 404
  PUT    "/notes/:id"  as save   (path: { id: NoteId }, body: Note)   -> Note ! NoteNotFound @ 404 | NoteSaveError @ 422
  DELETE "/notes/:id"  as remove (path: { id: NoteId })               -> void @ 204 ! NoteNotFound @ 404
  POST   "/notes"      as create (body: Note, headers: { "x-req": string }) -> void @ 201

  group health {
    GET "/health-check" -> { ok: boolean }
    GET "/items/:itemId" as getItem -> { id: string }
  }
}
`
	file, out := parseAndPrintVip78(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v\noutput:\n%s", apiDiagCodes(file), out)
	}
	compact := strings.Join(strings.Fields(out), " ")
	wants := []string{
		`export const NotesApi = HttpApi.make("NotesApi").add(`,
		`HttpApiGroup.make("NotesApi").add(`,
		`HttpApiEndpoint.get("list", "/notes",`,
		`HttpApiEndpoint.get("get", "/notes/:id",`,
		`HttpApiSchema.status(200)(Note)`,
		`HttpApiSchema.status(404)(NoteNotFound)`,
		`HttpApiEndpoint.put("save", "/notes/:id",`,
		`error: [HttpApiSchema.status(404)(NoteNotFound), HttpApiSchema.status(422)(NoteSaveError)]`,
		`HttpApiEndpoint.delete("remove", "/notes/:id",`,
		`success: HttpApiSchema.NoContent`,
		`HttpApiEndpoint.post("create", "/notes",`,
		`success: HttpApiSchema.Empty(201)`,
		`HttpApiGroup.make("health").add(`,
		`HttpApiEndpoint.get("getHealthCheck", "/health-check",`,
		`HttpApiEndpoint.get("getItem", "/items/:itemId",`,
		`params: Schema.Struct({ itemId: Schema.String })`,
		`.prefix("/api")`,
	}
	for _, want := range wants {
		if !strings.Contains(compact, strings.Join(strings.Fields(want), " ")) {
			t.Errorf("expected lowered output to contain %q\ngot:\n%s", want, out)
		}
	}
}

func TestVibeLangApiIdentifierRemainsOrdinary(t *testing.T) {
	src := `
const api = { get: () => 1 }
export const x = api.get()
const base = "/api"
const group = "users"
const GET = 42
function take(api: number) { return api + GET }
const a = api as unknown
const b = api
NotesApi
`
	file, out := parseAndPrintVip78(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v\noutput:\n%s", apiDiagCodes(file), out)
	}
	if strings.Contains(out, "HttpApi") {
		t.Fatalf("ordinary identifier `api` should not lower to HttpApi:\n%s", out)
	}
}

var apiDiagnosticTestCases = []struct {
	name string
	src  string
	want string
}{
	{"EK7801_missing_leading_slash", `api A { GET "notes" as list -> string }`, "EK7801"},
	{"EK7801_malformed_param", `api A { GET "/notes/:123" as bad -> string }`, "EK7801"},
	{"EK7801_duplicate_route_param", `api A { GET "/a/:id/b/:id" as bad -> string }`, "EK7801"},
	{"EK7801_bad_base", `api A { base "api"; GET "/x" -> string }`, "EK7801"},
	{"EK7802_path_param_mismatch", `api A { GET "/notes/:id" as get (path: { noteId: string }) -> string }`, "EK7802"},
	{"EK7802_optional_path_param", `api A { GET "/notes/:id" as get (path: { id?: string }) -> string }`, "EK7802"},
	{"EK7802_extra_path_on_static_route", `api A { GET "/notes" as list (path: { id: string }) -> string }`, "EK7802"},
	{"EK7803_duplicate_endpoint_name", `api A { GET "/a" as dup -> string; POST "/b" as dup -> string }`, "EK7803"},
	{"EK7803_duplicate_normalized_route", `api A { GET "/notes/:id" as a -> string; GET "/notes/:noteId" as b -> string }`, "EK7803"},
	{"EK7803_ambiguous_unnamed_routes", `api A { GET "/notes" -> string; GET "/notes/:id" -> string }`, "EK7803"},
	{"EK7804_get_with_body", `api A { GET "/notes" as list (body: { x: string }) -> string }`, "EK7804"},
	{"EK7804_head_with_body", `api A { HEAD "/notes" as check (body: { x: string }) -> void }`, "EK7804"},
	{"EK7805_success_status_out_of_range", `api A { GET "/notes" as list -> string @ 999 }`, "EK7805"},
	{"EK7805_error_status_below_400", `api A { GET "/notes" as list -> string ! Err @ 200 }`, "EK7805"},
	{"EK7806_non_schema_type", `api A { GET "/notes" as list -> () => void }`, "EK7806"},
	{"EK7807_ambient_declare_api", `declare api NotesApi { GET "/notes" as list -> string }`, "EK7807"},
}

func TestVibeLangApiDiagnostics(t *testing.T) {
	for _, tc := range apiDiagnosticTestCases {
		t.Run(tc.name, func(t *testing.T) {
			file, _ := parseAndPrintVip78(t, tc.src)
			codes := apiDiagCodes(file)
			found := false
			for _, c := range codes {
				if c == tc.want {
					found = true
				}
			}
			if !found {
				t.Errorf("expected diagnostic %s, got %v", tc.want, codes)
			}
		})
	}
}
