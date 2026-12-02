package emitplugin_test

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/emitplugin"
	"github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type funcTransform struct {
	name string
	fn   func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error)
}

func (f funcTransform) Name() string { return f.name }

func (f funcTransform) TransformOutput(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
	return f.fn(ctx, output)
}

func registerForTest(t *testing.T, tr emitplugin.EmitTransform) {
	t.Helper()
	emitplugin.Register(tr)
	t.Cleanup(func() {
		emitplugin.Unregister(tr.Name())
	})
}

func parseConfig(t *testing.T, files map[string]string) (*tsoptions.ParsedCommandLine, map[tspath.RootedFilePath]string, *compiler.Program) {
	t.Helper()
	fs := vfstest.FromMap(files, tspath.CaseSensitive)
	fs = bundled.WrapFS(fs)

	config, readErrors := tsoptions.GetParsedCommandLineOfConfigFile(
		"/project/tsconfig.json",
		&core.CompilerOptions{},
		nil,
		fs,
		nil,
	)
	if len(readErrors) != 0 {
		t.Fatalf("unexpected config read errors: %v", readErrors)
	}
	host := compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)
	program := compiler.NewProgram(compiler.ProgramOptions{
		Config: config,
		Host:   host,
	})
	written := map[tspath.RootedFilePath]string{}
	return config, written, program
}

func emitProgram(t *testing.T, program *compiler.Program, emitOnly compiler.EmitOnly) (*compiler.EmitResult, map[tspath.RootedFilePath]string) {
	t.Helper()
	written := map[tspath.RootedFilePath]string{}
	res := program.Emit(context.Background(), compiler.EmitOptions{
		EmitOnly: emitOnly,
		WriteFile: func(fileName tspath.RootedFilePath, text string, data *compiler.WriteFileData) error {
			written[fileName] = text
			return nil
		},
	})
	return res, written
}

func TestTsConfigParseEmitTransforms(t *testing.T) {
	t.Run("compilerOptions emitTransforms with options and enabled flags", func(t *testing.T) {
		tsconfig := `{
			"compilerOptions": {
				"target": "es2022",
				"module": "esnext",
				"emitTransforms": [
					{
						"name": "clean-dts",
						"options": {
							"stripPrefix": "__Internal",
							"nested": { "depth": 2, "tags": ["a", "b"] }
						},
						"enabled": true
					},
					{
						"name": "sibling-runtime",
						"enabled": false
					},
					{
						"name": "default-enabled"
					}
				]
			},
			"files": ["src/index.ts"]
		}`
		config, _, _ := parseConfig(t, map[string]string{
			"/project/tsconfig.json": tsconfig,
			"/project/src/index.ts":  "export const x = 1;",
		})
		if len(config.Errors) != 0 {
			t.Fatalf("unexpected config errors: %v", config.Errors)
		}

		got := config.CompilerOptions().EmitTransforms
		if len(got) != 3 {
			t.Fatalf("expected 3 emitTransforms, got %d: %#v", len(got), got)
		}

		if got[0].Name != "clean-dts" || got[0].Enabled == nil || !*got[0].Enabled || !got[0].IsEnabled() {
			t.Fatalf("unexpected entry 0: %#v", got[0])
		}
		wantOpts := map[string]any{
			"stripPrefix": "__Internal",
			"nested": map[string]any{
				"depth": float64(2),
				"tags":  []any{"a", "b"},
			},
		}
		if !reflect.DeepEqual(got[0].Options, wantOpts) {
			t.Fatalf("entry 0 options mismatch:\ngot:  %#v\nwant: %#v", got[0].Options, wantOpts)
		}

		if got[1].Name != "sibling-runtime" || got[1].Enabled == nil || *got[1].Enabled || got[1].IsEnabled() {
			t.Fatalf("unexpected entry 1: %#v", got[1])
		}

		if got[2].Name != "default-enabled" || got[2].Enabled != nil || !got[2].IsEnabled() {
			t.Fatalf("unexpected entry 2: %#v", got[2])
		}

		// Verify --showConfig round-trip preserves emitTransforms.
		shown, err := json.Marshal(tsoptions.ConvertToTSConfig(config, "/project/tsconfig.json"))
		if err != nil {
			t.Fatalf("showConfig marshal failed: %v", err)
		}
		again, _, _ := parseConfig(t, map[string]string{
			"/project/tsconfig.json": string(shown),
			"/project/src/index.ts":  "export const x = 1;",
		})
		if len(again.Errors) != 0 {
			t.Fatalf("showConfig round-trip errors: %v", again.Errors)
		}
		if !core.EmitTransformConfigsEqual(again.CompilerOptions().EmitTransforms, got) {
			t.Fatalf("showConfig round-trip mismatch:\ngot:  %#v\nwant: %#v", again.CompilerOptions().EmitTransforms, got)
		}
	})

	t.Run("top-level emitTransforms and extends inheritance", func(t *testing.T) {
		base := `{
			"emitTransforms": [
				{ "name": "from-base", "options": { "flag": true } }
			]
		}`
		child := `{
			"extends": "./base.json",
			"files": ["src/index.ts"]
		}`
		config, _, _ := parseConfig(t, map[string]string{
			"/project/base.json":     base,
			"/project/tsconfig.json": child,
			"/project/src/index.ts":  "export const x = 1;",
		})
		if len(config.Errors) != 0 {
			t.Fatalf("unexpected config errors: %v", config.Errors)
		}
		got := config.CompilerOptions().EmitTransforms
		if len(got) != 1 || got[0].Name != "from-base" || got[0].Options["flag"] != true {
			t.Fatalf("expected inherited top-level emitTransforms, got %#v", got)
		}

		// CompilerOptionsAffectEmit detects differences in EmitTransforms.
		if !tsoptions.CompilerOptionsAffectEmit(&core.CompilerOptions{}, config.CompilerOptions()) {
			t.Fatal("expected CompilerOptionsAffectEmit to report true when EmitTransforms changed")
		}
	})

	t.Run("validation errors on malformed emitTransforms entries", func(t *testing.T) {
		for _, tc := range []struct {
			name     string
			tsconfig string
		}{
			{
				name:     "not an array",
				tsconfig: `{"compilerOptions":{"emitTransforms":"bad"},"files":["src/index.ts"]}`,
			},
			{
				name:     "missing name",
				tsconfig: `{"compilerOptions":{"emitTransforms":[{}]},"files":["src/index.ts"]}`,
			},
			{
				name:     "empty name",
				tsconfig: `{"compilerOptions":{"emitTransforms":[{"name":""}]},"files":["src/index.ts"]}`,
			},
			{
				name:     "invalid options type",
				tsconfig: `{"compilerOptions":{"emitTransforms":[{"name":"x","options":"nope"}]},"files":["src/index.ts"]}`,
			},
			{
				name:     "invalid enabled type",
				tsconfig: `{"compilerOptions":{"emitTransforms":[{"name":"x","enabled":"yes"}]},"files":["src/index.ts"]}`,
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				config, _, _ := parseConfig(t, map[string]string{
					"/project/tsconfig.json": tc.tsconfig,
					"/project/src/index.ts":  "export const x = 1;",
				})
				if len(config.Errors) == 0 {
					t.Fatalf("expected validation diagnostics for %s, got none", tc.name)
				}
			})
		}
	})
}

func TestRewriteEmittedDtsDeclarations(t *testing.T) {
	const pluginName = "test-clean-dts"
	var sawCheckerType string
	var dtsCalls int32

	registerForTest(t, funcTransform{
		name: pluginName,
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			if output.Kind != emitplugin.OutputKindDTS {
				return nil, nil
			}
			atomic.AddInt32(&dtsCalls, 1)

			if output.SourceFile == nil {
				return nil, errors.New("expected non-nil SourceFile")
			}
			if output.Checker == nil {
				return nil, errors.New("expected non-nil Checker")
			}
			if output.Options == nil {
				return nil, errors.New("expected non-nil Options")
			}

			// Verify the post-check Checker can resolve exported symbols from SourceFile.
			if sym := output.SourceFile.Symbol; sym != nil {
				for _, exp := range output.Checker.GetExportsOfModule(sym) {
					if exp.Name() == "greet" {
						sawCheckerType = output.Checker.TypeToString(output.Checker.GetTypeOfSymbol(exp))
					}
				}
			}

			prefix, _ := ctx.TransformOptions["stripPrefix"].(string)
			var kept []string
			for _, line := range strings.Split(output.Content, "\n") {
				if prefix != "" && strings.Contains(line, prefix) {
					continue
				}
				kept = append(kept, line)
			}
			output.Content = "// cleaned by " + pluginName + "\n" + strings.Join(kept, "\n")
			return nil, nil
		},
	})

	tsconfig := `{
		"compilerOptions": {
			"target": "es2022",
			"module": "esnext",
			"declaration": true,
			"outDir": "./dist",
			"rootDir": "./src",
			"emitTransforms": [
				{
					"name": "test-clean-dts",
					"options": { "stripPrefix": "__InternalHelper" }
				}
			]
		},
		"files": ["src/index.ts"]
	}`
	src := `export type __InternalHelper<T> = { readonly __brand: T };
export function greet(name: string): string {
	return "hello " + name;
}
`
	config, _, program := parseConfig(t, map[string]string{
		"/project/tsconfig.json": tsconfig,
		"/project/src/index.ts":  src,
	})
	if len(config.Errors) != 0 {
		t.Fatalf("unexpected config errors: %v", config.Errors)
	}

	res, written := emitProgram(t, program, compiler.EmitAll)
	if len(res.Diagnostics) != 0 {
		t.Fatalf("unexpected emit diagnostics: %v", res.Diagnostics)
	}
	if atomic.LoadInt32(&dtsCalls) != 1 {
		t.Fatalf("expected 1 dts transform call, got %d", dtsCalls)
	}
	if !strings.Contains(sawCheckerType, "string") {
		t.Fatalf("expected Checker to resolve greet type containing string, got %q", sawCheckerType)
	}

	dtsPath := tspath.RootedFilePath("/project/dist/index.d.ts")
	dtsText, ok := written[dtsPath]
	if !ok {
		t.Fatalf("expected %s to be emitted, got keys %v", dtsPath, written)
	}
	if !strings.HasPrefix(dtsText, "// cleaned by test-clean-dts\n") {
		t.Fatalf("expected banner in rewritten .d.ts, got:\n%s", dtsText)
	}
	if strings.Contains(dtsText, "__InternalHelper") {
		t.Fatalf("expected __InternalHelper to be stripped from .d.ts, got:\n%s", dtsText)
	}
	if !strings.Contains(dtsText, "export declare function greet(name: string): string;") {
		t.Fatalf("expected public greet declaration preserved, got:\n%s", dtsText)
	}

	jsPath := tspath.RootedFilePath("/project/dist/index.js")
	jsText, ok := written[jsPath]
	if !ok {
		t.Fatalf("expected %s to be emitted", jsPath)
	}
	if strings.Contains(jsText, "// cleaned by") {
		t.Fatalf("expected JS output to be untouched by dts-only transform, got:\n%s", jsText)
	}
}

func TestEmitExtraSiblingFileAlongsideJS(t *testing.T) {
	const pluginName = "test-sibling-module"

	registerForTest(t, funcTransform{
		name: pluginName,
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			if output.Kind != emitplugin.OutputKindJS {
				return nil, nil
			}
			suffix, _ := ctx.TransformOptions["suffix"].(string)
			if suffix == "" {
				suffix = ".sidecar.js"
			}
			base := strings.TrimSuffix(output.Path.BaseName(), ".js")
			siblingPath := output.Path.Directory().ResolveFile(base + suffix)
			output.Content = strings.TrimRight(output.Content, "\n") + "\nexport * from \"./" + base + suffix + "\";\n"
			return []emitplugin.ExtraFile{
				{
					Path:    siblingPath,
					Content: "export const __companion = true;\n",
				},
			}, nil
		},
	})

	tsconfig := `{
		"compilerOptions": {
			"target": "es2022",
			"module": "esnext",
			"outDir": "./dist",
			"rootDir": "./src",
			"emitTransforms": [
				{
					"name": "test-sibling-module",
					"options": { "suffix": ".inline.js" }
				}
			]
		},
		"files": ["src/app.ts"]
	}`
	config, _, program := parseConfig(t, map[string]string{
		"/project/tsconfig.json": tsconfig,
		"/project/src/app.ts":    "export const version = 42;\n",
	})
	if len(config.Errors) != 0 {
		t.Fatalf("unexpected config errors: %v", config.Errors)
	}

	res, written := emitProgram(t, program, compiler.EmitAll)
	if len(res.Diagnostics) != 0 {
		t.Fatalf("unexpected emit diagnostics: %v", res.Diagnostics)
	}

	jsPath := tspath.RootedFilePath("/project/dist/app.js")
	siblingPath := tspath.RootedFilePath("/project/dist/app.inline.js")

	jsText, ok := written[jsPath]
	if !ok {
		t.Fatalf("expected primary JS %s to be emitted", jsPath)
	}
	if !strings.Contains(jsText, `export * from "./app.inline.js";`) {
		t.Fatalf("expected primary JS to re-export sibling, got:\n%s", jsText)
	}

	siblingText, ok := written[siblingPath]
	if !ok {
		t.Fatalf("expected sibling file %s to be emitted, written=%v", siblingPath, written)
	}
	if siblingText != "export const __companion = true;\n" {
		t.Fatalf("unexpected sibling content: %q", siblingText)
	}

	if !slices.Contains(res.EmittedFiles, jsPath) || !slices.Contains(res.EmittedFiles, siblingPath) {
		t.Fatalf("expected EmitResult.EmittedFiles to contain both %s and %s, got %v", jsPath, siblingPath, res.EmittedFiles)
	}
}

func TestZeroEffectWhenNotConfiguredOrDisabled(t *testing.T) {
	const pluginName = "test-never-run"
	var calls int32

	registerForTest(t, funcTransform{
		name: pluginName,
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			atomic.AddInt32(&calls, 1)
			output.Content = "MUTATED"
			return []emitplugin.ExtraFile{{Path: "/project/dist/unexpected.js", Content: "bad"}}, nil
		},
	})

	cases := []struct {
		name     string
		tsconfig string
	}{
		{
			name: "not configured in tsconfig",
			tsconfig: `{
				"compilerOptions": {
					"target": "es2022",
					"module": "esnext",
					"declaration": true,
					"outDir": "./dist",
					"rootDir": "./src"
				},
				"files": ["src/index.ts"]
			}`,
		},
		{
			name: "explicitly disabled in tsconfig",
			tsconfig: `{
				"compilerOptions": {
					"target": "es2022",
					"module": "esnext",
					"declaration": true,
					"outDir": "./dist",
					"rootDir": "./src",
					"emitTransforms": [
						{ "name": "test-never-run", "enabled": false }
					]
				},
				"files": ["src/index.ts"]
			}`,
		},
		{
			name: "only unrelated transform configured",
			tsconfig: `{
				"compilerOptions": {
					"target": "es2022",
					"module": "esnext",
					"declaration": true,
					"outDir": "./dist",
					"rootDir": "./src",
					"emitTransforms": [
						{ "name": "some-other-unregistered-transform" }
					]
				},
				"files": ["src/index.ts"]
			}`,
		},
	}

	var baselineJS, baselineDTS string
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			atomic.StoreInt32(&calls, 0)
			config, _, program := parseConfig(t, map[string]string{
				"/project/tsconfig.json": tc.tsconfig,
				"/project/src/index.ts":  "export const answer: number = 42;\n",
			})
			if len(config.Errors) != 0 {
				t.Fatalf("unexpected config errors: %v", config.Errors)
			}
			res, written := emitProgram(t, program, compiler.EmitAll)
			if len(res.Diagnostics) != 0 {
				t.Fatalf("unexpected emit diagnostics: %v", res.Diagnostics)
			}
			if atomic.LoadInt32(&calls) != 0 {
				t.Fatalf("expected 0 transform calls, got %d", calls)
			}
			if len(written) != 2 {
				t.Fatalf("expected exactly 2 emitted files (js + d.ts), got %d: %v", len(written), written)
			}
			js := written["/project/dist/index.js"]
			dts := written["/project/dist/index.d.ts"]
			if strings.Contains(js, "MUTATED") || strings.Contains(dts, "MUTATED") {
				t.Fatal("output was unexpectedly mutated")
			}
			if i == 0 {
				baselineJS, baselineDTS = js, dts
			} else {
				if js != baselineJS || dts != baselineDTS {
					t.Fatalf("expected identical output to unconfigured baseline")
				}
			}
		})
	}
}

func TestChainedTransformsSourceMapAndErrorHandling(t *testing.T) {
	registerForTest(t, funcTransform{
		name: "test-step-1",
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			if output.Kind == emitplugin.OutputKindSourceMap {
				output.Content = strings.TrimSpace(output.Content) + "\n"
				return nil, nil
			}
			if output.Kind == emitplugin.OutputKindJS {
				output.Content = "/* step1 */\n" + output.Content
				return []emitplugin.ExtraFile{{
					Path:    output.Path.Directory().ResolveFile("step1.txt"),
					Content: "from-step-1",
				}}, nil
			}
			return nil, nil
		},
	})
	registerForTest(t, funcTransform{
		name: "test-step-2",
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			if output.Kind == emitplugin.OutputKindJS {
				if !strings.HasPrefix(output.Content, "/* step1 */\n") {
					return nil, errors.New("step2 did not see step1 output")
				}
				output.Content = "/* step2 */\n" + output.Content
				return []emitplugin.ExtraFile{{
					Path:    output.Path.Directory().ResolveFile("step2.txt"),
					Content: "from-step-2",
				}}, nil
			}
			return nil, nil
		},
	})

	tsconfig := `{
		"compilerOptions": {
			"target": "es2022",
			"module": "esnext",
			"sourceMap": true,
			"outDir": "./dist",
			"rootDir": "./src",
			"emitTransforms": [
				{ "name": "test-step-1" },
				{ "name": "test-step-2" }
			]
		},
		"files": ["src/index.ts"]
	}`
	_, _, program := parseConfig(t, map[string]string{
		"/project/tsconfig.json": tsconfig,
		"/project/src/index.ts":  "export const ok = true;\n",
	})
	res, written := emitProgram(t, program, compiler.EmitAll)
	if len(res.Diagnostics) != 0 {
		t.Fatalf("unexpected diagnostics: %v", res.Diagnostics)
	}
	if !strings.HasPrefix(written["/project/dist/index.js"], "/* step2 */\n/* step1 */\n") {
		t.Fatalf("expected chained prefix order, got:\n%s", written["/project/dist/index.js"])
	}
	if written["/project/dist/step1.txt"] != "from-step-1" || written["/project/dist/step2.txt"] != "from-step-2" {
		t.Fatalf("expected extra files from both chained transforms, got: %v", written)
	}
	if !strings.HasSuffix(written["/project/dist/index.js.map"], "\n") {
		t.Fatalf("expected sourcemap transform to run on OutputKindSourceMap")
	}

	// Error propagation from a failing transform.
	registerForTest(t, funcTransform{
		name: "test-failing",
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			return nil, errors.New("boom")
		},
	})
	errTsconfig := `{
		"compilerOptions": {
			"target": "es2022",
			"module": "esnext",
			"outDir": "./dist",
			"rootDir": "./src",
			"emitTransforms": [{ "name": "test-failing" }]
		},
		"files": ["src/index.ts"]
	}`
	_, _, errProg := parseConfig(t, map[string]string{
		"/project/tsconfig.json": errTsconfig,
		"/project/src/index.ts":  "export const ok = true;\n",
	})
	errRes, errWritten := emitProgram(t, errProg, compiler.EmitAll)
	if len(errRes.Diagnostics) == 0 || !strings.Contains(errRes.Diagnostics[0].String(), "boom") {
		t.Fatalf("expected diagnostic containing 'boom', got %v", errRes.Diagnostics)
	}
	if len(errWritten) != 0 {
		t.Fatalf("expected failing transform to abort write, got %v", errWritten)
	}
}

func TestBuilderSignatureSkipsExtraFiles(t *testing.T) {
	registerForTest(t, funcTransform{
		name: "test-dts-and-extra",
		fn: func(ctx emitplugin.EmitContext, output *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) {
			if output.Kind == emitplugin.OutputKindDTS {
				output.Content = "// sig\n" + output.Content
				return []emitplugin.ExtraFile{{
					Path:    output.Path.Directory().ResolveFile("extra.json"),
					Content: "{}",
				}}, nil
			}
			return nil, nil
		},
	})
	tsconfig := `{
		"compilerOptions": {
			"target": "es2022",
			"module": "esnext",
			"declaration": true,
			"outDir": "./dist",
			"rootDir": "./src",
			"emitTransforms": [{ "name": "test-dts-and-extra" }]
		},
		"files": ["src/index.ts"]
	}`
	_, _, program := parseConfig(t, map[string]string{
		"/project/tsconfig.json": tsconfig,
		"/project/src/index.ts":  "export const x = 1;\n",
	})
	res, written := emitProgram(t, program, compiler.EmitOnlyBuilderSignature)
	if len(res.Diagnostics) != 0 {
		t.Fatalf("unexpected diagnostics: %v", res.Diagnostics)
	}
	if _, hasExtra := written["/project/dist/extra.json"]; hasExtra {
		t.Fatal("EmitOnlyBuilderSignature must not write non-dts ExtraFile")
	}
	if !strings.HasPrefix(written["/project/dist/index.d.ts"], "// sig\n") {
		t.Fatalf("expected builder signature to reflect rewritten .d.ts, got:\n%s", written["/project/dist/index.d.ts"])
	}
}

func TestRegistryHelpers(t *testing.T) {
	registerForTest(t, funcTransform{
		name: "test-reg-helper",
		fn:   func(emitplugin.EmitContext, *emitplugin.EmitOutput) ([]emitplugin.ExtraFile, error) { return nil, nil },
	})
	if _, ok := emitplugin.Lookup("test-reg-helper"); !ok {
		t.Fatal("expected registered transform to be found via Lookup")
	}
	if !slices.Contains(emitplugin.Registered(), "test-reg-helper") {
		t.Fatal("expected Registered() to include test-reg-helper")
	}
	emitplugin.Unregister("test-reg-helper")
	if _, ok := emitplugin.Lookup("test-reg-helper"); ok {
		t.Fatal("expected unregistered transform to be absent")
	}
}
