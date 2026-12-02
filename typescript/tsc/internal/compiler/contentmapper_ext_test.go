package compiler_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/ipc"
	"github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

type extTestMapperServer struct {
	mu          sync.Mutex
	conn        ipc.Conn
	onTransform func(p contentmapper.TransformParams) (contentmapper.TransformResult, error)
	onCheck     func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error)
	onEmit      func(ctx context.Context, p contentmapper.TransformEmitParams) (any, error)
}

func (s *extTestMapperServer) HandleRequest(ctx context.Context, method string, params json.Value) (any, error) {
	switch method {
	case contentmapper.MethodInitialize:
		return contentmapper.InitializeResult{
			PositionEncoding: contentmapper.PositionEncodingUTF8,
			DiagnosticSource: "ext",
		}, nil
	case contentmapper.MethodOpenProject:
		return contentmapper.OpenProjectResult{}, nil
	case contentmapper.MethodCloseProject:
		return nil, nil
	case contentmapper.MethodTransform:
		var p contentmapper.TransformParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		return s.onTransform(p)
	case contentmapper.MethodCheckFile:
		var p contentmapper.CheckFileParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		s.mu.Lock()
		conn := s.conn
		s.mu.Unlock()
		return s.onCheck(ctx, conn, p)
	case contentmapper.MethodTransformEmit:
		var p contentmapper.TransformEmitParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		return s.onEmit(ctx, p)
	default:
		return nil, fmt.Errorf("unexpected method %s", method)
	}
}

func (s *extTestMapperServer) HandleNotification(ctx context.Context, method string, params json.Value) error {
	return nil
}

func newExtTestHost(t *testing.T, server *extTestMapperServer) contentmapper.Host {
	t.Helper()
	spawner := contentmapper.SpawnerFunc(func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
		clientEnd, serverEnd := net.Pipe()
		serverConn := ipc.NewAsyncConn(serverEnd, server)
		server.mu.Lock()
		server.conn = serverConn
		server.mu.Unlock()
		go func() {
			_ = serverConn.Run(t.Context())
			_ = serverEnd.Close()
		}()
		return clientEnd, nil
	})
	return contentmapper.NewHost(t.Context(), spawner, locale.Default)
}

func identitySpanMapJSON(t *testing.T, content string) json.Value {
	t.Helper()
	raw, err := spanmap.New([]spanmap.Segment{{
		VirtualStart:  0,
		VirtualEnd:    core.TextPos(len(content)),
		OriginalStart: 0,
		OriginalEnd:   core.TextPos(len(content)),
		Kind:          spanmap.KindVerbatim,
		Features:      spanmap.FeatureAll,
	}}).Marshal()
	assert.NilError(t, err)
	return json.Value(raw)
}

func TestContentMapperDirectiveTsConfigParsing(t *testing.T) {
	t.Parallel()

	t.Run("allows native extensions when directive is set and parses capabilities", func(t *testing.T) {
		t.Parallel()
		fs := vfstest.FromMap(map[string]string{
			"/project/tsconfig.json": `{
				"contentMappers": [
					{ "package": "ext-mapper", "extensions": [".ts", ".tsx"], "directive": "@custom" }
				]
			}`,
			"/project/node_modules/ext-mapper/package.json": `{
				"name": "ext-mapper",
				"version": "1.2.3",
				"typescript": {
					"contentMapper": {
						"exec": ["node", "index.js"],
						"capabilities": ["check", "emit"]
					}
				}
			}`,
			"/project/a.ts": "export const a = 1;",
		}, tspath.CaseSensitive)

		parsed, diags := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", &core.CompilerOptions{RunExternalCode: core.TSTrue}, nil, fs, nil)
		assert.Equal(t, len(diags), 0)
		assert.Equal(t, len(parsed.Errors), 0)
		assert.Equal(t, len(parsed.ContentMappers()), 1)
		mapper := parsed.ContentMappers()[0]
		assert.Equal(t, mapper.Directive, "@custom")
		assert.DeepEqual(t, mapper.Extensions, []string{".ts", ".tsx"})
		assert.DeepEqual(t, mapper.Capabilities, []string{"check", "emit"})
		assert.Assert(t, mapper.HasCapability(contentmapper.CapabilityCheck))
		assert.Assert(t, mapper.HasCapability(contentmapper.CapabilityEmit))
	})

	t.Run("rejects native extensions without directive", func(t *testing.T) {
		t.Parallel()
		fs := vfstest.FromMap(map[string]string{
			"/project/tsconfig.json": `{
				"contentMappers": [
					{ "package": "ext-mapper", "extensions": [".ts"] }
				]
			}`,
			"/project/node_modules/ext-mapper/package.json": `{
				"name": "ext-mapper",
				"version": "1.0.0",
				"typescript": { "contentMapper": { "exec": ["node", "index.js"] } }
			}`,
			"/project/a.ts": "export const a = 1;",
		}, tspath.CaseSensitive)

		parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", &core.CompilerOptions{RunExternalCode: core.TSTrue}, nil, fs, nil)
		assert.Assert(t, slices.ContainsFunc(parsed.Errors, func(d *ast.Diagnostic) bool {
			return d.Code() == 18066
		}))
	})

	t.Run("rejects declaration and json extensions even with directive", func(t *testing.T) {
		t.Parallel()
		fs := vfstest.FromMap(map[string]string{
			"/project/tsconfig.json": `{
				"contentMappers": [
					{ "package": "ext-mapper", "extensions": [".d.ts", ".json"], "directive": "@custom" }
				]
			}`,
			"/project/node_modules/ext-mapper/package.json": `{
				"name": "ext-mapper",
				"version": "1.0.0",
				"typescript": { "contentMapper": { "exec": ["node", "index.js"] } }
			}`,
			"/project/a.ts": "export const a = 1;",
		}, tspath.CaseSensitive)

		parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", &core.CompilerOptions{RunExternalCode: core.TSTrue}, nil, fs, nil)
		var ts18066 int
		for _, d := range parsed.Errors {
			if d.Code() == 18066 {
				ts18066++
			}
		}
		assert.Equal(t, ts18066, 2)
	})

	t.Run("rejects invalid directive and capabilities values", func(t *testing.T) {
		t.Parallel()
		fs := vfstest.FromMap(map[string]string{
			"/project/tsconfig.json": `{
				"contentMappers": [
					{ "package": "ext-mapper", "extensions": [".ts"], "directive": "   " }
				]
			}`,
			"/project/a.ts": "export const a = 1;",
		}, tspath.CaseSensitive)
		parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", &core.CompilerOptions{RunExternalCode: core.TSTrue}, nil, fs, nil)
		assert.Assert(t, len(parsed.Errors) > 0)

		fs2 := vfstest.FromMap(map[string]string{
			"/project/tsconfig.json": `{
				"contentMappers": [
					{ "package": "ext-mapper", "extensions": [".ts"], "directive": "@custom" }
				]
			}`,
			"/project/node_modules/ext-mapper/package.json": `{
				"name": "ext-mapper",
				"version": "1.0.0",
				"typescript": {
					"contentMapper": {
						"exec": ["node", "index.js"],
						"capabilities": "check"
					}
				}
			}`,
			"/project/a.ts": "export const a = 1;",
		}, tspath.CaseSensitive)
		parsed2, _ := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", &core.CompilerOptions{RunExternalCode: core.TSTrue}, nil, fs2, nil)
		assert.Assert(t, len(parsed2.Errors) > 0)
		assert.Equal(t, len(parsed2.ContentMappers()), 0)
	})
}

func TestContentMapperDirectiveGatedTSAndReuse(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	var mu sync.Mutex
	var transformed []string
	server := &extTestMapperServer{
		onTransform: func(p contentmapper.TransformParams) (contentmapper.TransformResult, error) {
			mu.Lock()
			transformed = append(transformed, p.FileName)
			mu.Unlock()
			virtual := strings.ReplaceAll(p.Content, `"MAGIC"`, "42")
			virtual = strings.ReplaceAll(virtual, "123", `"hi"`)
			return contentmapper.TransformResult{
				MappedOutput: contentmapper.MappedOutput{
					Text:      virtual,
					Extension: ".ts",
					Mappings:  json.Value("[]"),
				},
			}, nil
		},
	}

	cmHost := newExtTestHost(t, server)
	defer cmHost.Close()

	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:    "ext-mapper",
			Extensions: []string{".ts"},
			Directive:  "@custom",
		},
		Manifest: contentmapper.Manifest{
			Name:    "ext-mapper",
			Version: "1.0.0",
			Exec:    []string{"node", "mapper.js"},
		},
	}

	fs := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/mapped.ts":   "// @custom\nexport const answer: number = \"MAGIC\";\n",
		"/src/prologue.ts": "\"use strict\";\n\"@custom\";\nexport const greeting: string = 123;\n",
		"/src/stock.ts":    "export const plain: number = 1;\n// @custom\n",
		"/src/types.d.ts":  "// @custom\nexport declare const ambient: number;\n",
	}, tspath.CaseSensitive))

	options := &core.CompilerOptions{
		SkipLibCheck:     core.TSTrue,
		Module:           core.ModuleKindESNext,
		ModuleResolution: core.ModuleResolutionKindBundler,
	}
	config := tsoptions.NewParsedCommandLine(
		options,
		testFileNames("/src/mapped.ts", "/src/prologue.ts", "/src/stock.ts", "/src/types.d.ts"),
		nil,
		"/",
		fs.CaseSensitivity(),
	)
	config.ParsedConfig.ContentMappers = []*contentmapper.Mapper{mapper}

	project := cmHost.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: options,
	})
	defer project.Close()

	program := compiler.NewProgram(compiler.ProgramOptions{
		Config:         config,
		Host:           compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, project),
		SingleThreaded: core.TSTrue,
	})

	assert.Equal(t, len(program.GetSemanticDiagnostics(t.Context(), nil)), 0)
	assert.Assert(t, program.GetSourceFile("/src/mapped.ts").ContentMapper() != "")
	assert.Assert(t, program.GetSourceFile("/src/prologue.ts").ContentMapper() != "")
	assert.Equal(t, program.GetSourceFile("/src/stock.ts").ContentMapper(), "")
	assert.Equal(t, program.GetSourceFile("/src/types.d.ts").ContentMapper(), "")
	slices.Sort(transformed)
	assert.DeepEqual(t, transformed, []string{"/src/mapped.ts", "/src/prologue.ts"})

	// Verify ReuseProgram rejects in-place reuse when a file transitions into or out of the directive.
	fsRemoved := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/mapped.ts":   "export const answer: number = 42;\n",
		"/src/prologue.ts": "\"use strict\";\n\"@custom\";\nexport const greeting: string = 123;\n",
		"/src/stock.ts":    "export const plain: number = 1;\n",
		"/src/types.d.ts":  "// @custom\nexport declare const ambient: number;\n",
	}, tspath.CaseSensitive))
	reusedProg, _, reused := program.ReuseProgram(
		program.PathKeyForFileName("/src/mapped.ts"),
		compiler.NewCompilerHost(fsRemoved, bundled.LibPath(), nil, nil, project),
		nil,
		nil,
	)
	assert.Assert(t, !reused && reusedProg == nil)

	fsAdded := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/mapped.ts":   "// @custom\nexport const answer: number = \"MAGIC\";\n",
		"/src/prologue.ts": "\"use strict\";\n\"@custom\";\nexport const greeting: string = 123;\n",
		"/src/stock.ts":    "// @custom\nexport const plain: number = 1;\n",
		"/src/types.d.ts":  "// @custom\nexport declare const ambient: number;\n",
	}, tspath.CaseSensitive))
	reusedProg, _, reused = program.ReuseProgram(
		program.PathKeyForFileName("/src/stock.ts"),
		compiler.NewCompilerHost(fsAdded, bundled.LibPath(), nil, nil, project),
		nil,
		nil,
	)
	assert.Assert(t, !reused && reusedProg == nil)
}

func TestContentMapperCheckFileAndQueryTypeEndToEnd(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	const source = `// @custom
const num = 42;
function greet(name: string): boolean { return name.length > 0; }
const called = greet("world");
const suppressed: number = "suppress_me";
const rewritten: string = 999;
`
	const virtualPrefix = "/*shifted*/\n"
	virtualText := virtualPrefix + source

	// Offsets in original source.
	numOrigOffset := strings.Index(source, "num")
	greetDeclVirtualOffset := len(virtualPrefix) + strings.Index(source, "greet(")
	greetCallVirtualOffset := len(virtualPrefix) + strings.Index(source, `greet("world")`)
	calledOrigOffset := strings.Index(source, "called")

	callQuery := func(ctx context.Context, conn ipc.Conn, params contentmapper.QueryTypeParams) (contentmapper.QueryTypeResult, error) {
		raw, err := conn.Call(ctx, contentmapper.MethodQueryType, params)
		if err != nil {
			return contentmapper.QueryTypeResult{}, err
		}
		var res contentmapper.QueryTypeResult
		return res, json.Unmarshal(raw, &res)
	}

	server := &extTestMapperServer{
		onTransform: func(p contentmapper.TransformParams) (contentmapper.TransformResult, error) {
			mappings, err := spanmap.New([]spanmap.Segment{{
				VirtualStart:  core.TextPos(len(virtualPrefix)),
				VirtualEnd:    core.TextPos(len(virtualPrefix) + len(p.Content)),
				OriginalStart: 0,
				OriginalEnd:   core.TextPos(len(p.Content)),
				Kind:          spanmap.KindVerbatim,
				Features:      spanmap.FeatureAll,
			}}).Marshal()
			if err != nil {
				return contentmapper.TransformResult{}, err
			}
			return contentmapper.TransformResult{
				MappedOutput: contentmapper.MappedOutput{
					Text:      virtualPrefix + p.Content,
					Extension: ".ts",
					Mappings:  json.Value(mappings),
				},
			}, nil
		},
		onCheck: func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error) {
			typeRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:       p.FileName,
				ProjectHandle:  p.ProjectHandle,
				Kind:           contentmapper.QueryTypeKindTypeAtOffset,
				Offset:         numOrigOffset,
				OriginalOffset: true,
			})
			if err != nil {
				return nil, err
			}
			symRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:      p.FileName,
				ProjectHandle: p.ProjectHandle,
				Kind:          contentmapper.QueryTypeKindSymbolAtOffset,
				Offset:        greetDeclVirtualOffset,
			})
			if err != nil {
				return nil, err
			}
			callRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:      p.FileName,
				ProjectHandle: p.ProjectHandle,
				Kind:          contentmapper.QueryTypeKindCallSignatureAtOffset,
				Offset:        greetCallVirtualOffset,
			})
			if err != nil {
				return nil, err
			}
			assignNumRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:       p.FileName,
				ProjectHandle:  p.ProjectHandle,
				Kind:           contentmapper.QueryTypeKindIsAssignableTo,
				Offset:         numOrigOffset,
				OriginalOffset: true,
				TargetTypeName: "number",
			})
			if err != nil {
				return nil, err
			}
			assignStrRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:       p.FileName,
				ProjectHandle:  p.ProjectHandle,
				Kind:           contentmapper.QueryTypeKindIsAssignableTo,
				Offset:         numOrigOffset,
				OriginalOffset: true,
				TargetTypeName: "string",
			})
			if err != nil {
				return nil, err
			}
			assignBoolOffsetRes, err := callQuery(ctx, conn, contentmapper.QueryTypeParams{
				FileName:       p.FileName,
				ProjectHandle:  p.ProjectHandle,
				Kind:           contentmapper.QueryTypeKindIsAssignableTo,
				Offset:         numOrigOffset,
				OriginalOffset: true,
				TargetOffset:   calledOrigOffset,
			})
			if err != nil {
				return nil, err
			}

			var replacements []contentmapper.DiagnosticReplacement
			for _, d := range p.Diagnostics {
				if d.Code != 2322 {
					continue
				}
				if strings.Contains(d.MessageText, "Type 'string' is not assignable to type 'number'") {
					replacements = append(replacements, contentmapper.DiagnosticReplacement{
						Index:       d.Index,
						Replacement: nil, // suppress
					})
				} else if strings.Contains(d.MessageText, "Type 'number' is not assignable to type 'string'") {
					replacements = append(replacements, contentmapper.DiagnosticReplacement{
						Index: d.Index,
						Replacement: &contentmapper.CheckFileDiagnostic{
							Code:        9002,
							Start:       d.Start,
							Length:      d.Length,
							Category:    "warning",
							MessageText: "custom rewritten mismatch",
							Fixes: []contentmapper.DiagnosticFix{{
								Description: "stringify value",
								Edits: []contentmapper.TextEdit{{
									Start:   strings.Index(source, "999"),
									Length:  3,
									NewText: `"999"`,
								}},
							}},
						},
					})
				}
			}

			summary := fmt.Sprintf("type=%s sym=%s ret=%s num=%v str=%v boolOffset=%v",
				typeRes.TypeString,
				symRes.SymbolName,
				callRes.ReturnTypeString,
				assignNumRes.Assignable != nil && *assignNumRes.Assignable,
				assignStrRes.Assignable != nil && *assignStrRes.Assignable,
				assignBoolOffsetRes.Assignable != nil && *assignBoolOffsetRes.Assignable,
			)
			return contentmapper.CheckFileResult{
				Diagnostics: []contentmapper.CheckFileDiagnostic{
					{
						Code:        9001,
						Start:       numOrigOffset,
						Length:      3,
						MessageText: summary,
					},
					{
						Code:        9003,
						Start:       calledOrigOffset,
						Length:      6,
						Category:    "suggestion",
						MessageText: "consider explicit type",
					},
				},
				ReplaceDiagnostics: replacements,
			}, nil
		},
	}

	cmHost := newExtTestHost(t, server)
	defer cmHost.Close()

	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:    "ext-mapper",
			Extensions: []string{".ts"},
			Directive:  "@custom",
		},
		Manifest: contentmapper.Manifest{
			Name:         "ext-mapper",
			Version:      "1.0.0",
			Exec:         []string{"node", "mapper.js"},
			Capabilities: []string{contentmapper.CapabilityCheck},
		},
	}

	fs := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/app.ts": source,
	}, tspath.CaseSensitive))
	options := &core.CompilerOptions{
		SkipLibCheck:     core.TSTrue,
		Module:           core.ModuleKindESNext,
		ModuleResolution: core.ModuleResolutionKindBundler,
	}
	config := tsoptions.NewParsedCommandLine(options, testFileNames("/src/app.ts"), nil, "/", fs.CaseSensitivity())
	config.ParsedConfig.ContentMappers = []*contentmapper.Mapper{mapper}

	project := cmHost.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: options,
	})
	defer project.Close()

	program := compiler.NewProgram(compiler.ProgramOptions{
		Config:         config,
		Host:           compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, project),
		SingleThreaded: core.TSTrue,
	})

	file := program.GetSourceFile("/src/app.ts")
	assert.Equal(t, file.Text(), virtualText)

	diags := program.GetSemanticDiagnostics(t.Context(), file)
	assert.Equal(t, len(diags), 3)

	byCode := map[int32]*ast.Diagnostic{}
	for _, d := range diags {
		assert.Equal(t, d.Source(), "ext")
		byCode[d.Code()] = d
	}

	d9001 := byCode[9001]
	assert.Assert(t, d9001 != nil)
	assert.Equal(t, d9001.Category(), diagnostics.CategoryError)
	assert.Equal(t, d9001.Localize(locale.Default), "type=42 sym=greet ret=boolean num=true str=false boolOffset=false")
	assert.Equal(t, d9001.Pos(), numOrigOffset)
	assert.Equal(t, d9001.Len(), 3)
	assert.Assert(t, contentmapper.GetDiagnosticFixes(d9001) == nil)

	d9002 := byCode[9002]
	assert.Assert(t, d9002 != nil)
	assert.Equal(t, d9002.Category(), diagnostics.CategoryWarning)
	assert.Equal(t, d9002.Localize(locale.Default), "custom rewritten mismatch")
	assert.Equal(t, d9002.Pos(), strings.Index(source, "rewritten"))
	assert.DeepEqual(t, contentmapper.GetDiagnosticFixes(d9002), []contentmapper.DiagnosticFix{{
		Description: "stringify value",
		Edits: []contentmapper.TextEdit{{
			Start:   strings.Index(source, "999"),
			Length:  3,
			NewText: `"999"`,
		}},
	}})

	d9003 := byCode[9003]
	assert.Assert(t, d9003 != nil)
	assert.Equal(t, d9003.Category(), diagnostics.CategorySuggestion)
	assert.Equal(t, d9003.Localize(locale.Default), "consider explicit type")
	assert.Equal(t, d9003.Pos(), calledOrigOffset)
	assert.Equal(t, d9003.Len(), 6)
}

func TestContentMapperCheckFileProjectFileNamesEviction(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	var mu sync.Mutex
	var observedSnapshots [][]string

	server := &extTestMapperServer{
		onTransform: func(p contentmapper.TransformParams) (contentmapper.TransformResult, error) {
			return contentmapper.TransformResult{
				MappedOutput: contentmapper.MappedOutput{
					Text:      p.Content,
					Extension: ".ts",
					Mappings:  identitySpanMapJSON(t, p.Content),
				},
			}, nil
		},
		onCheck: func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error) {
			mu.Lock()
			snapshot := slices.Clone(p.ProjectFileNames)
			slices.Sort(snapshot)
			observedSnapshots = append(observedSnapshots, snapshot)
			mu.Unlock()
			return contentmapper.CheckFileResult{}, nil
		},
	}

	cmHost := newExtTestHost(t, server)
	defer cmHost.Close()

	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:    "ext-mapper",
			Extensions: []string{".ts"},
			Directive:  "@custom",
		},
		Manifest: contentmapper.Manifest{
			Name:         "ext-mapper",
			Version:      "1.0.0",
			Exec:         []string{"node", "mapper.js"},
			Capabilities: []string{contentmapper.CapabilityCheck},
		},
	}

	options := &core.CompilerOptions{
		SkipLibCheck:     core.TSTrue,
		Module:           core.ModuleKindESNext,
		ModuleResolution: core.ModuleResolutionKindBundler,
	}
	project := cmHost.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: options,
	})
	defer project.Close()

	// Program 1: /src/a.ts imports /src/b.ts so both files are in the program.
	fs1 := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/a.ts": "// @custom\nimport { b } from \"./b\";\nexport const a = b + 1;\n",
		"/src/b.ts": "export const b = 2;\n",
	}, tspath.CaseSensitive))
	config1 := tsoptions.NewParsedCommandLine(options, testFileNames("/src/a.ts"), nil, "/", fs1.CaseSensitivity())
	config1.ParsedConfig.ContentMappers = []*contentmapper.Mapper{mapper}
	prog1 := compiler.NewProgram(compiler.ProgramOptions{
		Config:         config1,
		Host:           compiler.NewCompilerHost(fs1, bundled.LibPath(), nil, nil, project),
		SingleThreaded: core.TSTrue,
	})
	assert.Equal(t, len(prog1.GetSemanticDiagnostics(t.Context(), prog1.GetSourceFile("/src/a.ts"))), 0)

	// Program 2 (via UpdateProgram): /src/a.ts drops the import and /src/b.ts is deleted.
	fs2 := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/a.ts": "// @custom\nexport const a = 1;\n",
	}, tspath.CaseSensitive))
	prog2, _, _ := prog1.UpdateProgram(
		prog1.PathKeyForFileName("/src/a.ts"),
		compiler.NewCompilerHost(fs2, bundled.LibPath(), nil, nil, project),
		nil,
		nil,
	)
	assert.Equal(t, len(prog2.GetSemanticDiagnostics(t.Context(), prog2.GetSourceFile("/src/a.ts"))), 0)

	assert.DeepEqual(t, observedSnapshots, [][]string{
		{"/src/a.ts", "/src/b.ts"},
		{"/src/a.ts"},
	})
}

func TestContentMapperTransformEmitEndToEnd(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	var mu sync.Mutex
	var emitCalls []string

	server := &extTestMapperServer{
		onTransform: func(p contentmapper.TransformParams) (contentmapper.TransformResult, error) {
			return contentmapper.TransformResult{
				MappedOutput: contentmapper.MappedOutput{
					Text:      p.Content,
					Extension: ".ts",
					Mappings:  identitySpanMapJSON(t, p.Content),
				},
			}, nil
		},
		onEmit: func(ctx context.Context, p contentmapper.TransformEmitParams) (any, error) {
			mu.Lock()
			emitCalls = append(emitCalls, fmt.Sprintf("%s:%s", p.Kind, p.OutputFileName))
			mu.Unlock()

			if strings.HasSuffix(p.FileName, "/passthrough.ts") {
				return nil, nil
			}
			if p.Kind == contentmapper.TransformEmitKindJS {
				return &contentmapper.TransformEmitResult{
					Text:      "/*transformed-js*/\n" + p.Text,
					SourceMap: `{"version":3,"file":"transformed.js","custom":true}`,
				}, nil
			}
			return &contentmapper.TransformEmitResult{
				Text: "/*transformed-dts*/\n" + p.Text,
			}, nil
		},
	}

	cmHost := newExtTestHost(t, server)
	defer cmHost.Close()

	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:    "ext-mapper",
			Extensions: []string{".ts"},
			Directive:  "@custom",
		},
		Manifest: contentmapper.Manifest{
			Name:         "ext-mapper",
			Version:      "1.0.0",
			Exec:         []string{"node", "mapper.js"},
			Capabilities: []string{contentmapper.CapabilityEmit},
		},
	}

	fs := bundled.WrapFS(vfstest.FromMap(map[string]string{
		"/src/transformed.ts": "// @custom\nexport const a: number = 1;\n",
		"/src/passthrough.ts": "// @custom\nexport const b: string = \"ok\";\n",
		"/src/plain.ts":       "export const c: boolean = true;\n",
	}, tspath.CaseSensitive))

	options := &core.CompilerOptions{
		SkipLibCheck:     core.TSTrue,
		Module:           core.ModuleKindESNext,
		ModuleResolution: core.ModuleResolutionKindBundler,
		Declaration:      core.TSTrue,
		SourceMap:        core.TSTrue,
		OutDir:           "/dist",
		RootDir:          "/src",
	}
	config := tsoptions.NewParsedCommandLine(
		options,
		testFileNames("/src/transformed.ts", "/src/passthrough.ts", "/src/plain.ts"),
		nil,
		"/",
		fs.CaseSensitivity(),
	)
	config.ParsedConfig.ContentMappers = []*contentmapper.Mapper{mapper}

	project := cmHost.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: options,
	})
	defer project.Close()

	program := compiler.NewProgram(compiler.ProgramOptions{
		Config:         config,
		Host:           compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, project),
		SingleThreaded: core.TSTrue,
	})

	written := map[string]string{}
	emitRes := program.Emit(t.Context(), compiler.EmitOptions{
		WriteFile: func(fileName tspath.RootedFilePath, text string, data *compiler.WriteFileData) error {
			written[fileName.AsString()] = text
			return nil
		},
	})
	assert.Equal(t, len(emitRes.Diagnostics), 0)
	assert.Assert(t, !emitRes.EmitSkipped)

	// Modified mapped file.
	assert.Assert(t, strings.HasPrefix(written["/dist/transformed.js"], "/*transformed-js*/\n"))
	assert.Equal(t, written["/dist/transformed.js.map"], `{"version":3,"file":"transformed.js","custom":true}`)
	assert.Assert(t, strings.HasPrefix(written["/dist/transformed.d.ts"], "/*transformed-dts*/\n"))

	// Null passthrough mapped file retains stock emit and stock source map.
	assert.Assert(t, strings.Contains(written["/dist/passthrough.js"], `export const b = "ok";`))
	assert.Assert(t, !strings.HasPrefix(written["/dist/passthrough.js"], "/*transformed-js*/"))
	assert.Assert(t, strings.Contains(written["/dist/passthrough.js.map"], `"version":3`))
	assert.Assert(t, strings.Contains(written["/dist/passthrough.d.ts"], "export declare const b: string;"))

	// Stock .ts file without directive emits normally and never invokes transformEmit.
	assert.Assert(t, strings.Contains(written["/dist/plain.js"], "export const c = true;"))
	assert.Assert(t, strings.Contains(written["/dist/plain.js.map"], `"version":3`))
	assert.Assert(t, strings.Contains(written["/dist/plain.d.ts"], "export declare const c: boolean;"))

	// Verify transformEmit was only called for the two directive-mapped files (js + dts each).
	slices.Sort(emitCalls)
	assert.DeepEqual(t, emitCalls, []string{
		"dts:/dist/passthrough.d.ts",
		"dts:/dist/transformed.d.ts",
		"js:/dist/passthrough.js",
		"js:/dist/transformed.js",
	})
}
