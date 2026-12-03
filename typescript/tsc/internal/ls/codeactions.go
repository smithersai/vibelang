package ls

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/ls/lsconv"
	"github.com/microsoft/TypeScript/tsc/internal/lsp/lsproto"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// CodeFixProvider represents a provider for a specific type of code fix
type CodeFixProvider struct {
	Source            string // the diagnostics' source; "" is TypeScript's own ("ts")
	ErrorCodes        []int32
	GetCodeActions    func(ctx context.Context, fixContext *CodeFixContext) ([]*CodeAction, error)
	FixIds            []string
	GetAllCodeActions func(ctx context.Context, fixContext *CodeFixContext) (*CombinedCodeActions, error)
}

// CodeFixContext contains the context needed to generate code fixes
type CodeFixContext struct {
	SourceFile *ast.SourceFile
	Span       core.TextRange
	ErrorCode  int32
	Program    *compiler.Program
	LS         *LanguageService
	Diagnostic *lsproto.Diagnostic
	Params     *lsproto.CodeActionParams
}

// FileTextChanges carries edits for another document in an atomic quick fix.
type FileTextChanges struct {
	URI     lsproto.DocumentUri
	Changes []*lsproto.TextEdit
}

// CodeAction represents a single code action fix, including edits to other files.
type CodeAction struct {
	AdditionalChanges []FileTextChanges
	// CreatedFiles are new files that a refactor writes with its edits, which
	// apply together, and which never overwrite a file.
	CreatedFiles      []CreatedFile
	Description       string
	Changes           []*lsproto.TextEdit
	FixID             string
	FixAllDescription string
}

// CreatedFile is a new file of a refactor.
type CreatedFile struct {
	FileName tspath.RootedFilePath
	Text     string
}

// Compare defines a total ordering for CodeAction values, comparing description
// then text edits lexicographically. Used with slices.BinarySearchFunc.
func (a *CodeAction) Compare(b *CodeAction) int {
	if c := strings.Compare(a.Description, b.Description); c != 0 {
		return c
	}
	if c := cmp.Compare(len(a.Changes), len(b.Changes)); c != 0 {
		return c
	}
	for i, edit := range a.Changes {
		if c := edit.Compare(b.Changes[i]); c != 0 {
			return c
		}
	}
	if c := cmp.Compare(len(a.AdditionalChanges), len(b.AdditionalChanges)); c != 0 {
		return c
	}
	for i, file := range a.AdditionalChanges {
		other := b.AdditionalChanges[i]
		if c := cmp.Compare(file.URI, other.URI); c != 0 {
			return c
		}
		if c := cmp.Compare(len(file.Changes), len(other.Changes)); c != 0 {
			return c
		}
		for j, edit := range file.Changes {
			if c := edit.Compare(other.Changes[j]); c != 0 {
				return c
			}
		}
	}
	return 0
}

// CombinedCodeActions represents combined code actions for fix-all scenarios
type CombinedCodeActions struct {
	Description string
	Changes     []*lsproto.TextEdit
}

// codeFixProviders is the list of all registered code fix providers
var codeFixProviders = []*CodeFixProvider{
	ImportFixProvider,
	IsolatedDeclarationsFixProvider,
	FixClassIncorrectlyImplementsInterfaceProvider,
	// Add more code fix providers here as they are implemented
}

// ProvideCodeActions returns code actions for the given range and context
func (l *LanguageService) ProvideCodeActions(ctx context.Context, params *lsproto.CodeActionParams) (lsproto.CodeActionResponse, error) {
	program, file := l.getProgramAndFile(params.TextDocument.Uri)

	var actions []lsproto.CommandOrCodeAction

	if params.Context != nil && params.Context.Only != nil {
		for _, kind := range *params.Context.Only {
			matchingKinds := getOrganizeImportsActionsForKind(kind)
			for _, matchingKind := range matchingKinds {
				organizeAction := l.createOrganizeImportsAction(ctx, program, file, matchingKind)
				actions = append(actions, *organizeAction)
			}

			if isFixAllKind(kind) {
				fixAllAction, err := l.createFixAllAction(ctx, program, file, params.TextDocument.Uri)
				if err != nil {
					return lsproto.CodeActionResponse{}, err
				}
				if fixAllAction != nil {
					actions = append(actions, *fixAllAction)
				}
			}
		}
	}

	if params.Context != nil && params.Context.Diagnostics != nil && wantsQuickFixes(params.Context.Only) {
		fixIdSeen := make(map[string]*CodeFixProvider)

		var seen []*CodeAction // sorted for binary search dedup, dedup across all diagnostics and providers so if multiple diags produce the same codefix, only one is returned

		for _, diag := range params.Context.Diagnostics {
			if diag.Code == nil || diag.Code.Integer == nil {
				continue
			}

			for _, provider := range codeFixProviders {
				if !codeFixProviderMatchesLSPDiagnostic(provider, diag) {
					continue
				}

				for _, mapped := range l.converters.FromLSPRangeForSourceFile(file, diag.Range, spanmap.FeatureCodeActions) {
					fixContext := &CodeFixContext{
						SourceFile: mapped.Script,
						Span:       mapped.Span,
						ErrorCode:  *diag.Code.Integer,
						Program:    program,
						LS:         l,
						Diagnostic: diag,
						Params:     params,
					}

					providerActions, err := provider.GetCodeActions(ctx, fixContext)
					if err != nil {
						return lsproto.CodeActionResponse{}, err
					}
					for _, action := range providerActions {
						i, found := slices.BinarySearchFunc(seen, action, (*CodeAction).Compare)
						if found {
							continue
						}
						seen = slices.Insert(seen, i, action)
						actions = append(actions, convertToLSPCodeAction(action, diag, params.TextDocument.Uri))
						if action.FixID != "" {
							fixIdSeen[action.FixID] = provider
						}
					}
				}
			}
		}

		fixAllActions, err := l.getFixAllQuickFixes(ctx, program, file, params.TextDocument.Uri, fixIdSeen)
		if err != nil {
			return lsproto.CodeActionResponse{}, err
		}
		actions = append(actions, fixAllActions...)
	}

	if len(refactorProviders) > 0 && (params.Context == nil || wantsKind(params.Context.Only, lsproto.CodeActionKindRefactorRewrite)) {
		for _, mapped := range l.converters.FromLSPRangeForSourceFile(file, params.Range, spanmap.FeatureCodeActions) {
			refactorContext := &RefactorContext{SourceFile: mapped.Script, Span: mapped.Span, Program: program, LS: l}
			for _, provider := range refactorProviders {
				for _, action := range provider(ctx, refactorContext) {
					actions = append(actions, convertToLSPRefactor(action, params.TextDocument.Uri))
				}
			}
		}
	}

	return lsproto.CommandOrCodeActionArrayOrNull{CommandOrCodeActionArray: &actions}, nil
}

// RefactorProvider returns the refactors it offers for refactor's span:
// code actions of kind refactor.rewrite, which change code that has no
// diagnostic to fix.
type RefactorProvider func(ctx context.Context, refactor *RefactorContext) []*CodeAction

// RefactorContext is what a RefactorProvider is asked about.
type RefactorContext struct {
	SourceFile *ast.SourceFile
	Span       core.TextRange // the selection, or the cursor as an empty span
	Program    *compiler.Program
	LS         *LanguageService
}

var refactorProviders []RefactorProvider

// RegisterCodeFixProvider adds provider to the quick-fix providers. Call it
// only from the init function of an in-tree package that tsc/cmd/tsc imports;
// registration is not synchronized.
func RegisterCodeFixProvider(provider *CodeFixProvider) {
	codeFixProviders = append(codeFixProviders, provider)
}

// RegisterRefactorProvider adds provider to the code actions. Call it only
// from the init function of an in-tree package that tsc/cmd/tsc imports;
// registration is not synchronized.
func RegisterRefactorProvider(provider RefactorProvider) {
	refactorProviders = append(refactorProviders, provider)
}

// wantsKind reports whether only, a request's filter, is empty or asks for
// kind.
func wantsKind(only *[]lsproto.CodeActionKind, kind lsproto.CodeActionKind) bool {
	if only == nil || len(*only) == 0 {
		return true
	}
	for _, requested := range *only {
		if requested.Contains(kind) {
			return true
		}
	}
	return false
}

func convertToLSPRefactor(action *CodeAction, uri lsproto.DocumentUri) lsproto.CommandOrCodeAction {
	kind := lsproto.CodeActionKindRefactorRewrite
	edit := &lsproto.WorkspaceEdit{}
	if len(action.CreatedFiles) == 0 {
		changes := map[lsproto.DocumentUri][]*lsproto.TextEdit{uri: action.Changes}
		edit.Changes = &changes
	} else {
		var documentChanges []lsproto.TextDocumentEditOrCreateFileOrRenameFileOrDeleteFile
		textEdit := func(uri lsproto.DocumentUri, edits ...*lsproto.TextEdit) lsproto.TextDocumentEditOrCreateFileOrRenameFileOrDeleteFile {
			converted := make([]lsproto.TextEditOrAnnotatedTextEditOrSnippetTextEdit, len(edits))
			for i, edit := range edits {
				converted[i] = lsproto.TextEditOrAnnotatedTextEditOrSnippetTextEdit{TextEdit: edit}
			}
			return lsproto.TextDocumentEditOrCreateFileOrRenameFileOrDeleteFile{TextDocumentEdit: &lsproto.TextDocumentEdit{
				TextDocument: lsproto.OptionalVersionedTextDocumentIdentifier{Uri: uri},
				Edits:        converted,
			}}
		}
		for _, created := range action.CreatedFiles {
			target := lsconv.FileNameToDocumentURI(created.FileName)
			documentChanges = append(documentChanges,
				lsproto.TextDocumentEditOrCreateFileOrRenameFileOrDeleteFile{CreateFile: &lsproto.CreateFile{Uri: target}},
				textEdit(target, &lsproto.TextEdit{NewText: created.Text}))
		}
		edit.DocumentChanges = new(append(documentChanges, textEdit(uri, action.Changes...)))
	}
	return lsproto.CommandOrCodeAction{
		CodeAction: &lsproto.CodeAction{
			Title: action.Description,
			Kind:  &kind,
			Edit:  edit,
		},
	}
}

// getFixAllQuickFixes returns per-provider "Fix all in file" quickfix entries for providers
// that matched at least 2 diagnostics in the full file.
func (l *LanguageService) getFixAllQuickFixes(
	ctx context.Context,
	program *compiler.Program,
	file *ast.SourceFile,
	uri lsproto.DocumentUri,
	fixIdSeen map[string]*CodeFixProvider,
) ([]lsproto.CommandOrCodeAction, error) {
	var actions []lsproto.CommandOrCodeAction

	// Deduplicate providers; multiple fixIds may map to the same provider.
	var seen collections.Set[*CodeFixProvider]
	for _, provider := range fixIdSeen {
		if seen.Has(provider) {
			continue
		}
		seen.Add(provider)

		if provider.GetAllCodeActions == nil {
			continue
		}

		if !hasMultipleFixableDiagnostics(ctx, program, file, provider.ErrorCodes) {
			continue
		}

		fixContext := &CodeFixContext{
			SourceFile: file,
			Program:    program,
			LS:         l,
		}
		combined, err := provider.GetAllCodeActions(ctx, fixContext)
		if err != nil {
			return nil, err
		}
		if combined != nil && len(combined.Changes) > 0 {
			kind := lsproto.CodeActionKindQuickFix
			changes := map[lsproto.DocumentUri][]*lsproto.TextEdit{
				uri: combined.Changes,
			}
			actions = append(actions, lsproto.CommandOrCodeAction{
				CodeAction: &lsproto.CodeAction{
					Title: combined.Description,
					Kind:  &kind,
					Edit:  &lsproto.WorkspaceEdit{Changes: &changes},
				},
			})
		}
	}

	return actions, nil
}

// hasMultipleFixableDiagnostics returns true if the file has at least 2 diagnostics
// matching the given error codes. Checks all diagnostic sources (semantic,
// syntactic, suggestion, declaration) to match ProvideDiagnostics.
func hasMultipleFixableDiagnostics(ctx context.Context, program *compiler.Program, file *ast.SourceFile, errorCodes []int32) bool {
	allDiags := getAllDiagnostics(ctx, program, file)
	count := 0
	for _, d := range allDiags {
		if isFixableDiagnostic(d, errorCodes) {
			count++
			if count >= 2 {
				return true
			}
		}
	}
	return false
}

func codeFixProviderMatchesLSPDiagnostic(provider *CodeFixProvider, diagnostic *lsproto.Diagnostic) bool {
	source := provider.Source
	if source == "" {
		source = "ts"
	}
	if diagnostic.Source != nil && *diagnostic.Source != source || diagnostic.Source == nil && provider.Source != "" {
		return false
	}
	return diagnostic.Code != nil && diagnostic.Code.Integer != nil && containsErrorCode(provider.ErrorCodes, *diagnostic.Code.Integer)
}

func isFixableDiagnostic(diagnostic *ast.Diagnostic, errorCodes []int32) bool {
	return diagnostic.Source() == "" && containsErrorCode(errorCodes, diagnostic.Code())
}

// isFixAllKind returns true if the requested kind matches source.fixAll
func isFixAllKind(kind lsproto.CodeActionKind) bool {
	return kind.Contains(lsproto.CodeActionKindSourceFixAllTs)
}

// wantsQuickFixes returns true if the Only filter is nil/empty (meaning all kinds are wanted)
// or explicitly includes the quickfix kind.
func wantsQuickFixes(only *[]lsproto.CodeActionKind) bool {
	if only == nil || len(*only) == 0 {
		return true
	}
	for _, kind := range *only {
		if kind.Contains(lsproto.CodeActionKindQuickFix) {
			return true
		}
	}
	return false
}

// createFixAllAction creates a source.fixAll code action that applies all auto-fixable
// code fixes across the file.
func (l *LanguageService) createFixAllAction(
	ctx context.Context,
	program *compiler.Program,
	file *ast.SourceFile,
	uri lsproto.DocumentUri,
) (*lsproto.CommandOrCodeAction, error) {
	kind := lsproto.CodeActionKindSourceFixAllTs
	lspChanges := make(map[lsproto.DocumentUri][]*lsproto.TextEdit)

	for _, provider := range codeFixProviders {
		if provider.GetAllCodeActions == nil {
			continue
		}

		fixContext := &CodeFixContext{
			SourceFile: file,
			Program:    program,
			LS:         l,
		}

		combined, err := provider.GetAllCodeActions(ctx, fixContext)
		if err != nil {
			return nil, err
		}
		if combined != nil && len(combined.Changes) > 0 {
			lspChanges[uri] = append(lspChanges[uri], combined.Changes...)
		}
	}

	if len(lspChanges) == 0 {
		return nil, nil
	}

	return &lsproto.CommandOrCodeAction{
		CodeAction: &lsproto.CodeAction{
			Title: diagnostics.Fix_All.Localize(locale.FromContext(ctx)),
			Kind:  &kind,
			Edit:  &lsproto.WorkspaceEdit{Changes: &lspChanges},
		},
	}, nil
}

// getOrganizeImportsActionTitle returns the appropriate title for the given organize imports kind
func getOrganizeImportsActionTitle(ctx context.Context, kind lsproto.CodeActionKind) string {
	loc := locale.FromContext(ctx)
	switch kind {
	case lsproto.CodeActionKindSourceRemoveUnusedImportsTs:
		return diagnostics.Remove_Unused_Imports.Localize(loc)
	case lsproto.CodeActionKindSourceSortImportsTs:
		return diagnostics.Sort_Imports.Localize(loc)
	default:
		return diagnostics.Organize_Imports.Localize(loc)
	}
}

// getOrganizeImportsActionsForKind returns the organize imports code action kinds that should be
// returned for the given requested kind.
func getOrganizeImportsActionsForKind(requestedKind lsproto.CodeActionKind) []lsproto.CodeActionKind {
	organizeImportsKinds := []lsproto.CodeActionKind{
		lsproto.CodeActionKindSourceOrganizeImportsTs,
		lsproto.CodeActionKindSourceRemoveUnusedImportsTs,
		lsproto.CodeActionKindSourceSortImportsTs,
	}

	var result []lsproto.CodeActionKind
	for _, organizeKind := range organizeImportsKinds {
		if requestedKind.Contains(organizeKind) {
			result = append(result, organizeKind)
		}
	}

	if slices.Contains(result, requestedKind) {
		return []lsproto.CodeActionKind{requestedKind}
	}

	return result
}

// createOrganizeImportsAction creates the organize imports code action
func (l *LanguageService) createOrganizeImportsAction(
	ctx context.Context,
	program *compiler.Program,
	file *ast.SourceFile,
	kind lsproto.CodeActionKind,
) *lsproto.CommandOrCodeAction {
	title := getOrganizeImportsActionTitle(ctx, kind)
	changes := l.OrganizeImports(
		ctx,
		file,
		program,
		kind,
	)
	if len(changes) == 0 {
		return &lsproto.CommandOrCodeAction{
			CodeAction: &lsproto.CodeAction{
				Title: title,
				Kind:  &kind,
				Edit:  &lsproto.WorkspaceEdit{Changes: &map[lsproto.DocumentUri][]*lsproto.TextEdit{}},
			},
		}
	}

	lspChanges := make(map[lsproto.DocumentUri][]*lsproto.TextEdit)
	for fileName, edits := range changes {
		fileURI := lsconv.FileNameToDocumentURI(fileName)
		lspChanges[fileURI] = edits
	}

	return &lsproto.CommandOrCodeAction{
		CodeAction: &lsproto.CodeAction{
			Title: title,
			Kind:  &kind,
			Edit:  &lsproto.WorkspaceEdit{Changes: &lspChanges},
		},
	}
}

// containsErrorCode checks if the error code is in the list
func containsErrorCode(codes []int32, code int32) bool {
	return slices.Contains(codes, code)
}

// convertToLSPCodeAction converts an internal CodeAction to an LSP CodeAction
func convertToLSPCodeAction(action *CodeAction, diag *lsproto.Diagnostic, uri lsproto.DocumentUri) lsproto.CommandOrCodeAction {
	kind := lsproto.CodeActionKindQuickFix
	if len(action.CreatedFiles) != 0 {
		result := convertToLSPRefactor(action, uri)
		result.CodeAction.Kind = &kind
		diagnostics := []*lsproto.Diagnostic{diag}
		result.CodeAction.Diagnostics = &diagnostics
		return result
	}
	changes := map[lsproto.DocumentUri][]*lsproto.TextEdit{
		uri: action.Changes,
	}
	for _, file := range action.AdditionalChanges {
		changes[file.URI] = append(changes[file.URI], file.Changes...)
	}
	diagnostics := []*lsproto.Diagnostic{diag}

	return lsproto.CommandOrCodeAction{
		CodeAction: &lsproto.CodeAction{
			Title:       action.Description,
			Kind:        &kind,
			Edit:        &lsproto.WorkspaceEdit{Changes: &changes},
			Diagnostics: &diagnostics,
		},
	}
}
