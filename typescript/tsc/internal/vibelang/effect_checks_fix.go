package vibelang

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
	"github.com/microsoft/TypeScript/tsc/internal/ls"
	"github.com/microsoft/TypeScript/tsc/internal/lsp/lsproto"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

const (
	FixFlag                      = "--fix"
	StrictEffectChecksFlag       = "--strict-effect-checks"
	RequireSuppressionReasonFlag = "--require-suppression-reason"
)

func init() {
	ls.RegisterCodeFixProvider(&ls.CodeFixProvider{
		Source:     diagnosticSource,
		ErrorCodes: []int32{EK4901.Code, EK4903.Code, EK4904.Code, EK4905.Code},
		FixIds: []string{
			"vibelang_hoist_schema_compile",
			"vibelang_layer_effect_to_succeed",
			"vibelang_unwrap_schema_is_lambda",
			"vibelang_barrel_effect_import",
		},
		GetCodeActions:    getEffectCheckCodeActions,
		GetAllCodeActions: getAllEffectCheckCodeActions,
	})
}

func getEffectCheckCodeActions(ctx context.Context, fixContext *ls.CodeFixContext) ([]*ls.CodeAction, error) {
	file := fixContext.SourceFile
	if !isVibeLangFile(file) {
		return nil, nil
	}
	c, done := fixContext.Program.GetTypeCheckerForFile(ctx, file)
	defer done()
	findings := collectEffectStaticFindings(c, file, false /*includeOff*/)
	var actions []*ls.CodeAction
	for _, f := range findings {
		if f.message.Code != fixContext.ErrorCode || len(f.edits) == 0 {
			continue
		}
		if f.loc.Pos() != fixContext.Span.Pos() || f.loc.End() != fixContext.Span.End() {
			continue
		}
		actions = append(actions, &ls.CodeAction{
			Description:       f.fixTitle,
			Changes:           toLSPTextEdits(fixContext.LS, file, f.edits),
			FixID:             f.fixID,
			FixAllDescription: "Fix all Effect 4 static check issues in file",
		})
	}
	return actions, nil
}

func getAllEffectCheckCodeActions(ctx context.Context, fixContext *ls.CodeFixContext) (*ls.CombinedCodeActions, error) {
	file := fixContext.SourceFile
	if !isVibeLangFile(file) {
		return nil, nil
	}
	c, done := fixContext.Program.GetTypeCheckerForFile(ctx, file)
	defer done()
	edits := collectFixAllEdits(c, file, false /*includeOff*/)
	if len(edits) == 0 {
		return nil, nil
	}
	return &ls.CombinedCodeActions{
		Description: "Fix all Effect 4 static check issues in file",
		Changes:     toLSPTextEdits(fixContext.LS, file, edits),
	}, nil
}

func toLSPTextEdits(service *ls.LanguageService, file *ast.SourceFile, edits []sourceEdit) []*lsproto.TextEdit {
	ordered := slices.Clone(edits)
	slices.SortFunc(ordered, func(a, b sourceEdit) int {
		if a.start != b.start {
			return a.start - b.start
		}
		return a.end - b.end
	})
	out := make([]*lsproto.TextEdit, 0, len(ordered))
	for _, e := range ordered {
		out = append(out, &lsproto.TextEdit{
			Range:   service.ToLSPRange(file, core.NewTextRange(e.start, e.end)),
			NewText: e.text,
		})
	}
	return out
}

// EffectCheckArguments strips VibeLang Effect 4 static check flags (--fix,
// --strict-effect-checks, --require-suppression-reason) from args and reports
// which were present.
func EffectCheckArguments(args []string) (remaining []string, fix bool, strictChecks bool, requireReason bool) {
	out := make([]string, 0, len(args))
	for _, arg := range args {
		switch {
		case strings.EqualFold(arg, FixFlag):
			fix = true
		case strings.EqualFold(arg, StrictEffectChecksFlag):
			strictChecks = true
		case strings.EqualFold(arg, RequireSuppressionReasonFlag):
			requireReason = true
		default:
			out = append(out, arg)
		}
	}
	return out, fix, strictChecks, requireReason
}

// ApplyEffectAutofixes applies all deterministic Layer 1 Effect 4 autofixes
// (EK4901, EK4903, EK4904, EK4905 when enabled) in-place to VibeLang files
// selected by args, iterating to a fixed point so composed repairs (such as
// unwrapping a Schema.is lambda and then hoisting Schema.is to top-level)
// converge in one invocation.
func ApplyEffectAutofixes(ctx context.Context, sys tsc.System, args []string) (int, error) {
	const maxPasses = 8
	changedFiles := map[tspath.RootedFilePath]bool{}
	for pass := 0; pass < maxPasses; pass++ {
		parsed, err := parseFixProgramConfig(sys, args)
		if err != nil {
			return len(changedFiles), err
		}
		if parsed == nil {
			return len(changedFiles), nil
		}
		host := compiler.NewCompilerHost(sys.FS(), sys.DefaultLibraryPath(), nil, nil, nil)
		program := compiler.NewProgram(compiler.ProgramOptions{Config: parsed, Host: host})
		c, done := program.GetTypeChecker(ctx)

		passChanged := false
		rootSet := map[tspath.RootedFilePath]bool{}
		for _, root := range parsed.FileNames() {
			rootSet[root] = true
		}
		for _, sf := range program.SourceFiles() {
			if !isVibeLangFile(sf) || !rootSet[sf.FileName()] {
				continue
			}
			edits := collectFixAllEdits(c, sf, false /*includeOff*/)
			if len(edits) == 0 {
				continue
			}
			updated := applyEdits(sf.Text(), edits)
			if updated == sf.Text() {
				continue
			}
			if err := sys.FS().WriteFile(sf.FileName(), updated); err != nil {
				done()
				return len(changedFiles), fmt.Errorf("vibelang --fix: failed to write %s: %w", sf.FileName(), err)
			}
			changedFiles[sf.FileName()] = true
			passChanged = true
		}
		done()
		if !passChanged {
			break
		}
	}
	return len(changedFiles), nil
}

func parseFixProgramConfig(sys tsc.System, args []string) (*tsoptions.ParsedCommandLine, error) {
	cmd := tsoptions.ParseCommandLine(args, sys.FS(), sys.GetCurrentDirectory())
	if len(cmd.FileNames()) > 0 {
		return cmd, nil
	}
	project := cmd.CompilerOptions().Project
	var configFile tspath.RootedFilePath
	if project == "" {
		configFile = tsoptions.FindConfigFile(sys.GetCurrentDirectory(), sys.FS().FileExists)
		if configFile == "" {
			return nil, nil
		}
	} else {
		rooted := project
		if dir := tspath.RootedDirectoryPathFromPath(rooted); sys.FS().DirectoryExists(dir) {
			configFile = tsoptions.ConfigFileInDirectory(dir, sys.FS().FileExists)
		} else {
			configFile = tspath.RootedFilePathFromPath(rooted)
		}
		if !sys.FS().FileExists(configFile) {
			return nil, fmt.Errorf("vibelang --fix: cannot find config %s", project)
		}
	}
	parsed, errs := tsoptions.GetParsedCommandLineOfConfigFile(configFile, cmd.CompilerOptions(), nil, sys.FS(), nil)
	if len(errs) > 0 && parsed == nil {
		return nil, fmt.Errorf("vibelang --fix: %s", errs[0].String())
	}
	return parsed, nil
}
