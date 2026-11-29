package vibelang

import (
	"maps"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/module"
)

// The experimental gate (VIP-30, clarified 2026-11-11). What is built from an
// open proposal compiles only in a project whose config names the proposal's
// feature in vibe.experimental. The parse never changes, so the formatter and
// the language server read the same tree with or without the opt-in; the
// gate is this one checker diagnostic, reported once per file at the first
// gated use. Without the opt-in the durable checks (EK5502 to EK5509, the
// boundary EK2109, and VIP-58's EK5801) do not run, so a well-formed file gets
// EK3013 alone.

// EK3013: experimental code without its opt-in. {0} is the use, {1} the open
// proposal, {2} the feature name.
var EK3013 = message(3013, errorCategory, "{0} comes from the open proposal {1} and is experimental. Opt in with \"vibe\": { \"experimental\": [\"{2}\"] } in tsconfig.json or vibe.config.json.")

func init() {
	registerDiagnostic(EK3013)
	fileChecks = append(fileChecks, checkExperimentalGate)
}

// gatedModules are the Experimental.X runtime modules built from the open
// built-in set, with the proposal each comes from. VIP-33's platform modules
// (Experimental.FileSystem, Process, Crypto, …) are core and not listed.
var gatedModuleNames = []string{"Durable", "Eval", "Fuzz", "FuzzSimulation", "Human", "Memory", "Patterns", "Scorer", "Test"}

var gatedModules = map[string]string{
	"Durable":        "VIP-60",
	"Human":          "VIP-56",
	"Eval":           "VIP-69",
	"Scorer":         "VIP-69",
	"Memory":         "VIP-66",
	"Fuzz":           "VIP-70",
	"FuzzSimulation": "VIP-70",
	"Test":           "VIP-71",
	"Patterns":       "VIP-73",
}

// gatedHelpers are the runtime exports that task and workflow declarations
// lower to (VIP-55).
var gatedHelpers = []string{"$task", "$workflow", "$handoff"}

// gatedTarget is what a resolved gated symbol is called in EK3013.
type gatedTarget struct{ use, proposal string }

// gateIndex holds resolved gated symbols, module namespace types,
// Experimental namespace types, and gated declaration files for a check pass.
type gateIndex struct {
	symbols     map[*ast.Symbol]gatedTarget
	moduleTypes map[*checker.Type]gatedTarget
	expTypes    map[*checker.Type]bool
	gatedFiles  map[string]gatedTarget
}

func newGateIndex() *gateIndex {
	return &gateIndex{
		symbols:     map[*ast.Symbol]gatedTarget{},
		moduleTypes: map[*checker.Type]gatedTarget{},
		expTypes:    map[*checker.Type]bool{},
		gatedFiles:  map[string]gatedTarget{},
	}
}

func (g *gateIndex) clone() *gateIndex {
	return &gateIndex{
		symbols:     maps.Clone(g.symbols),
		moduleTypes: maps.Clone(g.moduleTypes),
		expTypes:    maps.Clone(g.expTypes),
		gatedFiles:  maps.Clone(g.gatedFiles),
	}
}

// gatedName reports whether name can step to a gated target.
func gatedName(name string) bool {
	return gatedModules[name] != "" || slices.Contains(gatedHelpers, name)
}

// experimentalOn reports whether the project that owns file opts in to
// feature (core.VibeExperimentalFeatures).
func experimentalOn(c *checker.Checker, file *ast.SourceFile, feature string) bool {
	options := optionsFor(c, file)
	return options != nil && options.VibeLang != nil && slices.Contains(options.VibeLang.Experimental, feature)
}

// builtinsOn is experimentalOn for the built-in set, VIPs 55 to 73.
func builtinsOn(c *checker.Checker, file *ast.SourceFile) bool {
	return experimentalOn(c, file, core.VibeExperimentalBuiltins)
}

func checkExperimentalGate(c *checker.Checker, file *ast.SourceFile) {
	if !isVibeLangFile(file) || file.IsDeclarationFile || builtinsOn(c, file) {
		return
	}
	idx := fileGateIndex(c, file)
	var site *ast.Node
	var target gatedTarget
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if site != nil {
			return true
		}
		if s, t, ok := gatedNode(c, file, idx, node); ok {
			site, target = s, t
			return true
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	if site != nil {
		report(c, site, EK3013, target.use, target.proposal, core.VibeExperimentalBuiltins)
	}
}

func gatedNode(c *checker.Checker, file *ast.SourceFile, idx *gateIndex, node *ast.Node) (*ast.Node, gatedTarget, bool) {
	switch {
	case durableKind(node) != "" && len(node.Arguments()) > 0:
		return node.Arguments()[0], gatedTarget{"A `" + durableKind(node) + "` declaration", "VIP-55"}, true
	case ast.IsImportDeclaration(node) || ast.IsExportDeclaration(node):
		if t, ok := gatedImport(c, file, node); ok {
			return node.ModuleSpecifier(), t, true
		}
	case ast.IsImportCall(node) && len(node.Arguments()) > 0 && ast.IsStringLiteralLike(node.Arguments()[0]):
		specifier := node.Arguments()[0]
		if t, ok := gatedSpecifierTarget(c, file, specifier); ok {
			return specifier, t, true
		}
	case ast.IsLiteralImportTypeNode(node):
		specifier := node.AsImportTypeNode().Argument.AsLiteralTypeNode().Literal
		if t, ok := gatedSpecifierTarget(c, file, specifier); ok {
			return specifier, t, true
		}
	case ast.IsImportSpecifier(node):
		if t, ok := lookupGated(c, idx, node.Symbol()); ok {
			return node, t, true
		}
	case ast.IsExportSpecifier(node):
		if t, ok := lookupGated(c, idx, c.GetSymbolAtLocation(node.PropertyNameOrName())); ok {
			return node, t, true
		}
	default:
		if t, ok := gatedReference(c, idx, node); ok {
			return node, t, true
		}
		if t, ok := gatedTypeNode(c, idx, node); ok {
			return node, t, true
		}
	}
	return nil, gatedTarget{}, false
}

type gateStateKey struct{}

// fileGateIndex returns the gated runtime index reachable by file, combining
// the shared program-wide index with file's prelude Experimental and runtime.
func fileGateIndex(c *checker.Checker, file *ast.SourceFile) *gateIndex {
	shared := c.ExtensionState(gateStateKey{}, func() any { return programGateIndex(c) }).(*gateIndex)
	idx := shared.clone()
	state := preludeStateOf(c)
	if namespace := preludeSymbol(c, state, file, "Experimental"); namespace != nil {
		addNamespaceTargets(c, idx, c.SkipAlias(namespace))
	}
	if runtimeMod := runtimeModuleSymbol(c, state, file); runtimeMod != nil {
		addRootTargets(c, idx, runtimeMod)
	}
	return idx
}

func programGateIndex(c *checker.Checker) *gateIndex {
	idx := newGateIndex()
	program := c.Program()
	for _, sf := range program.SourceFiles() {
		fileName := string(sf.FileName())
		if mod := gatedModuleFromFileName(fileName); mod != "" {
			target := gatedTarget{"`Experimental." + mod + "`", gatedModules[mod]}
			idx.gatedFiles[fileName] = target
			if sym := c.GetSymbolOfDeclaration(sf.AsNode()); sym != nil {
				addGatedSymbol(c, idx, sym, target)
			}
		}
	}
	for _, resolutions := range program.GetResolvedModules() {
		for key, resolved := range resolutions {
			addResolvedGateModule(c, idx, key.Name, resolved)
		}
	}
	return idx
}

func addResolvedGateModule(c *checker.Checker, idx *gateIndex, name string, resolved *module.ResolvedModule) {
	if !resolved.IsResolved() {
		return
	}
	subpath := gatedSubpath(name)
	isRoot := isRuntimeRootSpecifier(name)
	if !isRoot && name != "vibelang-runtime/experimental" && subpath == "" {
		return
	}
	moduleFile := c.Program().GetSourceFileForResolvedModule(resolved)
	if moduleFile == nil {
		return
	}
	modSym := c.GetSymbolOfDeclaration(moduleFile.AsNode())
	if modSym == nil {
		return
	}
	switch {
	case subpath != "":
		target := gatedTarget{"`Experimental." + subpath + "`", gatedModules[subpath]}
		idx.gatedFiles[string(moduleFile.FileName())] = target
		addGatedSymbol(c, idx, modSym, target)
	case isRoot:
		addRootTargets(c, idx, modSym)
	default:
		addNamespaceTargets(c, idx, modSym)
	}
}

func addGatedSymbol(c *checker.Checker, idx *gateIndex, symbol *ast.Symbol, target gatedTarget) {
	if symbol == nil {
		return
	}
	resolved := c.SkipAlias(symbol)
	idx.symbols[resolved] = target
	if t := c.GetTypeOfSymbol(resolved); t != nil && t != c.GetErrorType() {
		idx.moduleTypes[t] = target
	}
	if fileName := moduleFileName(resolved); fileName != "" {
		idx.gatedFiles[fileName] = target
	}
}

// addNamespaceTargets adds the gated members of namespace, the Experimental
// namespace or the module vibelang-runtime/experimental.
func addNamespaceTargets(c *checker.Checker, idx *gateIndex, namespace *ast.Symbol) {
	namespaceType := c.GetTypeOfSymbol(namespace)
	if namespaceType != nil {
		idx.expTypes[namespaceType] = true
	}
	for name, proposal := range gatedModules {
		if member := c.GetPropertyOfType(namespaceType, name); member != nil {
			addGatedSymbol(c, idx, member, gatedTarget{"`Experimental." + name + "`", proposal})
		}
	}
}

// addRootTargets adds the gated exports of a runtime root/internal module:
// the members of its Experimental export and its durable helpers.
func addRootTargets(c *checker.Checker, idx *gateIndex, modSym *ast.Symbol) {
	if namespace := c.TryGetMemberInModuleExports("Experimental", modSym); namespace != nil {
		addNamespaceTargets(c, idx, c.SkipAlias(namespace))
	}
	for _, name := range gatedHelpers {
		if helper := c.TryGetMemberInModuleExports(name, modSym); helper != nil {
			resolved := c.SkipAlias(helper)
			idx.symbols[resolved] = gatedTarget{"`" + name + "` from `vibelang-runtime`", "VIP-55"}
		}
	}
}

func isRuntimeRootSpecifier(name string) bool {
	return name == runtimeModule || name == "vibelang-runtime/internal" || name == "vibelang-runtime/core"
}

// gatedSubpath returns the gated module a runtime subpath specifier names, as
// Durable for vibelang-runtime/experimental/Durable, or "".
func gatedSubpath(mod string) string {
	rest, ok := strings.CutPrefix(mod, "vibelang-runtime/experimental/")
	switch {
	case !ok:
		return ""
	case gatedModules[rest] != "":
		return rest
	case strings.HasPrefix(rest, "patterns/"): // one pattern of Patterns (VIP-73)
		return "Patterns"
	}
	return ""
}

// gatedModuleFromFileName returns the gated module name if fileName points
// into vibelang-runtime's experimental modules (including Patterns subfiles).
func gatedModuleFromFileName(fileName string) string {
	norm := strings.ReplaceAll(fileName, "\\", "/")
	if !strings.Contains(norm, "/vibelang-runtime/") && !strings.Contains(norm, "/packages/runtime/") &&
		!strings.HasPrefix(norm, "vibelang-runtime/") {
		return ""
	}
	for _, marker := range []string{"/dist/experimental/", "/src/experimental/"} {
		pos := strings.LastIndex(norm, marker)
		if pos < 0 {
			continue
		}
		rest := norm[pos+len(marker):]
		if strings.HasPrefix(rest, "patterns/") {
			return "Patterns"
		}
		for _, ext := range []string{".d.ts", ".d.mts", ".d.cts", ".ts", ".js", ".mjs", ".cjs"} {
			if stem, ok := strings.CutSuffix(rest, ext); ok && gatedModules[stem] != "" {
				return stem
			}
		}
	}
	return ""
}

// gatedSpecifierTarget resolves a module specifier literal (subpath or file
// path) to its gated target when it targets a gated experimental module.
func gatedSpecifierTarget(c *checker.Checker, file *ast.SourceFile, specifier *ast.Node) (gatedTarget, bool) {
	text := specifier.Text()
	if mod := gatedSubpath(text); mod != "" {
		return gatedTarget{"`" + mod + "` from `" + text + "`", gatedModules[mod]}, true
	}
	if mod := gatedModuleFromFileName(text); mod != "" {
		return gatedTarget{"`" + mod + "` from `" + text + "`", gatedModules[mod]}, true
	}
	for key, resolved := range c.Program().GetResolvedModules()[file.PathKey()] {
		if key.Name != text || !resolved.IsResolved() {
			continue
		}
		if mod := gatedModuleFromFileName(string(resolved.ResolvedFileName)); mod != "" {
			return gatedTarget{"`" + mod + "` from `" + text + "`", gatedModules[mod]}, true
		}
	}
	return gatedTarget{}, false
}

// gatedImport returns the gated target when an import or export declaration
// targets a gated module, export * of the experimental barrel, or a durable helper.
func gatedImport(c *checker.Checker, file *ast.SourceFile, node *ast.Node) (gatedTarget, bool) {
	specifier := node.ModuleSpecifier()
	if specifier == nil || !ast.IsStringLiteral(specifier) {
		return gatedTarget{}, false
	}
	if target, ok := gatedSpecifierTarget(c, file, specifier); ok {
		return target, true
	}
	mod := specifier.Text()
	if mod == "vibelang-runtime/experimental" {
		if ast.IsExportDeclaration(node) {
			if exports := node.AsExportDeclaration().ExportClause; exports == nil || ast.IsNamespaceExport(exports) {
				return gatedTarget{"`Durable` from `" + mod + "`", gatedModules["Durable"]}, true
			}
		}
		for _, element := range namedImportExportElements(node) {
			if name := element.PropertyNameOrName(); name != nil && gatedModules[name.Text()] != "" {
				return gatedTarget{"`" + name.Text() + "` from `" + mod + "`", gatedModules[name.Text()]}, true
			}
		}
	}
	if isRuntimeRootSpecifier(mod) {
		for _, element := range namedImportExportElements(node) {
			if name := element.PropertyNameOrName(); name != nil && slices.Contains(gatedHelpers, name.Text()) {
				return gatedTarget{"`" + name.Text() + "` from `" + mod + "`", "VIP-55"}, true
			}
		}
	}
	return gatedTarget{}, false
}

func namedImportExportElements(node *ast.Node) []*ast.Node {
	if ast.IsImportDeclaration(node) {
		if clause := node.AsImportDeclaration().ImportClause; clause != nil {
			if bindings := clause.AsImportClause().NamedBindings; bindings != nil && ast.IsNamedImports(bindings) {
				return bindings.AsNamedImports().Elements.Nodes
			}
		}
	} else if exports := node.AsExportDeclaration().ExportClause; exports != nil && ast.IsNamedExports(exports) {
		return exports.AsNamedExports().Elements.Nodes
	}
	return nil
}
