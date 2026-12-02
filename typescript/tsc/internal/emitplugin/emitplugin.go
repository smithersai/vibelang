// Package emitplugin provides a generalized, tsconfig.json-configured
// post-check emit and declaration transform seam for tsgo.
//
// Language plugins register named EmitTransform implementations with Register.
// Registered transforms activate ONLY when explicitly configured (and enabled)
// in tsconfig.json's "emitTransforms" array.
package emitplugin

import (
	"fmt"
	"maps"
	"slices"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// OutputKind classifies an emitted compiler artifact passed to EmitTransform.
type OutputKind string

const (
	OutputKindJS        OutputKind = "js"
	OutputKindDTS       OutputKind = "dts"
	OutputKindSourceMap OutputKind = "sourcemap"
)

// ExtraFile describes an additional companion or virtual sibling file emitted
// alongside a primary compiler output.
type ExtraFile struct {
	Path    tspath.RootedFilePath
	Content string
}

// EmitContext carries per-plugin configuration and compilation host context
// into EmitTransform.TransformOutput.
type EmitContext struct {
	// Config is the matching tsconfig.json emitTransforms entry for this plugin.
	Config core.EmitTransformConfig
	// TransformOptions is Config.Options (the plugin's "options" map in tsconfig.json).
	TransformOptions map[string]any
	// CompilerOptions is the active compilation's CompilerOptions.
	CompilerOptions *core.CompilerOptions
	// BaseDirectory is the compilation's base directory, if available.
	BaseDirectory tspath.RootedDirectoryPath
	// CaseSensitivity is the host filesystem's case sensitivity.
	CaseSensitivity tspath.CaseSensitivity
}

// EmitOutput represents an emitted file about to be written by the compiler.
// Plugins may mutate Path and Content in place to rewrite emitted JS, .d.ts,
// or sourcemap outputs.
type EmitOutput struct {
	Path       tspath.RootedFilePath
	Kind       OutputKind
	Content    string
	SourceFile *ast.SourceFile
	Checker    *checker.Checker
	Options    *core.CompilerOptions
}

// EmitTransform is implemented by post-check emit and declaration plugins.
type EmitTransform interface {
	// Name returns the unique identifier matched against tsconfig.json "emitTransforms"[].name.
	Name() string
	// TransformOutput inspects or rewrites output in place and optionally returns
	// additional sibling files to write alongside it.
	TransformOutput(ctx EmitContext, output *EmitOutput) ([]ExtraFile, error)
}

var (
	registryMu sync.RWMutex
	registry   = map[string]EmitTransform{}
)

// Register registers t under t.Name(). Registered transforms remain inactive
// until enabled in tsconfig.json's "emitTransforms".
func Register(t EmitTransform) {
	if t == nil {
		panic("emitplugin.Register: nil EmitTransform")
	}
	name := t.Name()
	if name == "" {
		panic("emitplugin.Register: EmitTransform has empty name")
	}
	registryMu.Lock()
	defer registryMu.Unlock()
	registry[name] = t
}

// Unregister removes the named EmitTransform from the registry.
func Unregister(name string) {
	registryMu.Lock()
	defer registryMu.Unlock()
	delete(registry, name)
}

// Lookup returns the registered EmitTransform for name, if any.
func Lookup(name string) (EmitTransform, bool) {
	registryMu.RLock()
	defer registryMu.RUnlock()
	t, ok := registry[name]
	return t, ok
}

// Registered returns the sorted names of all currently registered EmitTransforms.
func Registered() []string {
	registryMu.RLock()
	defer registryMu.RUnlock()
	return slices.Sorted(maps.Keys(registry))
}

// Apply runs every registered, enabled EmitTransform configured in
// output.Options.EmitTransforms in declaration order.
// When no emitTransforms are configured, Apply is a zero-allocation no-op.
func Apply(ctx EmitContext, output *EmitOutput) ([]ExtraFile, error) {
	if output == nil || output.Options == nil || len(output.Options.EmitTransforms) == 0 {
		return nil, nil
	}

	var allExtras []ExtraFile
	for _, cfg := range output.Options.EmitTransforms {
		if !cfg.IsEnabled() {
			continue
		}
		t, ok := Lookup(cfg.Name)
		if !ok {
			continue
		}
		pluginCtx := ctx
		pluginCtx.Config = cfg
		pluginCtx.TransformOptions = cfg.Options
		pluginCtx.CompilerOptions = output.Options

		extras, err := t.TransformOutput(pluginCtx, output)
		if err != nil {
			return nil, fmt.Errorf("emit transform %q: %w", cfg.Name, err)
		}
		for _, extra := range extras {
			if extra.Path == "" {
				return nil, fmt.Errorf("emit transform %q: extra file has empty path", cfg.Name)
			}
			allExtras = append(allExtras, extra)
		}
	}
	return allExtras, nil
}
