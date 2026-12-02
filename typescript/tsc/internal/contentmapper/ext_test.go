package contentmapper_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/ipc"
	"github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"gotest.tools/v3/assert"
)

func TestHasDirective(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name      string
		content   string
		directive string
		want      bool
	}{
		{name: "empty content", content: "", directive: "@custom", want: false},
		{name: "empty directive", content: "// @custom\n", directive: "", want: false},
		{name: "whitespace directive", content: "// @custom\n", directive: "   ", want: false},

		// Line comments
		{name: "line comment exact", content: "// @custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "line comment no space", content: "//@custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "line comment trailing text", content: "// @custom strict=true\nexport const x = 1;", directive: "@custom", want: true},
		{name: "line comment crlf", content: "// @custom\r\nexport const x = 1;", directive: "@custom", want: true},
		{name: "line comment prefix mismatch", content: "// @custom2\nexport const x = 1;", directive: "@custom", want: false},
		{name: "line comment middle text", content: "// note: @custom\nexport const x = 1;", directive: "@custom", want: false},
		{name: "triple slash not matched", content: "/// @custom\nexport const x = 1;", directive: "@custom", want: false},

		// Block comments
		{name: "block comment exact", content: "/* @custom */\nexport const x = 1;", directive: "@custom", want: true},
		{name: "block comment tight", content: "/*@custom*/export const x = 1;", directive: "@custom", want: true},
		{name: "block comment trailing info", content: "/* @custom opt */\nexport const x = 1;", directive: "@custom", want: true},
		{name: "block comment multiline", content: "/*\n  @custom\n*/\nexport const x = 1;", directive: "@custom", want: true},
		{name: "block comment prefix mismatch", content: "/* @customized */\nexport const x = 1;", directive: "@custom", want: false},
		{name: "block comment middle text", content: "/* license @custom */\nexport const x = 1;", directive: "@custom", want: false},

		// Directive prologue string literals
		{name: "double quoted semicolon", content: "\"@custom\";\nexport const x = 1;", directive: "@custom", want: true},
		{name: "single quoted semicolon", content: "'@custom';\nexport const x = 1;", directive: "@custom", want: true},
		{name: "double quoted ASI newline", content: "\"@custom\"\nexport const x = 1;", directive: "@custom", want: true},
		{name: "double quoted EOF", content: "\"@custom\"", directive: "@custom", want: true},
		{name: "after use strict", content: "\"use strict\";\n\"@custom\";\nexport const x = 1;", directive: "@custom", want: true},
		{name: "comment after use strict", content: "\"use strict\";\n// @custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "directive with trailing line comment", content: "\"@custom\" // ok\nexport const x = 1;", directive: "@custom", want: true},
		{name: "use strict followed by line comment directive", content: "\"use strict\" // @custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "string prologue prefix mismatch", content: "\"@custom2\";\nexport const x = 1;", directive: "@custom", want: false},
		{name: "string expression concat", content: "\"@custom\" + \"!\";\nexport const x = 1;", directive: "@custom", want: false},
		{name: "string expression member", content: "\"@custom\".length;\nexport const x = 1;", directive: "@custom", want: false},
		{name: "escaped string not prologue match", content: "\"\\u0040custom\";\nexport const x = 1;", directive: "@custom", want: false},

		// BOM, shebang, multiple leading comments
		{name: "bom + line comment", content: "\xef\xbb\xbf// @custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "shebang + line comment", content: "#!/usr/bin/env node\n// @custom\nexport const x = 1;", directive: "@custom", want: true},
		{name: "bom + shebang + license + strict + directive", content: "\xef\xbb\xbf#!/usr/bin/env tsx\n/* MIT License */\n// author\n'use strict';\n\"@custom\";\nexport const x = 1;", directive: "@custom", want: true},
		{name: "unicode line separator", content: "// header\u2028// @custom\u2029export const x = 1;", directive: "@custom", want: true},

		// Code before directive stops scan
		{name: "after const", content: "const x = 1;\n// @custom\n", directive: "@custom", want: false},
		{name: "after import", content: "import \"./a\";\n\"@custom\";\n", directive: "@custom", want: false},
		{name: "after empty statement", content: ";\n// @custom\n", directive: "@custom", want: false},
		{name: "inside string value", content: "const d = \"@custom\";\n", directive: "@custom", want: false},
		{name: "parenthesized string", content: "(\"@custom\");\n", directive: "@custom", want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, contentmapper.HasDirective(tc.content, tc.directive), tc.want)
		})
	}
}

func TestIsDirectiveAllowedExtension(t *testing.T) {
	t.Parallel()

	for _, ext := range []string{".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".TS", ".TSX"} {
		assert.Assert(t, contentmapper.IsDirectiveAllowedExtension(ext), "expected %q allowed", ext)
	}
	for _, ext := range []string{".d.ts", ".d.mts", ".d.cts", ".json", ".vue", "", "ts"} {
		assert.Assert(t, !contentmapper.IsDirectiveAllowedExtension(ext), "expected %q disallowed", ext)
	}
}

func TestMapperDirectiveAndCapabilitiesEqualityAndIdentity(t *testing.T) {
	t.Parallel()

	var nilManifest *contentmapper.Manifest
	assert.Assert(t, !nilManifest.HasCapability(contentmapper.CapabilityCheck))

	base := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:    "ext-mapper",
			Extensions: []string{".ts"},
		},
		Manifest: contentmapper.Manifest{
			Name:    "ext-mapper",
			Version: "1.0.0",
			Exec:    []string{"node", "mapper.js"},
		},
	}
	assert.Assert(t, !base.HasCapability(contentmapper.CapabilityCheck))
	assert.Assert(t, !base.HasCapability(contentmapper.CapabilityEmit))

	withDirective := *base
	withDirective.Directive = "@custom"
	assert.Assert(t, !base.Equals(&withDirective))
	assert.Assert(t, base.TransformIdentity(&core.CompilerOptions{}) != withDirective.TransformIdentity(&core.CompilerOptions{}))

	withCaps := *base
	withCaps.Capabilities = []string{contentmapper.CapabilityCheck, contentmapper.CapabilityEmit}
	assert.Assert(t, withCaps.HasCapability(contentmapper.CapabilityCheck))
	assert.Assert(t, withCaps.HasCapability(contentmapper.CapabilityEmit))
	assert.Assert(t, !base.Equals(&withCaps))
	assert.Assert(t, base.TransformIdentity(&core.CompilerOptions{}) != withCaps.TransformIdentity(&core.CompilerOptions{}))

	// Nil vs empty slice capabilities remain distinct in Equals.
	emptyCaps := *base
	emptyCaps.Capabilities = []string{}
	assert.Assert(t, !base.Equals(&emptyCaps))
}

type bidirectionalExtMapper struct {
	encoding   contentmapper.PositionEncoding
	connMu     sync.Mutex
	conn       ipc.Conn
	onCheck    func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error)
	onEmit     func(ctx context.Context, p contentmapper.TransformEmitParams) (any, error)
}

func (m *bidirectionalExtMapper) setConn(c ipc.Conn) {
	m.connMu.Lock()
	m.conn = c
	m.connMu.Unlock()
}

func (m *bidirectionalExtMapper) getConn() ipc.Conn {
	m.connMu.Lock()
	defer m.connMu.Unlock()
	return m.conn
}

func (m *bidirectionalExtMapper) HandleRequest(ctx context.Context, method string, params json.Value) (any, error) {
	switch method {
	case contentmapper.MethodInitialize:
		enc := m.encoding
		if enc == "" {
			enc = contentmapper.PositionEncodingUTF8
		}
		return contentmapper.InitializeResult{
			PositionEncoding: enc,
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
		mappings, err := spanmap.New([]spanmap.Segment{{
			VirtualEnd:  core.TextPos(len(p.Content)),
			OriginalEnd: core.TextPos(len(p.Content)),
			Kind:        spanmap.KindVerbatim,
		}}).Marshal()
		if err != nil {
			return nil, err
		}
		return contentmapper.TransformResult{
			MappedOutput: contentmapper.MappedOutput{
				Text:      p.Content,
				Extension: ".ts",
				Mappings:  json.Value(mappings),
			},
		}, nil
	case contentmapper.MethodCheckFile:
		var p contentmapper.CheckFileParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		return m.onCheck(ctx, m.getConn(), p)
	case contentmapper.MethodTransformEmit:
		var p contentmapper.TransformEmitParams
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		return m.onEmit(ctx, p)
	default:
		return nil, fmt.Errorf("unexpected method %s", method)
	}
}

func (m *bidirectionalExtMapper) HandleNotification(ctx context.Context, method string, params json.Value) error {
	return nil
}

func spawnBidirectionalMapper(t *testing.T, handler *bidirectionalExtMapper) contentmapper.Spawner {
	t.Helper()
	return contentmapper.SpawnerFunc(func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
		clientEnd, serverEnd := net.Pipe()
		serverConn := ipc.NewAsyncConn(serverEnd, handler)
		handler.setConn(serverConn)
		go func() {
			_ = serverConn.Run(t.Context())
			_ = serverEnd.Close()
		}()
		return clientEnd, nil
	})
}

func TestCheckFileBidirectionalQueryTypeAndTransformEmit(t *testing.T) {
	t.Parallel()

	var receivedCheckParams contentmapper.CheckFileParams
	mapperImpl := &bidirectionalExtMapper{
		onCheck: func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error) {
			receivedCheckParams = p

			// Issue two concurrent reverse queryType calls over the same JSON-RPC connection.
			var wg sync.WaitGroup
			var res1, res2 contentmapper.QueryTypeResult
			var err1, err2 error
			wg.Add(2)
			go func() {
				defer wg.Done()
				raw, err := conn.Call(ctx, contentmapper.MethodQueryType, contentmapper.QueryTypeParams{
					FileName:      p.FileName,
					ProjectHandle: p.ProjectHandle,
					Kind:          contentmapper.QueryTypeKindTypeAtOffset,
					Offset:        10,
				})
				if err != nil {
					err1 = err
					return
				}
				err1 = json.Unmarshal(raw, &res1)
			}()
			go func() {
				defer wg.Done()
				raw, err := conn.Call(ctx, contentmapper.MethodQueryType, contentmapper.QueryTypeParams{
					FileName:       p.FileName,
					ProjectHandle:  p.ProjectHandle,
					Kind:           contentmapper.QueryTypeKindIsAssignableTo,
					Offset:         10,
					TargetTypeName: "string",
				})
				if err != nil {
					err2 = err
					return
				}
				err2 = json.Unmarshal(raw, &res2)
			}()
			wg.Wait()
			if err1 != nil {
				return nil, err1
			}
			if err2 != nil {
				return nil, err2
			}
			// Verify unknown reverse request is rejected.
			if _, unexpectedErr := conn.Call(ctx, "unknownMethod", nil); unexpectedErr == nil {
				return nil, fmt.Errorf("expected unknownMethod to be rejected")
			}

			return contentmapper.CheckFileResult{
				Diagnostics: []contentmapper.CheckFileDiagnostic{{
					Code:        7001,
					Start:       0,
					Length:      5,
					Category:    "warning",
					MessageText: fmt.Sprintf("queried=%s assignable=%v", res1.TypeString, *res2.Assignable),
					Fixes: []contentmapper.DiagnosticFix{{
						Description: "replace header",
						Edits: []contentmapper.TextEdit{
							{Start: 0, Length: 5, NewText: "// ok"},
							{FileName: "/repo/other.ts", Start: 2, Length: 3, NewText: "bar"},
						},
					}},
				}},
				ReplaceDiagnostics: []contentmapper.DiagnosticReplacement{
					{Index: 0, Replacement: nil},
					{Index: 1, Replacement: &contentmapper.CheckFileDiagnostic{
						Code:        7002,
						Start:       6,
						Length:      4,
						Category:    "suggestion",
						MessageText: "rewritten error",
					}},
				},
			}, nil
		},
		onEmit: func(ctx context.Context, p contentmapper.TransformEmitParams) (any, error) {
			if p.Kind == contentmapper.TransformEmitKindDTS && p.Text == "keep" {
				return nil, nil
			}
			return &contentmapper.TransformEmitResult{
				Text:      "/*banner*/\n" + p.Text,
				SourceMap: `{"version":3}`,
			}, nil
		},
	}

	host := contentmapper.NewHost(t.Context(), spawnBidirectionalMapper(t, mapperImpl), locale.Default)
	defer host.Close()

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
			Capabilities: []string{contentmapper.CapabilityCheck, contentmapper.CapabilityEmit},
		},
	}

	project := host.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/repo/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: &core.CompilerOptions{},
	})
	defer project.Close()

	// Exercise CheckFile + reverse queryType.
	trueVal := true
	checkRes, err := project.CheckFile(mapper, contentmapper.CheckFileRequest{
		FileName:         "/repo/a.ts",
		OriginalText:     "// @custom\nconst x = 1;",
		ProjectFileNames: []string{"/repo/a.ts", "/repo/b.ts"},
		Diagnostics: []contentmapper.CheckDiagnostic{
			{Index: 0, Code: 2322, Start: 11, Length: 5, MessageText: "err0", Category: "error"},
			{Index: 1, Code: 2345, Start: 17, Length: 1, MessageText: "err1", Category: "error"},
		},
	}, func(_ context.Context, params contentmapper.QueryTypeParams) (contentmapper.QueryTypeResult, error) {
		switch params.Kind {
		case contentmapper.QueryTypeKindTypeAtOffset:
			return contentmapper.QueryTypeResult{Found: true, TypeString: "number"}, nil
		case contentmapper.QueryTypeKindIsAssignableTo:
			return contentmapper.QueryTypeResult{Found: true, TypeString: "number", Assignable: &trueVal}, nil
		default:
			return contentmapper.QueryTypeResult{}, nil
		}
	})
	assert.NilError(t, err)
	assert.Equal(t, len(receivedCheckParams.Diagnostics), 2)
	assert.DeepEqual(t, receivedCheckParams.ProjectFileNames, []string{"/repo/a.ts", "/repo/b.ts"})
	assert.Equal(t, checkRes.DiagnosticSource, "ext")
	assert.Equal(t, len(checkRes.Diagnostics), 1)
	assert.Equal(t, checkRes.Diagnostics[0].Code, int32(7001))
	assert.Equal(t, checkRes.Diagnostics[0].Category, "warning")
	assert.Equal(t, checkRes.Diagnostics[0].MessageText, "queried=number assignable=true")
	assert.DeepEqual(t, checkRes.Diagnostics[0].Fixes, []contentmapper.DiagnosticFix{{
		Description: "replace header",
		Edits: []contentmapper.TextEdit{
			{Start: 0, Length: 5, NewText: "// ok"},
			{FileName: "/repo/other.ts", Start: 2, Length: 3, NewText: "bar"},
		},
	}})
	assert.Equal(t, len(checkRes.ReplaceDiagnostics), 2)
	assert.Assert(t, checkRes.ReplaceDiagnostics[0].Replacement == nil)
	assert.Equal(t, checkRes.ReplaceDiagnostics[1].Replacement.Code, int32(7002))
	assert.Equal(t, checkRes.ReplaceDiagnostics[1].Replacement.Category, "suggestion")

	// Exercise TransformEmit (modified JS + null passthrough for DTS).
	jsRes, err := project.TransformEmit(mapper, contentmapper.TransformEmitRequest{
		FileName:       "/repo/a.ts",
		OutputFileName: "/repo/a.js",
		Kind:           contentmapper.TransformEmitKindJS,
		Text:           "export const x = 1;\n",
	})
	assert.NilError(t, err)
	assert.Assert(t, jsRes != nil)
	assert.Equal(t, jsRes.Text, "/*banner*/\nexport const x = 1;\n")
	assert.Equal(t, jsRes.SourceMap, `{"version":3}`)

	dtsRes, err := project.TransformEmit(mapper, contentmapper.TransformEmitRequest{
		FileName:       "/repo/a.ts",
		OutputFileName: "/repo/a.d.ts",
		Kind:           contentmapper.TransformEmitKindDTS,
		Text:           "keep",
	})
	assert.NilError(t, err)
	assert.Assert(t, dtsRes == nil)
}

func TestCheckFileUTF16PositionNormalization(t *testing.T) {
	t.Parallel()

	// "😀" is 4 UTF-8 bytes and 2 UTF-16 code units.
	const original = "// 😀\nconst x = 1;"
	// Byte offset of 'c' in "const": len("// ") = 3, len("😀") = 4, len("\n") = 1 => byte 8.
	// UTF-16 offset of 'c': 3 + 2 + 1 = 6.
	var observedQueryOffset int
	var observedWireDiagStart int

	mapperImpl := &bidirectionalExtMapper{
		encoding: contentmapper.PositionEncodingUTF16,
		onCheck: func(ctx context.Context, conn ipc.Conn, p contentmapper.CheckFileParams) (any, error) {
			observedWireDiagStart = p.Diagnostics[0].Start
			raw, err := conn.Call(ctx, contentmapper.MethodQueryType, contentmapper.QueryTypeParams{
				FileName:       p.FileName,
				ProjectHandle:  p.ProjectHandle,
				Kind:           contentmapper.QueryTypeKindTypeAtOffset,
				Offset:         6, // UTF-16 offset of 'c'
				OriginalOffset: true,
			})
			if err != nil {
				return nil, err
			}
			var q contentmapper.QueryTypeResult
			if err := json.Unmarshal(raw, &q); err != nil {
				return nil, err
			}
			return contentmapper.CheckFileResult{
				Diagnostics: []contentmapper.CheckFileDiagnostic{{
					Code:        8001,
					Start:       6, // UTF-16 offset of "const"
					Length:      5,
					MessageText: q.TypeString,
					Fixes: []contentmapper.DiagnosticFix{{
						Description: "change to let",
						Edits: []contentmapper.TextEdit{{
							Start:   6, // UTF-16 offset of "const"
							Length:  5,
							NewText: "let",
						}},
					}},
				}},
			}, nil
		},
	}

	host := contentmapper.NewHost(t.Context(), spawnBidirectionalMapper(t, mapperImpl), locale.Default)
	defer host.Close()

	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{Package: "utf16-mapper", Extensions: []string{".ts"}, Directive: "@u"},
		Manifest: contentmapper.Manifest{
			Name:         "utf16-mapper",
			Version:      "1.0.0",
			Exec:         []string{"node", "mapper.js"},
			Capabilities: []string{contentmapper.CapabilityCheck},
		},
	}
	project := host.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/repo/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: &core.CompilerOptions{},
	})
	defer project.Close()

	res, err := project.CheckFile(mapper, contentmapper.CheckFileRequest{
		FileName:     "/repo/a.ts",
		OriginalText: original,
		Diagnostics: []contentmapper.CheckDiagnostic{{
			Index:       0,
			Code:        2322,
			Start:       8, // UTF-8 byte offset of "const"
			Length:      5,
			MessageText: "type mismatch",
			Category:    "error",
		}},
	}, func(_ context.Context, params contentmapper.QueryTypeParams) (contentmapper.QueryTypeResult, error) {
		observedQueryOffset = params.Offset
		return contentmapper.QueryTypeResult{Found: true, TypeString: "number"}, nil
	})
	assert.NilError(t, err)
	assert.Equal(t, observedWireDiagStart, 6) // converted to UTF-16 for mapper
	assert.Equal(t, observedQueryOffset, 8)   // normalized back to UTF-8 for checker
	assert.Equal(t, res.Diagnostics[0].Start, 8)
	assert.Equal(t, res.Diagnostics[0].Length, 5)
	assert.Equal(t, res.Diagnostics[0].Fixes[0].Edits[0].Start, 8)
	assert.Equal(t, res.Diagnostics[0].Fixes[0].Edits[0].Length, 5)
}
