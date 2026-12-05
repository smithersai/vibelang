package compiler

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/transformers"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// ScriptTransformerHook returns a transformer for sourceFile, or nil to leave
// the file alone. Hooks run first in the script transform pipeline, before
// TypeScript syntax is erased, so the transformer sees the parse tree and can
// ask opts.EmitResolver about types.
type ScriptTransformerHook func(opts *transformers.TransformOptions, sourceFile *ast.SourceFile) *transformers.Transformer

var scriptTransformerHooks []ScriptTransformerHook

// RegisterScriptTransformerHook adds hook to every JavaScript emit. Call it
// only from the init function of an in-tree package that tsc/cmd/tsc imports;
// registration is not synchronized.
func RegisterScriptTransformerHook(hook ScriptTransformerHook) {
	scriptTransformerHooks = append(scriptTransformerHooks, hook)
}

func getHookTransformers(opts *transformers.TransformOptions, sourceFile *ast.SourceFile) []*transformers.Transformer {
	var tx []*transformers.Transformer
	for _, hook := range scriptTransformerHooks {
		if t := hook(opts, sourceFile); t != nil {
			tx = append(tx, t)
		}
	}
	return tx
}

// ScriptEmitDiagnosticsHook runs the build steps the JavaScript of sourceFile
// needs and returns their errors. jsFilePath is where that JavaScript is
// written. The hook runs once for each file whose JavaScript is written,
// before the file's transformers, and never for a check alone. state is what
// the hook's package wants its transformer of this one emit to know; it
// reaches the transformer in TransformOptions.EmitStates and is dropped when
// the emit of the file ends, however it ends. A nil state is not passed on.
type ScriptEmitDiagnosticsHook func(options *core.CompilerOptions, sourceFile *ast.SourceFile, jsFilePath string) (state any, diagnostics []*ast.Diagnostic)

var scriptEmitDiagnosticsHooks []ScriptEmitDiagnosticsHook

// RegisterScriptEmitDiagnosticsHook adds hook to every JavaScript emit. Call
// it only from the init function of an in-tree package that tsc/cmd/tsc
// imports; registration is not synchronized.
func RegisterScriptEmitDiagnosticsHook(hook ScriptEmitDiagnosticsHook) {
	scriptEmitDiagnosticsHooks = append(scriptEmitDiagnosticsHooks, hook)
}

// ScriptEmitInputsHook reports whether a file's JavaScript is built from
// inputs the program does not hold, such as a native source a VibeLang FFI
// import names and the headers that source includes. An incremental program
// cannot tell when such inputs change, so it writes the file's JavaScript on
// every emit and never records it as up to date.
type ScriptEmitInputsHook func(sourceFile *ast.SourceFile) bool

var scriptEmitInputsHooks []ScriptEmitInputsHook

// RegisterScriptEmitInputsHook adds hook to every incremental emit. Call it
// only from the init function of an in-tree package that tsc/cmd/tsc
// imports; registration is not synchronized.
func RegisterScriptEmitInputsHook(hook ScriptEmitInputsHook) {
	scriptEmitInputsHooks = append(scriptEmitInputsHooks, hook)
}

// ScriptHasUntrackedEmitInputs reports whether a registered hook says
// sourceFile's JavaScript is built from inputs outside the program.
func ScriptHasUntrackedEmitInputs(sourceFile *ast.SourceFile) bool {
	for _, hook := range scriptEmitInputsHooks {
		if hook(sourceFile) {
			return true
		}
	}
	return false
}

func scriptEmitDiagnostics(options *core.CompilerOptions, sourceFile *ast.SourceFile, jsFilePath string) (states []any, diags []*ast.Diagnostic) {
	for _, hook := range scriptEmitDiagnosticsHooks {
		state, found := hook(options, sourceFile, jsFilePath)
		if state != nil {
			states = append(states, state)
		}
		diags = append(diags, found...)
	}
	return states, diags
}

var directiveExemptSources []string

// RegisterDirectiveExemptSource exempts diagnostics whose Source is source
// from @ts-ignore and @ts-expect-error comments, which then neither hide them
// nor count as used. Call it only from the init function of an in-tree
// package that tsc/cmd/tsc imports; registration is not synchronized.
func RegisterDirectiveExemptSource(source string) {
	directiveExemptSources = append(directiveExemptSources, source)
}

func isDirectiveExempt(diagnostic *ast.Diagnostic) bool {
	return diagnostic.Source() != "" && slices.Contains(directiveExemptSources, diagnostic.Source())
}

// ImplicitImportHook returns modules that file uses without importing them.
// The program resolves each one from file, as it resolves tslib for
// importHelpers, and includes the module's file.
type ImplicitImportHook func(file *ast.SourceFile) []string

var implicitImportHooks []ImplicitImportHook

// RegisterImplicitImportHook adds hook to every program. Call it only from the
// init function of an in-tree package that tsc/cmd/tsc imports; registration
// is not synchronized.
func RegisterImplicitImportHook(hook ImplicitImportHook) {
	implicitImportHooks = append(implicitImportHooks, hook)
}

func implicitImports(file *ast.SourceFile) []string {
	var names []string
	for _, hook := range implicitImportHooks {
		names = append(names, hook(file)...)
	}
	return names
}

// DeclarationTransformerHook returns a transform for the declaration file
// emitted for sourceFile, which runs after TypeScript's own declaration
// transforms, or nil to leave the declaration file alone.
type DeclarationTransformerHook func(resolver printer.EmitResolver, sourceFile *ast.SourceFile) func(declarations *ast.SourceFile) *ast.SourceFile

var declarationTransformerHooks []DeclarationTransformerHook

// RegisterDeclarationTransformerHook adds hook to every declaration emit.
// Call it only from the init function of an in-tree package that tsc/cmd/tsc
// imports; registration is not synchronized.
func RegisterDeclarationTransformerHook(hook DeclarationTransformerHook) {
	declarationTransformerHooks = append(declarationTransformerHooks, hook)
}

func getHookDeclarationTransformers(resolver printer.EmitResolver, sourceFile *ast.SourceFile) []declarationTransformer {
	var tx []declarationTransformer
	for _, hook := range declarationTransformerHooks {
		if transform := hook(resolver, sourceFile); transform != nil {
			tx = append(tx, hookDeclarationTransformer(transform))
		}
	}
	return tx
}

// hookDeclarationTransformer adapts a hook's transform to the emitter.
type hookDeclarationTransformer func(declarations *ast.SourceFile) *ast.SourceFile

func (t hookDeclarationTransformer) TransformSourceFile(declarations *ast.SourceFile) *ast.SourceFile {
	return t(declarations)
}

func (t hookDeclarationTransformer) GetDiagnostics() []*ast.Diagnostic { return nil }

// EmbeddedModuleScriptHook reports whether module, the body of a VibeLang
// module declaration (ast.EmbeddedModule), emits JavaScript of its own: its
// file's JavaScript imports it.
type EmbeddedModuleScriptHook func(resolver printer.EmitResolver, options *core.CompilerOptions, module *ast.SourceFile) bool

var embeddedModuleScriptHook EmbeddedModuleScriptHook

// RegisterEmbeddedModuleScriptHook sets the hook that decides which module
// declaration bodies emit JavaScript. Call it only from the init function of
// an in-tree package that tsc/cmd/tsc imports; registration is not
// synchronized.
func RegisterEmbeddedModuleScriptHook(hook EmbeddedModuleScriptHook) {
	embeddedModuleScriptHook = hook
}

func embeddedModuleEmitsScript(resolver printer.EmitResolver, options *core.CompilerOptions, module *ast.SourceFile) bool {
	return embeddedModuleScriptHook == nil || embeddedModuleScriptHook(resolver, options, module)
}

var loaderRoot string

// SetLoaderRoot makes every program type-check and emit only the .vibe files
// under root, an absolute directory, for a module loader's compile: vibelang
// --loader-root, which packages/compiler/project.mjs passes. A loader serves
// only the JavaScript of the .vibe modules under its project's directory, and
// reports only the diagnostics of the module it loads; the runtime or bundler
// loads a .ts module itself. It compiles a module of another workspace package
// with that package's own project. So the program's other files, the .ts
// sources beside the .vibe ones and the sources of the workspace packages it
// imports, only supply types, and the checker reads only the types a .vibe
// file needs: checking a package's every .ts file made one module's cold
// load take seconds (opencode, bun:standalone-cold-project-compiles). A
// referenced project supplies its types from its sources too, so its
// declaration output need not be built. An empty root checks and emits every
// file. Call it from the command's entry
// point before compiling; it is not synchronized.
func SetLoaderRoot(root string) {
	loaderRoot = root
}

// withoutLoaderLayoutErrors drops TS2878 from a loader's compile. A loader
// serves a referenced project's modules from their sources, where an import
// rewritten from ./x.ts to ./x.js finds them, not from the referenced
// project's outDir, so the output layout that error compares does not apply.
func withoutLoaderLayoutErrors(diags []*ast.Diagnostic) []*ast.Diagnostic {
	code := diagnostics.This_import_path_is_unsafe_to_rewrite_because_it_resolves_to_another_project_and_the_relative_path_between_the_projects_output_files_is_not_the_same_as_the_relative_path_between_its_input_files.Code()
	if loaderRoot == "" || !slices.ContainsFunc(diags, func(d *ast.Diagnostic) bool { return d.Code() == code }) {
		return diags
	}
	return core.Filter(diags, func(d *ast.Diagnostic) bool { return d.Code() != code })
}

// outsideLoaderRoot reports whether a loader's compile leaves file unchecked
// and unemitted: every file but a VibeLang source under the root, and the module
// declaration bodies (D283) of a VibeLang source the compile checks.
func outsideLoaderRoot(file *ast.SourceFile, caseSensitivity tspath.CaseSensitivity) bool {
	if loaderRoot == "" {
		return false
	}
	if canonical := file.CanonicalSourceFile(); canonical != nil {
		file = canonical
	}
	return file.IsDeclarationFile || !file.IsVibeLang() ||
		!tspath.ContainsPath(loaderRoot, string(file.FileName()), caseSensitivity)
}

// SetProjectSidecarOptions preserves authored declaration options for a private
// project emission. Only the command entry point sets this process-local mode.
func SetProjectSidecarOptions(enabled bool) { projectSidecarOptions = enabled }

// IsProjectEmit reports whether this process compiles for vibelang/project
// (--project-emit), whose loaders read the compiler's printed output.
func IsProjectEmit() bool { return projectSidecarOptions }

var projectSidecarOptions bool
