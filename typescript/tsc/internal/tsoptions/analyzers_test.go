package tsoptions_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

func parseConfigFiles(t *testing.T, files map[string]string) *tsoptions.ParsedCommandLine {
	t.Helper()
	fs := vfstest.FromMap(files, tspath.CaseSensitive)
	parsed, errs := tsoptions.GetParsedCommandLineOfConfigFile(
		tspath.RootedFilePathFromNormalized("/project/tsconfig.json"),
		nil,
		nil,
		fs,
		nil,
	)
	assert.Equal(t, len(errs), 0)
	assert.Assert(t, parsed != nil)
	return parsed
}

func TestAnalyzerConfigParsing(t *testing.T) {
	t.Parallel()

	t.Run("top-level analyzers", func(t *testing.T) {
		t.Parallel()
		parsed := parseConfigFiles(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": { "strict": true },
				"analyzers": [
					{
						"name": "test-domain",
						"options": {
							"forbidCall": "Date.now",
							"nested": { "limit": 3, "tags": ["a", "b"] }
						}
					},
					{
						"name": "disabled-one",
						"enabled": false
					}
				],
				"files": ["index.ts"]
			}`,
			"/project/index.ts": "export const x = 1;",
		})
		assert.Equal(t, len(parsed.Errors), 0)
		analyzers := parsed.CompilerOptions().Analyzers
		assert.Equal(t, len(analyzers), 2)

		assert.Equal(t, analyzers[0].Name, "test-domain")
		assert.Assert(t, analyzers[0].Enabled == nil)
		assert.Assert(t, analyzers[0].IsEnabled())
		assert.Equal(t, analyzers[0].Options["forbidCall"], "Date.now")
		nested, ok := analyzers[0].Options["nested"].(map[string]any)
		assert.Assert(t, ok)
		assert.Equal(t, nested["limit"], float64(3))
		assert.DeepEqual(t, nested["tags"], []any{"a", "b"})

		assert.Equal(t, analyzers[1].Name, "disabled-one")
		assert.Assert(t, analyzers[1].Enabled != nil)
		assert.Assert(t, !analyzers[1].IsEnabled())
	})

	t.Run("compilerOptions analyzers", func(t *testing.T) {
		t.Parallel()
		parsed := parseConfigFiles(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": {
					"analyzers": [
						{ "name": "vibelang-effect", "enabled": true, "options": { "strict": true } }
					]
				},
				"files": ["index.ts"]
			}`,
			"/project/index.ts": "export const x = 1;",
		})
		assert.Equal(t, len(parsed.Errors), 0)
		analyzers := parsed.CompilerOptions().Analyzers
		assert.Equal(t, len(analyzers), 1)
		assert.Equal(t, analyzers[0].Name, "vibelang-effect")
		assert.Assert(t, analyzers[0].Enabled != nil && *analyzers[0].Enabled)
		assert.Equal(t, analyzers[0].Options["strict"], true)
	})

	t.Run("extends inheritance and null reset", func(t *testing.T) {
		t.Parallel()
		inherited := parseConfigFiles(t, map[string]string{
			"/project/base.json": `{
				"analyzers": [{ "name": "base-analyzer", "options": { "mode": "strict" } }]
			}`,
			"/project/tsconfig.json": `{
				"extends": "./base.json",
				"files": ["index.ts"]
			}`,
			"/project/index.ts": "export const x = 1;",
		})
		assert.Equal(t, len(inherited.Errors), 0)
		assert.Equal(t, len(inherited.CompilerOptions().Analyzers), 1)
		assert.Equal(t, inherited.CompilerOptions().Analyzers[0].Name, "base-analyzer")

		cleared := parseConfigFiles(t, map[string]string{
			"/project/base.json": `{
				"analyzers": [{ "name": "base-analyzer" }]
			}`,
			"/project/tsconfig.json": `{
				"extends": "./base.json",
				"analyzers": null,
				"files": ["index.ts"]
			}`,
			"/project/index.ts": "export const x = 1;",
		})
		assert.Equal(t, len(cleared.Errors), 0)
		assert.Assert(t, cleared.CompilerOptions().Analyzers == nil)
	})

	t.Run("omitted analyzers leaves nil", func(t *testing.T) {
		t.Parallel()
		parsed := parseConfigFiles(t, map[string]string{
			"/project/tsconfig.json": `{
				"compilerOptions": { "strict": true },
				"files": ["index.ts"]
			}`,
			"/project/index.ts": "export const x = 1;",
		})
		assert.Equal(t, len(parsed.Errors), 0)
		assert.Assert(t, parsed.CompilerOptions().Analyzers == nil)
	})
}

func TestAnalyzerConfigInvalidatesSemanticDiagnostics(t *testing.T) {
	t.Parallel()

	enabled := true
	disabled := false
	a := &core.CompilerOptions{
		Analyzers: []core.AnalyzerConfig{{
			Name:    "test-domain",
			Options: map[string]any{"forbidCall": "Date.now"},
			Enabled: &enabled,
		}},
	}
	same := &core.CompilerOptions{
		Analyzers: []core.AnalyzerConfig{{
			Name:    "test-domain",
			Options: map[string]any{"forbidCall": "Date.now"},
			Enabled: new(true),
		}},
	}
	assert.Assert(t, !tsoptions.CompilerOptionsAffectSemanticDiagnostics(a, same))
	assert.Assert(t, a.Equals(same))

	diffOpt := &core.CompilerOptions{
		Analyzers: []core.AnalyzerConfig{{
			Name:    "test-domain",
			Options: map[string]any{"forbidCall": "Math.random"},
			Enabled: &enabled,
		}},
	}
	assert.Assert(t, tsoptions.CompilerOptionsAffectSemanticDiagnostics(a, diffOpt))
	assert.Assert(t, !a.Equals(diffOpt))

	diffEnabled := &core.CompilerOptions{
		Analyzers: []core.AnalyzerConfig{{
			Name:    "test-domain",
			Options: map[string]any{"forbidCall": "Date.now"},
			Enabled: &disabled,
		}},
	}
	assert.Assert(t, tsoptions.CompilerOptionsAffectSemanticDiagnostics(a, diffEnabled))
	assert.Assert(t, tsoptions.CompilerOptionsAffectSemanticDiagnostics(a, &core.CompilerOptions{}))
}
