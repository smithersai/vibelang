package analyzerplugin_test

import (
	"fmt"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/analyzerplugin"
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

// testDomainAnalyzer is a concrete reference analyzer proving the generalized seam:
//   - CheckFile performs cross-file type-aware call analysis (configured via options.forbidCall, e.g. "Date.now").
//   - RewriteDiagnostics rewrites raw TS2322 diagnostics into custom domain EK9002 diagnostics
//     using SpanMap when content-mapped.
type testDomainAnalyzer struct {
	name         string
	checkCalls   atomic.Int64
	rewriteCalls atomic.Int64
	sawSpanMap   atomic.Bool
}

func (a *testDomainAnalyzer) Name() string { return a.name }

func (a *testDomainAnalyzer) CheckFile(ctx analyzerplugin.Context, file *ast.SourceFile) []*ast.Diagnostic {
	a.checkCalls.Add(1)
	if ctx.SpanMap != nil {
		a.sawSpanMap.Store(true)
	}
	if file.IsDeclarationFile || ctx.Program.IsSourceFileDefaultLibrary(file.PathKey()) || ctx.Program.IsSourceFileFromExternalLibrary(file) {
		return nil
	}
	forbidCall, _ := ctx.AnalyzerOptions["forbidCall"].(string)
	if forbidCall == "" {
		return nil
	}
	targetObj, methodName, hasDot := strings.Cut(forbidCall, ".")
	if !hasDot || targetObj == "" || methodName == "" {
		return nil
	}

	var diags []*ast.Diagnostic
	var visit ast.Visitor
	visit = func(node *ast.Node) bool {
		if node == nil {
			return false
		}
		if node.Kind == ast.KindCallExpression {
			if matchesForbiddenCall(ctx.Checker, node, targetObj, methodName) {
				tokenPos := scanner.GetTokenPosOfNode(node, file, false)
				loc, _ := ctx.MapVirtualSpan(core.NewTextRange(tokenPos, node.End()))
				diags = append(diags, ast.NewExternalDiagnostic(
					file,
					loc,
					"EK",
					diagnostics.CategoryError,
					9001,
					fmt.Sprintf("forbidden call %q is not allowed in deterministic domain code", forbidCall),
				))
			}
		}
		node.ForEachChild(visit)
		return false
	}
	file.AsNode().ForEachChild(visit)
	return diags
}

func matchesForbiddenCall(c *checker.Checker, call *ast.Node, targetObj string, methodName string) bool {
	if c == nil || call == nil {
		return false
	}
	callee := call.Expression()
	if callee == nil {
		return false
	}
	ctorName := targetObj + "Constructor"

	// 1. Property access call: `Date.now()` or cross-file aliased `clock.now()` where `clock: DateConstructor`.
	if callee.Kind == ast.KindPropertyAccessExpression {
		prop := callee.AsPropertyAccessExpression()
		if prop.Name() != nil && prop.Name().Text() == methodName {
			if recvType := c.GetTypeAtLocation(prop.Expression); recvType != nil {
				if sym := recvType.Symbol(); sym != nil && (sym.Name() == ctorName || sym.Name() == targetObj) {
					return true
				}
				typeStr := c.TypeToString(recvType)
				if typeStr == ctorName || typeStr == targetObj {
					return true
				}
			}
		}
	}

	// 2. Direct call through a resolved signature (e.g. cross-file `export const getNow = Date.now; getNow()`).
	if sig := c.GetResolvedSignature(call); sig != nil {
		if decl := sig.Declaration(); decl != nil {
			if declName := decl.Name(); declName != nil && declName.Text() == methodName && decl.Parent != nil {
				if parentName := decl.Parent.Name(); parentName != nil {
					if parentName.Text() == ctorName || parentName.Text() == targetObj {
						return true
					}
				}
			}
		}
	}
	return false
}

func (a *testDomainAnalyzer) RewriteDiagnostics(ctx analyzerplugin.Context, file *ast.SourceFile, diags []*ast.Diagnostic) []*ast.Diagnostic {
	a.rewriteCalls.Add(1)
	if ctx.SpanMap != nil {
		a.sawSpanMap.Store(true)
	}
	if len(diags) == 0 {
		return diags
	}
	targetCode := diagnostics.Type_0_is_not_assignable_to_type_1.Code()
	out := make([]*ast.Diagnostic, 0, len(diags))
	for _, d := range diags {
		if d.Source() == "" && d.Code() == targetCode {
			origLoc, _ := ctx.MapVirtualSpan(d.Loc())
			out = append(out, ast.NewExternalDiagnostic(
				file,
				origLoc,
				"EK",
				diagnostics.CategoryError,
				9002,
				"domain type mismatch: "+d.String(),
			))
			continue
		}
		out = append(out, d)
	}
	return out
}

func buildProgramFromTSConfig(t *testing.T, files map[string]string, mapperProject contentmapper.Project, extraContentMappers []*contentmapper.Mapper) *compiler.Program {
	t.Helper()
	if !bundled.Embedded {
		t.Skip("bundled lib files are not embedded")
	}
	fs := vfstest.FromMap(files, tspath.CaseSensitive)
	fs = bundled.WrapFS(fs)

	parsed, errs := tsoptions.GetParsedCommandLineOfConfigFile(
		tspath.RootedFilePathFromNormalized("/project/tsconfig.json"),
		nil,
		nil,
		fs,
		nil,
	)
	assert.Equal(t, len(errs), 0)
	assert.Assert(t, parsed != nil)
	assert.Equal(t, len(parsed.Errors), 0)
	if len(extraContentMappers) > 0 {
		parsed.ParsedConfig.ContentMappers = extraContentMappers
	}

	return compiler.NewProgram(compiler.ProgramOptions{
		Config:         parsed,
		Host:           compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, mapperProject),
		SingleThreaded: core.TSTrue,
	})
}

type fakeMapperProject struct {
	transform func(fileName string, content string) (contentmapper.Result, error)
}

func (p fakeMapperProject) Refresh() error                                 { return nil }
func (p fakeMapperProject) Identities() ([]string, error)                  { return nil, nil }
func (p fakeMapperProject) Identity(*contentmapper.Mapper) (string, error) { return "fake", nil }
func (p fakeMapperProject) WatchedFiles() ([]tspath.RootedFilePath, error) { return nil, nil }
func (p fakeMapperProject) Diagnostics() []contentmapper.OptionDiagnostic  { return nil }
func (p fakeMapperProject) Close() error                                   { return nil }
func (p fakeMapperProject) Transform(_ *contentmapper.Mapper, req contentmapper.Request) (contentmapper.Result, error) {
	return p.transform(req.FileName.AsString(), req.Content)
}

func TestAnalyzerEndToEndFromTSConfig(t *testing.T) {
	analyzer := &testDomainAnalyzer{name: "test-domain"}
	analyzerplugin.Register(analyzer)
	t.Cleanup(func() { analyzerplugin.Unregister("test-domain") })

	program := buildProgramFromTSConfig(t, map[string]string{
		"/project/tsconfig.json": `{
			"compilerOptions": {
				"strict": true,
				"skipLibCheck": true,
				"module": "esnext",
				"moduleResolution": "bundler"
			},
			"analyzers": [
				{ "name": "test-domain", "options": { "forbidCall": "Date.now" } }
			],
			"files": ["clock.ts", "workflow.ts"]
		}`,
		"/project/clock.ts": `
export const clock: DateConstructor = Date;
export const getNow = Date.now;
export function safeNow(): number { return 42; }
`,
		"/project/workflow.ts": `
import { clock, getNow, safeNow } from "./clock";

export function run(): number {
	const a = Date.now();
	const b = clock.now();
	const c = getNow();
	const ok = safeNow();
	const bad: number = "not-a-number";
	return a + b + c + ok + bad;
}
`,
	}, nil, nil)

	workflowFile := program.GetSourceFile("/project/workflow.ts")
	assert.Assert(t, workflowFile != nil)

	diags := program.GetSemanticDiagnostics(t.Context(), workflowFile)

	var forbiddenCount, remappedCount, rawTS2322Count int
	for _, d := range diags {
		switch {
		case d.Source() == "EK" && d.Code() == 9001:
			forbiddenCount++
			assert.Assert(t, strings.Contains(d.MessageText(), `forbidden call "Date.now"`))
		case d.Source() == "EK" && d.Code() == 9002:
			remappedCount++
			assert.Assert(t, strings.Contains(d.MessageText(), "domain type mismatch:"))
		case d.Source() == "" && d.Code() == diagnostics.Type_0_is_not_assignable_to_type_1.Code():
			rawTS2322Count++
		}
	}

	// All 3 forbidden calls (direct Date.now(), cross-file clock.now(), cross-file getNow()) caught;
	// safeNow() must NOT be flagged.
	assert.Equal(t, forbiddenCount, 3)
	// Raw TS2322 must be rewritten into EK9002 with zero raw TS2322 remaining.
	assert.Equal(t, remappedCount, 1)
	assert.Equal(t, rawTS2322Count, 0)
	assert.Assert(t, analyzer.checkCalls.Load() > 0)
	assert.Assert(t, analyzer.rewriteCalls.Load() > 0)
}

func TestAnalyzerDiagnosticRemappingWithSpanMap(t *testing.T) {
	analyzer := &testDomainAnalyzer{name: "test-domain-spanmap"}
	analyzerplugin.Register(analyzer)
	t.Cleanup(func() { analyzerplugin.Unregister("test-domain-spanmap") })

	// Original .dsl source has no prelude; virtual TS prepends a synthesized prelude
	// so every virtual offset is shifted by len(prelude).
	const originalSrc = "export const t = Date.now();\nexport const n: number = \"oops\";\n"
	const prelude = "// synthesized prelude line for virtual TS\nconst __prelude = 0;\n"
	const virtualSrc = prelude + originalSrc

	mappers := []*contentmapper.Mapper{{
		Package:    "test-dsl",
		Extensions: []string{".dsl"},
		Name:       "test-dsl-mapper",
		Version:    "1.0.0",
	}}
	mapperProj := fakeMapperProject{
		transform: func(fileName string, content string) (contentmapper.Result, error) {
			return contentmapper.Result{
				Text:             virtualSrc,
				VirtualExtension: ".ts",
				Mappings: spanmap.New([]spanmap.Segment{{
					VirtualStart:  core.TextPos(len(prelude)),
					VirtualEnd:    core.TextPos(len(virtualSrc)),
					OriginalStart: 0,
					OriginalEnd:   core.TextPos(len(originalSrc)),
					Kind:          spanmap.KindVerbatim,
					Features:      spanmap.FeatureAll,
				}}),
			}, nil
		},
	}

	program := buildProgramFromTSConfig(t, map[string]string{
		"/project/tsconfig.json": `{
			"compilerOptions": {
				"strict": true,
				"skipLibCheck": true,
				"module": "esnext",
				"moduleResolution": "bundler"
			},
			"analyzers": [
				{ "name": "test-domain-spanmap", "options": { "forbidCall": "Date.now" } }
			],
			"files": ["app.dsl"]
		}`,
		"/project/app.dsl": originalSrc,
	}, mapperProj, mappers)

	dslFile := program.GetSourceFile("/project/app.dsl")
	assert.Assert(t, dslFile != nil)
	assert.Assert(t, dslFile.SpanMap() != nil)

	diags := program.GetSemanticDiagnostics(t.Context(), dslFile)
	assert.Assert(t, analyzer.sawSpanMap.Load())

	origCallStart := strings.Index(originalSrc, "Date.now()")
	origBadIdentStart := strings.Index(originalSrc, "n: number")

	var foundForbidden, foundRemapped bool
	for _, d := range diags {
		switch {
		case d.Source() == "EK" && d.Code() == 9001:
			foundForbidden = true
			// Must point into ORIGINAL coordinates (NOT shifted by len(prelude)).
			assert.Equal(t, d.Pos(), origCallStart)
		case d.Source() == "EK" && d.Code() == 9002:
			foundRemapped = true
			// Must point into ORIGINAL coordinates (NOT shifted by len(prelude)).
			assert.Equal(t, d.Pos(), origBadIdentStart)
		case d.Source() == "" && d.Code() == diagnostics.Type_0_is_not_assignable_to_type_1.Code():
			t.Fatalf("raw TS2322 should have been remapped, got: %s", d.String())
		}
	}
	assert.Assert(t, foundForbidden)
	assert.Assert(t, foundRemapped)
}

func TestAnalyzerZeroActivationWhenOmittedOrDisabled(t *testing.T) {
	t.Run("omitted from tsconfig", func(t *testing.T) {
		analyzer := &testDomainAnalyzer{name: "test-domain-omitted"}
		analyzerplugin.Register(analyzer)
		t.Cleanup(func() { analyzerplugin.Unregister("test-domain-omitted") })

		program := buildProgramFromTSConfig(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": { "strict": true, "skipLibCheck": true },
				"files": ["index.ts"]
			}`,
			"/project/index.ts": `
export const ts = Date.now();
export const bad: number = "oops";
`,
		}, nil, nil)

		file := program.GetSourceFile("/project/index.ts")
		diags := program.GetSemanticDiagnostics(t.Context(), file)

		assert.Equal(t, analyzer.checkCalls.Load(), int64(0))
		assert.Equal(t, analyzer.rewriteCalls.Load(), int64(0))
		// Raw TS2322 remains untouched, and Date.now() produces no error.
		assert.Equal(t, len(diags), 1)
		assert.Equal(t, diags[0].Source(), "")
		assert.Equal(t, diags[0].Code(), diagnostics.Type_0_is_not_assignable_to_type_1.Code())
	})

	t.Run("explicitly disabled in tsconfig", func(t *testing.T) {
		analyzer := &testDomainAnalyzer{name: "test-domain-disabled"}
		analyzerplugin.Register(analyzer)
		t.Cleanup(func() { analyzerplugin.Unregister("test-domain-disabled") })

		program := buildProgramFromTSConfig(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": { "strict": true, "skipLibCheck": true },
				"analyzers": [
					{ "name": "test-domain-disabled", "enabled": false, "options": { "forbidCall": "Date.now" } }
				],
				"files": ["index.ts"]
			}`,
			"/project/index.ts": `
export const ts = Date.now();
export const bad: number = "oops";
`,
		}, nil, nil)

		file := program.GetSourceFile("/project/index.ts")
		diags := program.GetSemanticDiagnostics(t.Context(), file)

		assert.Equal(t, analyzer.checkCalls.Load(), int64(0))
		assert.Equal(t, analyzer.rewriteCalls.Load(), int64(0))
		assert.Equal(t, len(diags), 1)
		assert.Equal(t, diags[0].Source(), "")
		assert.Equal(t, diags[0].Code(), diagnostics.Type_0_is_not_assignable_to_type_1.Code())
	})

	t.Run("unregistered analyzer name is ignored safely", func(t *testing.T) {
		program := buildProgramFromTSConfig(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": { "strict": true, "skipLibCheck": true },
				"analyzers": [{ "name": "nonexistent-pack" }],
				"files": ["index.ts"]
			}`,
			"/project/index.ts": `export const ok: number = 1;`,
		}, nil, nil)

		diags := program.GetSemanticDiagnostics(t.Context(), nil)
		assert.Equal(t, len(diags), 0)
	})
}

func TestAnalyzerIncrementalDiagnostics(t *testing.T) {
	analyzer := &testDomainAnalyzer{name: "test-domain-incremental"}
	analyzerplugin.Register(analyzer)
	t.Cleanup(func() { analyzerplugin.Unregister("test-domain-incremental") })

	program := buildProgramFromTSConfig(t, map[string]string{
		"/project/tsconfig.json": `{
			"compilerOptions": {
				"strict": true,
				"skipLibCheck": true,
				"analyzers": [
					{ "name": "test-domain-incremental", "options": { "forbidCall": "Date.now" } }
				]
			},
			"files": ["index.ts"]
		}`,
		"/project/index.ts": `
export const t = Date.now();
export const bad: number = "oops";
`,
	}, nil, nil)

	file := program.GetSourceFile("/project/index.ts")
	perFile := program.GetSemanticDiagnosticsForIncremental(t.Context(), []*ast.SourceFile{file})
	diags := perFile[file]

	var has9001, has9002 bool
	for _, d := range diags {
		if d.Source() == "EK" && d.Code() == 9001 {
			has9001 = true
		}
		if d.Source() == "EK" && d.Code() == 9002 {
			has9002 = true
		}
	}
	assert.Assert(t, has9001)
	assert.Assert(t, has9002)
}

func TestAnalyzerRegistry(t *testing.T) {
	a := &testDomainAnalyzer{name: "reg-test-a"}
	analyzerplugin.Register(a)
	t.Cleanup(func() { analyzerplugin.Unregister("reg-test-a") })

	got, ok := analyzerplugin.Lookup("reg-test-a")
	assert.Assert(t, ok)
	assert.Equal(t, got, analyzerplugin.Analyzer(a))

	names := analyzerplugin.Registered()
	found := false
	for _, n := range names {
		if n == "reg-test-a" {
			found = true
			break
		}
	}
	assert.Assert(t, found)

	analyzerplugin.Unregister("reg-test-a")
	_, ok = analyzerplugin.Lookup("reg-test-a")
	assert.Assert(t, !ok)
}
