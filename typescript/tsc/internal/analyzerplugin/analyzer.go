// Package analyzerplugin defines the generalized tsconfig-configured post-check
// analyzer and diagnostic remapper seam.
//
// Language packs (such as vibelang-effect, vibelang-smithers, tevmlang) register
// an Analyzer by name via Register and activate only when listed and enabled in
// tsconfig.json's "analyzers" array.
package analyzerplugin

import (
	"context"
	"slices"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
)

// Context provides full post-check type information, compiler options, per-analyzer
// tsconfig options, and the content-mapper SpanMap (nil when the file was not
// content-mapped) to an Analyzer plugin.
type Context struct {
	Context         context.Context
	Program         checker.Program
	Checker         *checker.Checker
	Options         *core.CompilerOptions
	AnalyzerOptions map[string]any
	SpanMap         *spanmap.SpanMap
}

// MapVirtualSpan maps a virtual source range back to original source coordinates
// when the file is content-mapped. For non-content-mapped files it returns loc
// unchanged with spanmap.FidelityExact.
func (c Context) MapVirtualSpan(loc core.TextRange) (core.TextRange, spanmap.Fidelity) {
	if c.SpanMap == nil {
		return loc, spanmap.FidelityExact
	}
	return c.SpanMap.VirtualToOriginalSpan(loc)
}

// Analyzer is a post-check semantic analyzer and diagnostic remapper plugin.
type Analyzer interface {
	// Name returns the unique identifier matched against tsconfig.json's "analyzers" entries.
	Name() string
	// CheckFile performs type-aware post-check analysis on file and returns any
	// additional domain diagnostics.
	CheckFile(ctx Context, file *ast.SourceFile) []*ast.Diagnostic
	// RewriteDiagnostics filters or rewrites raw TypeScript diagnostics on file
	// (including remapping virtual-TS diagnostics into domain diagnostics using SpanMap).
	RewriteDiagnostics(ctx Context, file *ast.SourceFile, diags []*ast.Diagnostic) []*ast.Diagnostic
}

var (
	registryMu sync.RWMutex
	registry   = make(map[string]Analyzer)
)

// Register registers an Analyzer plugin by its Name.
// Calling Register with a nil analyzer or empty name panics.
func Register(a Analyzer) {
	if a == nil {
		panic("analyzerplugin: Register called with nil Analyzer")
	}
	name := a.Name()
	if name == "" {
		panic("analyzerplugin: Register called with empty Analyzer name")
	}
	registryMu.Lock()
	defer registryMu.Unlock()
	registry[name] = a
}

// Unregister removes a registered Analyzer by name. Primarily useful for tests.
func Unregister(name string) {
	registryMu.Lock()
	defer registryMu.Unlock()
	delete(registry, name)
}

// Lookup returns the registered Analyzer for name, if any.
func Lookup(name string) (Analyzer, bool) {
	registryMu.RLock()
	defer registryMu.RUnlock()
	a, ok := registry[name]
	return a, ok
}

// Registered returns the sorted names of all currently registered Analyzers.
func Registered() []string {
	registryMu.RLock()
	defer registryMu.RUnlock()
	names := make([]string, 0, len(registry))
	for name := range registry {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

type activeAnalyzer struct {
	analyzer Analyzer
	options  map[string]any
}

func resolveActive(configs []core.AnalyzerConfig) []activeAnalyzer {
	if len(configs) == 0 {
		return nil
	}
	registryMu.RLock()
	defer registryMu.RUnlock()
	var active []activeAnalyzer
	for _, cfg := range configs {
		if cfg.Name == "" || !cfg.IsEnabled() {
			continue
		}
		if a, ok := registry[cfg.Name]; ok {
			active = append(active, activeAnalyzer{
				analyzer: a,
				options:  cfg.Options,
			})
		}
	}
	return active
}

// Run executes all analyzers configured and enabled in program.Options().Analyzers
// against file: first RewriteDiagnostics on diags, then CheckFile to collect
// additional domain diagnostics. When no analyzers are configured or active, it
// returns diags unchanged with zero overhead.
func Run(
	ctx context.Context,
	program checker.Program,
	c *checker.Checker,
	file *ast.SourceFile,
	diags []*ast.Diagnostic,
) []*ast.Diagnostic {
	if program == nil || file == nil {
		return diags
	}
	opts := program.Options()
	if opts == nil || len(opts.Analyzers) == 0 {
		return diags
	}
	if ctx != nil && ctx.Err() != nil {
		return diags
	}

	active := resolveActive(opts.Analyzers)
	if len(active) == 0 {
		return diags
	}

	spanMap := file.SpanMap()
	out := diags
	for _, entry := range active {
		if ctx != nil && ctx.Err() != nil {
			return out
		}
		actx := Context{
			Context:         ctx,
			Program:         program,
			Checker:         c,
			Options:         opts,
			AnalyzerOptions: entry.options,
			SpanMap:         spanMap,
		}
		out = entry.analyzer.RewriteDiagnostics(actx, file, out)
	}
	for _, entry := range active {
		if ctx != nil && ctx.Err() != nil {
			return out
		}
		actx := Context{
			Context:         ctx,
			Program:         program,
			Checker:         c,
			Options:         opts,
			AnalyzerOptions: entry.options,
			SpanMap:         spanMap,
		}
		if extra := entry.analyzer.CheckFile(actx, file); len(extra) > 0 {
			out = append(out, extra...)
		}
	}
	return out
}
