package compiler

import (
	"context"
	"strings"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/astnav"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// shouldApplyContentMapper reports whether opts should be routed through mapper.
// For directive-gated mappers, declaration files are never intercepted and source files
// without the required leading directive fall back to normal parsing.
func (p *fileLoader) shouldApplyContentMapper(opts ast.SourceFileParseOptions, mapper *contentmapper.Mapper) (apply bool, exists bool) {
	if mapper == nil {
		return false, true
	}
	if mapper.Directive == "" {
		return true, true
	}
	if opts.FileName.IsDeclarationFile() {
		return false, true
	}
	content, ok := p.host.FS().ReadFile(opts.FileName)
	if !ok {
		return false, false
	}
	return contentmapper.HasDirective(content, mapper.Directive), true
}

// contentMapperDirectiveChanged reports whether a file edited during incremental reuse
// transitioned into or out of a directive-gated content mapper, requiring a full rebuild.
func (p *Program) contentMapperDirectiveChanged(oldFile *ast.SourceFile, newHost CompilerHost) bool {
	if oldFile == nil || oldFile.FileName().IsDeclarationFile() {
		return false
	}
	mapper := p.opts.Config.GetContentMapperForFileName(oldFile.FileName())
	if mapper == nil || mapper.Directive == "" {
		return false
	}
	content, ok := newHost.FS().ReadFile(oldFile.FileName())
	if !ok {
		return oldFile.ContentMapper() != ""
	}
	hasDirective := contentmapper.HasDirective(content, mapper.Directive)
	wasMapped := oldFile.ContentMapper() != ""
	return hasDirective != wasMapped
}

// applyContentMapperCheckFile runs the opt-in post-check content mapper hook for files
// produced by a mapper declaring the "check" capability.
func (p *Program) applyContentMapperCheckFile(
	ctx context.Context,
	fileChecker *checker.Checker,
	sourceFile *ast.SourceFile,
	diags []*ast.Diagnostic,
) []*ast.Diagnostic {
	if sourceFile.ContentMapper() == "" {
		return diags
	}
	mapper := p.GetContentMapper(sourceFile)
	if mapper == nil || !mapper.HasCapability(contentmapper.CapabilityCheck) {
		return diags
	}
	project := p.ContentMapperProject()
	if project == nil {
		return diags
	}

	spanMap := sourceFile.SpanMap()
	checkDiags := make([]contentmapper.CheckDiagnostic, 0, len(diags))
	for i, d := range diags {
		if d.File() != sourceFile {
			continue
		}
		var start, length, virtualStart, virtualLength int
		if d.Source() != "" {
			start = d.Pos()
			length = d.Len()
		} else {
			virtualStart = d.Pos()
			virtualLength = d.Len()
			if spanMap != nil {
				origRange, _ := spanMap.VirtualToOriginalSpan(d.Loc())
				start = origRange.Pos()
				length = origRange.Len()
			} else {
				start = d.Pos()
				length = d.Len()
			}
		}
		checkDiags = append(checkDiags, contentmapper.CheckDiagnostic{
			Index:         i,
			Code:          d.Code(),
			Source:        d.Source(),
			Start:         start,
			Length:        length,
			VirtualStart:  virtualStart,
			VirtualLength: virtualLength,
			MessageText:   d.Localize(locale.Default),
			Category:      diagnosticCategoryString(d.Category()),
		})
	}

	var checkerMu sync.Mutex
	queryHandler := func(_ context.Context, params contentmapper.QueryTypeParams) (contentmapper.QueryTypeResult, error) {
		checkerMu.Lock()
		defer checkerMu.Unlock()
		return p.executeContentMapperTypeQuery(fileChecker, sourceFile, params), nil
	}

	sourceFiles := p.SourceFiles()
	projectFileNames := make([]string, 0, len(sourceFiles))
	for _, sf := range sourceFiles {
		if sf == nil || p.IsSourceFileDefaultLibrary(sf.PathKey()) {
			continue
		}
		projectFileNames = append(projectFileNames, sf.FileName().AsString())
	}

	res, err := project.CheckFile(mapper, contentmapper.CheckFileRequest{
		FileName:         sourceFile.FileName(),
		OriginalText:     sourceFile.OriginalText(),
		Diagnostics:      checkDiags,
		ProjectFileNames: projectFileNames,
	}, queryHandler)
	if err != nil {
		return append(diags, ast.NewDiagnostic(
			sourceFile,
			core.NewTextRange(0, 0),
			diagnostics.The_content_mapper_0_failed_to_transform_this_file,
			mapper.DiagnosticName(),
		))
	}

	diagSource := res.DiagnosticSource
	if diagSource == "" {
		diagSource = mapper.DiagnosticName()
	}

	var result []*ast.Diagnostic
	if len(res.ReplaceDiagnostics) > 0 {
		replacements := make(map[int]*contentmapper.CheckFileDiagnostic, len(res.ReplaceDiagnostics))
		for _, rep := range res.ReplaceDiagnostics {
			if rep.Index >= 0 && rep.Index < len(diags) && diags[rep.Index].File() == sourceFile {
				replacements[rep.Index] = rep.Replacement
			}
		}
		result = make([]*ast.Diagnostic, 0, len(diags)+len(res.Diagnostics))
		for i, d := range diags {
			if rep, replaced := replacements[i]; replaced {
				if rep != nil {
					result = append(result, newCheckFileExternalDiagnostic(sourceFile, diagSource, *rep))
				}
				continue
			}
			result = append(result, d)
		}
	} else {
		result = diags
	}

	for _, d := range res.Diagnostics {
		result = append(result, newCheckFileExternalDiagnostic(sourceFile, diagSource, d))
	}
	return result
}

func newCheckFileExternalDiagnostic(sourceFile *ast.SourceFile, diagSource string, d contentmapper.CheckFileDiagnostic) *ast.Diagnostic {
	diag := ast.NewExternalDiagnostic(
		sourceFile,
		core.NewTextRange(d.Start, d.Start+d.Length),
		diagSource,
		parseDiagnosticCategory(d.Category),
		d.Code,
		d.MessageText,
	)
	if len(d.Fixes) > 0 {
		contentmapper.SetDiagnosticFixes(diag, d.Fixes)
	}
	return diag
}

func parseDiagnosticCategory(category string) diagnostics.Category {
	switch strings.ToLower(category) {
	case "warning":
		return diagnostics.CategoryWarning
	case "suggestion":
		return diagnostics.CategorySuggestion
	case "message":
		return diagnostics.CategoryMessage
	default:
		return diagnostics.CategoryError
	}
}

func (p *Program) executeContentMapperTypeQuery(
	c *checker.Checker,
	defaultFile *ast.SourceFile,
	params contentmapper.QueryTypeParams,
) contentmapper.QueryTypeResult {
	targetFile := defaultFile
	if params.FileName != "" && params.FileName != defaultFile.FileName().AsString() {
		if candidate := p.GetSourceFile(tspath.ToRootedFilePath(params.FileName, p.BaseDirectory())); candidate != nil {
			targetFile = candidate
		}
	}
	if targetFile == nil {
		return contentmapper.QueryTypeResult{}
	}

	virtualOffset, ok := resolveContentMapperQueryOffset(targetFile, params.Offset, params.OriginalOffset)
	if !ok {
		return contentmapper.QueryTypeResult{}
	}
	node := findContentMapperQueryNode(targetFile, virtualOffset)
	if node == nil {
		return contentmapper.QueryTypeResult{}
	}

	switch params.Kind {
	case contentmapper.QueryTypeKindTypeAtOffset:
		t := c.GetTypeAtLocation(node)
		if t == nil {
			return contentmapper.QueryTypeResult{}
		}
		return contentmapper.QueryTypeResult{
			Found:      true,
			TypeString: c.TypeToString(t),
		}

	case contentmapper.QueryTypeKindSymbolAtOffset:
		sym := c.GetSymbolAtLocation(node)
		if sym == nil {
			return contentmapper.QueryTypeResult{}
		}
		res := contentmapper.QueryTypeResult{
			Found:      true,
			SymbolName: sym.Name(),
		}
		if t := c.GetTypeOfSymbolAtLocation(sym, node); t != nil {
			res.TypeString = c.TypeToString(t)
		}
		return res

	case contentmapper.QueryTypeKindCallSignatureAtOffset:
		callNode := ast.FindAncestor(node, ast.IsCallLikeExpression)
		if callNode == nil {
			return contentmapper.QueryTypeResult{}
		}
		sig := c.GetResolvedSignature(callNode)
		if sig == nil {
			return contentmapper.QueryTypeResult{}
		}
		res := contentmapper.QueryTypeResult{
			Found:      true,
			TypeString: c.SignatureToStringEx(sig, callNode, checker.TypeFormatFlagsNone, nil),
		}
		if retType := c.GetReturnTypeOfSignature(sig); retType != nil {
			res.ReturnTypeString = c.TypeToString(retType)
		}
		return res

	case contentmapper.QueryTypeKindIsAssignableTo:
		srcType := c.GetTypeAtLocation(node)
		if srcType == nil {
			return contentmapper.QueryTypeResult{}
		}
		var targetType *checker.Type
		if params.TargetTypeName != "" {
			targetType = resolveNamedType(c, node, params.TargetTypeName)
		} else {
			targetOffset, ok := resolveContentMapperQueryOffset(targetFile, params.TargetOffset, params.OriginalOffset)
			if !ok {
				return contentmapper.QueryTypeResult{}
			}
			targetNode := findContentMapperQueryNode(targetFile, targetOffset)
			if targetNode == nil {
				return contentmapper.QueryTypeResult{}
			}
			targetType = c.GetTypeAtLocation(targetNode)
		}
		if targetType == nil {
			return contentmapper.QueryTypeResult{}
		}
		assignable := c.IsTypeAssignableTo(srcType, targetType)
		return contentmapper.QueryTypeResult{
			Found:      true,
			TypeString: c.TypeToString(srcType),
			Assignable: &assignable,
		}

	default:
		return contentmapper.QueryTypeResult{}
	}
}

func resolveContentMapperQueryOffset(sourceFile *ast.SourceFile, offset int, isOriginal bool) (int, bool) {
	if offset < 0 {
		return 0, false
	}
	if !isOriginal {
		if offset > len(sourceFile.Text()) {
			return 0, false
		}
		return offset, true
	}
	spanMap := sourceFile.SpanMap()
	if spanMap == nil {
		if offset > len(sourceFile.Text()) {
			return 0, false
		}
		return offset, true
	}
	positions := spanMap.OriginalToVirtualPositions(core.TextPos(offset), spanmap.FeatureAll)
	if len(positions) > 0 {
		pos := int(positions[0].Position)
		if pos >= 0 && pos <= len(sourceFile.Text()) {
			return pos, true
		}
	}
	// Fallback ignoring feature bits if the segment explicitly restricted language-service features.
	for _, seg := range spanMap.Segments() {
		if core.TextPos(offset) >= seg.OriginalStart && core.TextPos(offset) <= seg.OriginalEnd {
			var pos int
			if seg.Kind == spanmap.KindVerbatim {
				pos = int(seg.VirtualStart + (core.TextPos(offset) - seg.OriginalStart))
			} else {
				pos = int(seg.VirtualStart)
			}
			if pos >= 0 && pos <= len(sourceFile.Text()) {
				return pos, true
			}
		}
	}
	return 0, false
}

func findContentMapperQueryNode(sourceFile *ast.SourceFile, offset int) *ast.Node {
	node := astnav.GetTouchingPropertyName(sourceFile, offset)
	if node == nil || node == sourceFile.AsNode() {
		node = astnav.GetTokenAtPosition(sourceFile, offset)
	}
	if node == nil || node == sourceFile.AsNode() {
		return nil
	}
	return node
}

func resolveNamedType(c *checker.Checker, location *ast.Node, name string) *checker.Type {
	switch name {
	case "any":
		return c.GetAnyType()
	case "unknown":
		return c.GetUnknownType()
	case "never":
		return c.GetNeverType()
	case "void":
		return c.GetVoidType()
	case "undefined":
		return c.GetUndefinedType()
	case "null":
		return c.GetNullType()
	case "boolean":
		return c.GetBooleanType()
	case "number":
		return c.GetNumberType()
	case "string":
		return c.GetStringType()
	case "bigint":
		return c.GetBigIntType()
	case "symbol":
		return c.GetESSymbolType()
	case "object":
		return c.GetNonPrimitiveType()
	}
	if sym := c.ResolveName(name, location, ast.SymbolFlagsType, false /*excludeGlobals*/); sym != nil {
		if t := c.GetDeclaredTypeOfSymbol(sym); t != nil {
			return t
		}
	}
	if sym := c.ResolveName(name, location, ast.SymbolFlagsValue, false /*excludeGlobals*/); sym != nil {
		return c.GetTypeOfSymbolAtLocation(sym, location)
	}
	return nil
}

func diagnosticCategoryString(category diagnostics.Category) string {
	switch category {
	case diagnostics.CategoryWarning:
		return "warning"
	case diagnostics.CategoryError:
		return "error"
	case diagnostics.CategorySuggestion:
		return "suggestion"
	case diagnostics.CategoryMessage:
		return "message"
	default:
		return "error"
	}
}

// wrapContentMapperEmitWriteFile wraps base for a source file whose content mapper declares
// the "emit" capability, intercepting emitted JS and declaration artifacts (and paired .map
// files) through transformEmit before writing. For all other files, base is returned unchanged.
func (p *Program) wrapContentMapperEmitWriteFile(sourceFile *ast.SourceFile, host EmitHost, base WriteFile) WriteFile {
	if sourceFile.ContentMapper() == "" {
		return base
	}
	mapper := p.GetContentMapper(sourceFile)
	if mapper == nil || !mapper.HasCapability(contentmapper.CapabilityEmit) {
		return base
	}
	project := p.ContentMapperProject()
	if project == nil {
		return base
	}

	writeUnderlying := func(fileName tspath.RootedFilePath, text string, data *WriteFileData) error {
		if base != nil {
			return base(fileName, text, data)
		}
		return host.WriteFile(fileName, text)
	}

	var (
		hasPendingMap  bool
		pendingMapPath tspath.RootedFilePath
		pendingMapText string
		pendingMapData *WriteFileData
	)
	flushPendingMap := func() error {
		if !hasPendingMap {
			return nil
		}
		mapPath, mapText, mapData := pendingMapPath, pendingMapText, pendingMapData
		hasPendingMap = false
		pendingMapPath = ""
		pendingMapText = ""
		pendingMapData = nil
		return writeUnderlying(mapPath, mapText, mapData)
	}

	return func(fileName tspath.RootedFilePath, text string, data *WriteFileData) error {
		if strings.HasSuffix(fileName.AsString(), ".map") {
			if err := flushPendingMap(); err != nil {
				return err
			}
			hasPendingMap = true
			pendingMapPath = fileName
			pendingMapText = text
			pendingMapData = data
			return nil
		}

		kind, ok := classifyTransformEmitKind(fileName)
		if !ok {
			if err := flushPendingMap(); err != nil {
				return err
			}
			return writeUnderlying(fileName, text, data)
		}

		var pairedMapPath tspath.RootedFilePath
		var pairedMapText string
		var pairedMapData *WriteFileData
		hasPairedMap := hasPendingMap && pendingMapPath == fileName.AppendSuffix(".map")
		if hasPairedMap {
			pairedMapPath = pendingMapPath
			pairedMapText = pendingMapText
			pairedMapData = pendingMapData
			hasPendingMap = false
			pendingMapPath = ""
			pendingMapText = ""
			pendingMapData = nil
		} else if err := flushPendingMap(); err != nil {
			return err
		}

		res, err := project.TransformEmit(mapper, contentmapper.TransformEmitRequest{
			FileName:       sourceFile.FileName(),
			OutputFileName: fileName,
			Kind:           kind,
			Text:           text,
			SourceMap:      pairedMapText,
		})
		if err != nil {
			return err
		}
		if res == nil {
			if hasPairedMap {
				if err := writeUnderlying(pairedMapPath, pairedMapText, pairedMapData); err != nil {
					return err
				}
			}
			return writeUnderlying(fileName, text, data)
		}

		if res.SourceMap != "" {
			mapPath := pairedMapPath
			mapData := pairedMapData
			if !hasPairedMap {
				mapPath = fileName.AppendSuffix(".map")
				mapData = &WriteFileData{SourceFile: sourceFile}
			}
			if err := writeUnderlying(mapPath, res.SourceMap, mapData); err != nil {
				return err
			}
		} else if hasPairedMap {
			if err := writeUnderlying(pairedMapPath, pairedMapText, pairedMapData); err != nil {
				return err
			}
		}
		return writeUnderlying(fileName, res.Text, data)
	}
}

func classifyTransformEmitKind(fileName tspath.RootedFilePath) (contentmapper.TransformEmitKind, bool) {
	name := fileName.AsString()
	switch {
	case strings.HasSuffix(name, tspath.ExtensionDts),
		strings.HasSuffix(name, tspath.ExtensionDmts),
		strings.HasSuffix(name, tspath.ExtensionDcts):
		return contentmapper.TransformEmitKindDTS, true
	case strings.HasSuffix(name, tspath.ExtensionJs),
		strings.HasSuffix(name, tspath.ExtensionMjs),
		strings.HasSuffix(name, tspath.ExtensionCjs),
		strings.HasSuffix(name, tspath.ExtensionJsx):
		return contentmapper.TransformEmitKindJS, true
	default:
		return "", false
	}
}
