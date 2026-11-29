package vibelang

import (
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-82: human vs machine representation enforcement (`vibe.syntax` and `--syntax`).
//
// Default mode is "both": human and machine spellings coexist freely. Setting
// `vibe.syntax: "human"` or `--syntax=human` reports EK3014 on machine-only
// shorthands (`ef`, `ef*`, `unint`, `intr`). Setting `vibe.syntax: "machine"`
// or `--syntax=machine` reports EK3014 on human-only long forms
// (`effect function`, `effect function*`, `effect` method, `uninterruptible`,
// `interruptible`).

// SyntaxModeFlag overrides vibe.syntax for one CLI invocation.
const SyntaxModeFlag = "--syntax"

// EK3014 reports a syntax spelling that violates the active vibe.syntax mode.
var EK3014 = message(3014, errorCategory, "{0} is not allowed under vibe.syntax \"{1}\"; write {2}, run `vibe convert --to={1}`, or set `vibe.syntax` to \"both\".")

var (
	cliSyntaxModeMu sync.RWMutex
	cliSyntaxMode   string
)

func init() {
	registerDiagnostic(EK3014)
	fileChecks = append(fileChecks, checkSyntaxMode)
}

// SetCLISyntaxMode sets the process-wide --syntax override ("" clears it).
func SetCLISyntaxMode(mode string) {
	cliSyntaxModeMu.Lock()
	cliSyntaxMode = mode
	cliSyntaxModeMu.Unlock()
}

func getCLISyntaxMode() string {
	cliSyntaxModeMu.RLock()
	mode := cliSyntaxMode
	cliSyntaxModeMu.RUnlock()
	return mode
}

// SyntaxModeArguments extracts `--syntax=both|human|machine` or
// `--syntax both|human|machine` from args, returning the remaining args and
// the validated mode (or "" when omitted).
func SyntaxModeArguments(args []string) ([]string, string, error) {
	out := make([]string, 0, len(args))
	mode := ""
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if strings.EqualFold(arg, SyntaxModeFlag) {
			if i+1 >= len(args) {
				return nil, "", errors.New("--syntax needs a value: both, human, or machine")
			}
			i++
			mode = strings.ToLower(args[i])
			if !slices.Contains(core.VibeSyntaxModes, mode) {
				return nil, "", errors.New("unknown --syntax value " + args[i] + "; use both, human, or machine")
			}
			continue
		}
		if len(arg) > len(SyntaxModeFlag)+1 && strings.EqualFold(arg[:len(SyntaxModeFlag)], SyntaxModeFlag) && arg[len(SyntaxModeFlag)] == '=' {
			val := arg[len(SyntaxModeFlag)+1:]
			mode = strings.ToLower(val)
			if !slices.Contains(core.VibeSyntaxModes, mode) {
				return nil, "", errors.New("unknown --syntax value " + val + "; use both, human, or machine")
			}
			continue
		}
		out = append(out, arg)
	}
	return out, mode, nil
}

func effectiveSyntaxMode(c *checker.Checker, file *ast.SourceFile) string {
	if override := getCLISyntaxMode(); override != "" {
		return override
	}
	options := optionsFor(c, file)
	if options != nil && options.VibeLang != nil && options.VibeLang.SyntaxMode != "" {
		return options.VibeLang.SyntaxMode
	}
	return core.VibeSyntaxBoth
}

func checkSyntaxMode(c *checker.Checker, file *ast.SourceFile) {
	if !isVibeLangFile(file) || file.IsDeclarationFile {
		return
	}
	mode := effectiveSyntaxMode(c, file)
	if mode == "" || mode == core.VibeSyntaxBoth {
		return
	}
	text := file.Text()
	_, forms := parser.ParseVibeLangSyntax(file.ParseOptions(), text)
	for _, form := range forms {
		switch form.Kind {
		case parser.VibeSyntaxEffect:
			if form.Open.End() != 0 {
				// `effect { ... }` blocks are identical in human and machine modes.
				continue
			}
			word := text[form.Word.Pos():form.Word.End()]
			if mode == core.VibeSyntaxHuman && word == "ef" {
				replacement := "`effect function`"
				label := "`ef`"
				switch form.Name {
				case "ef*":
					replacement = "`effect function*`"
					label = "`ef*`"
				case "ef-method":
					replacement = "`effect`"
				}
				reportAt(c, file, form.Word, EK3014, label, core.VibeSyntaxHuman, replacement)
			} else if mode == core.VibeSyntaxMachine && word == "effect" {
				// Report only on `effect function` / `effect function*` declarations
				// and `effect` methods — NOT `effect (...) =>` arrows.
				if isEffectFunctionOrMethod(text, form) {
					label := "`effect`"
					replacement := "`ef`"
					if isEffectFunctionDecl(text, form) {
						if isProducerDecl(text, form) {
							label = "`effect function*`"
							replacement = "`ef*`"
						} else {
							label = "`effect function`"
							replacement = "`ef`"
						}
					}
					reportAt(c, file, form.Word, EK3014, label, core.VibeSyntaxMachine, replacement)
				}
			}
		case parser.VibeSyntaxBlockStatement:
			word := text[form.Head.Pos():form.Head.End()]
			if mode == core.VibeSyntaxHuman {
				switch word {
				case "unint":
					reportAt(c, file, form.Head, EK3014, "`unint`", core.VibeSyntaxHuman, "`uninterruptible`")
				case "intr":
					reportAt(c, file, form.Head, EK3014, "`intr`", core.VibeSyntaxHuman, "`interruptible`")
				}
			} else if mode == core.VibeSyntaxMachine {
				switch word {
				case "uninterruptible":
					reportAt(c, file, form.Head, EK3014, "`uninterruptible`", core.VibeSyntaxMachine, "`unint`")
				case "interruptible":
					reportAt(c, file, form.Head, EK3014, "`interruptible`", core.VibeSyntaxMachine, "`intr`")
				}
			}
		}
	}
}

func isEffectFunctionDecl(text string, form parser.VibeSyntax) bool {
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(form.Word.End())
	tok := s.Scan()
	if tok != ast.KindFunctionKeyword {
		return false
	}
	// Distinguish declaration (`effect function name`) from anonymous expression
	// (`effect function (...)`). Declarations always have a name (or `export default`).
	tok = s.Scan()
	if tok == ast.KindAsteriskToken {
		tok = s.Scan()
	}
	return tok == ast.KindIdentifier || tok >= ast.KindFirstKeyword
}

func isProducerDecl(text string, form parser.VibeSyntax) bool {
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(form.Word.End())
	if s.Scan() != ast.KindFunctionKeyword {
		return false
	}
	return s.Scan() == ast.KindAsteriskToken
}

func isEffectFunctionOrMethod(text string, form parser.VibeSyntax) bool {
	if isEffectFunctionDecl(text, form) {
		return true
	}
	// Check if `effect` starts an effect method (followed by `*` or a method name + `(` or `<`, NOT `(` or `<` arrow head or `ident =>`).
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(form.Word.End())
	tok := s.Scan()
	if tok == ast.KindOpenParenToken || tok == ast.KindLessThanToken || tok == ast.KindFunctionKeyword {
		return false
	}
	if tok == ast.KindAsteriskToken {
		return true
	}
	// Single-param arrow `effect x => ...` vs method `effect m(...)`
	next := s.Scan()
	if next == ast.KindQuestionToken {
		next = s.Scan()
	}
	return next == ast.KindOpenParenToken || next == ast.KindLessThanToken
}
