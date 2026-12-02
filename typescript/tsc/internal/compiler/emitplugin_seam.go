package compiler

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/emitplugin"
	"github.com/microsoft/TypeScript/tsc/internal/stringutil"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func (e *emitter) emitChecker() *checker.Checker {
	if h, ok := e.host.(*emitHost); ok {
		return h.checker
	}
	return nil
}

// writeTransformedOutput applies any tsconfig-configured emitplugin transforms
// to an emitted artifact before writing it and any extra sibling files.
// When CompilerOptions.EmitTransforms is empty, this is a direct pass-through.
func (e *emitter) writeTransformedOutput(
	filePath tspath.RootedFilePath,
	kind emitplugin.OutputKind,
	text string,
	data *WriteFileData,
	applyBOM bool,
	errFilePath tspath.RootedFilePath,
) {
	options := e.host.Options()
	var extras []emitplugin.ExtraFile
	if len(options.EmitTransforms) > 0 {
		out := &emitplugin.EmitOutput{
			Path:       filePath,
			Kind:       kind,
			Content:    text,
			SourceFile: e.sourceFile,
			Checker:    e.emitChecker(),
			Options:    options,
		}
		ctx := emitplugin.EmitContext{
			CompilerOptions: options,
			BaseDirectory:   e.host.BaseDirectory(),
			CaseSensitivity: e.host.CaseSensitivity(),
		}
		var err error
		extras, err = emitplugin.Apply(ctx, out)
		if err != nil {
			e.emitterDiagnostics.Add(ast.NewCompilerDiagnostic(diagnostics.Could_not_write_file_0_Colon_1, filePath, err.Error()))
			return
		}
		filePath = out.Path
		text = out.Content
	}

	if applyBOM {
		text = stringutil.AddUTF8ByteOrderMark(text)
	}
	err := e.writeText(filePath, text, data)
	skippedDtsWrite := data != nil && data.SkippedDtsWrite
	if err != nil {
		if errFilePath == "" {
			errFilePath = filePath
		}
		e.emitterDiagnostics.Add(ast.NewCompilerDiagnostic(diagnostics.Could_not_write_file_0_Colon_1, errFilePath, err.Error()))
	} else if !skippedDtsWrite {
		e.emitResult.EmittedFiles = append(e.emitResult.EmittedFiles, filePath)
	}

	// Builder signature emission only hashes the single in-memory .d.ts file;
	// do not emit extra sibling files into its signature callback.
	if e.emitOnly == EmitOnlyBuilderSignature {
		return
	}
	for _, extra := range extras {
		extraData := &WriteFileData{SourceFile: e.sourceFile}
		if extraErr := e.writeText(extra.Path, extra.Content, extraData); extraErr != nil {
			e.emitterDiagnostics.Add(ast.NewCompilerDiagnostic(diagnostics.Could_not_write_file_0_Colon_1, extra.Path, extraErr.Error()))
		} else if !extraData.SkippedDtsWrite {
			e.emitResult.EmittedFiles = append(e.emitResult.EmittedFiles, extra.Path)
		}
	}
}
