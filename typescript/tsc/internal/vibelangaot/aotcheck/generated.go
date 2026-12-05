package aotcheck

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

const checkDir = "/vibelang-aot"

// The generated program runs on Bun. Its host globals and npm imports are
// declared loosely: the check looks for unlowered forms, not type errors.
const hostDeclarations = `declare module "bun" { export type int32 = number }
declare module "*"
declare const Bun: any
declare const process: any
declare const Buffer: any
declare function require(id: string): any
declare const module: any
declare const __dirname: string
declare const __filename: string
declare const global: typeof globalThis
declare function setImmediate(callback: (...args: any[]) => void, ...args: any[]): any
declare function clearImmediate(handle: any): void
`

const checkConfig = `{"compilerOptions":{"target":"ESNext","module":"ESNext","moduleResolution":"bundler",` +
	`"lib":["ESNext","DOM"],"types":[],"noEmit":true,"skipLibCheck":true,"allowImportingTsExtensions":true},` +
	`"files":["host.d.ts","main.aot.ts","main.aot.worker.ts"]}`

// unresolvedCodes are the TypeScript errors for a name or module that the
// generated program reads but never defines. 2585 and 2693 report a value
// read of a name that only a lib type declares, such as Console.
var unresolvedCodes = []int32{2304, 2307, 2552, 2580, 2581, 2582, 2585, 2591, 2592, 2593, 2693}

// CheckGenerated type-checks the generated Bun modules of prog and reports
// syntax errors and unresolved names. Each is a form the backend did not
// lower. A name is located in the .vibe source when it occurs there; prog may
// be nil, and then every diagnostic points into the generated code.
func CheckGenerated(prog *vibelangaot.Program, mainTS, workerTS string) []Diagnostic {
	files := map[string]any{
		checkDir + "/package.json":       `{"type":"module"}`,
		checkDir + "/tsconfig.json":      checkConfig,
		checkDir + "/host.d.ts":          hostDeclarations,
		checkDir + "/main.aot.ts":        mainTS,
		checkDir + "/main.aot.worker.ts": workerTS + "\nexport {}\n",
	}
	var memFS vfs.FS = bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	configPath := tspath.RootedFilePathFromAbsolute(checkDir + "/tsconfig.json")
	parsed, configErrors := tsoptions.GetParsedCommandLineOfConfigFile(configPath, &core.CompilerOptions{}, nil, memFS, nil)
	if len(configErrors) > 0 || parsed == nil {
		return []Diagnostic{{Code: CodeSyntax, File: "tsconfig.json", Line: 1, Column: 1, Message: "internal: cannot configure the generated-code check"}}
	}
	program := compiler.NewProgram(compiler.ProgramOptions{
		ProgramConfig: compiler.ProgramConfig{Config: parsed, SingleThreaded: core.TSTrue},
		ProgramHosts:  compiler.ProgramHosts{Host: compiler.NewCachedFSCompilerHost(memFS, bundled.LibPath(), nil, nil, nil)},
	})
	var out []Diagnostic
	for _, name := range []string{"main.aot.ts", "main.aot.worker.ts"} {
		file := program.GetSourceFile(tspath.RootedFilePathFromAbsolute(checkDir + "/" + name))
		if file == nil {
			continue
		}
		ctx := context.Background()
		for _, d := range program.GetSyntacticDiagnostics(ctx, file) {
			out = append(out, generatedDiagnostic(prog, name, file, d, CodeSyntax))
		}
		if len(out) > 0 {
			return out
		}
		for _, d := range program.GetSemanticDiagnostics(ctx, file) {
			switch {
			case d.Code() < 2000:
				out = append(out, generatedDiagnostic(prog, name, file, d, CodeSyntax))
			case slices.Contains(unresolvedCodes, d.Code()):
				out = append(out, generatedDiagnostic(prog, name, file, d, CodeUnresolved))
			}
		}
	}
	return out
}

var cannotFindName = regexp.MustCompile(`^(?:Cannot find name '([^']+)'|'([^']+)' only refers to a type)`)

// generatedDiagnostic converts a TypeScript diagnostic in the generated file
// name into an AOT diagnostic. An unresolved name that also occurs in a .vibe
// source points there, where the user can see the unsupported form.
func generatedDiagnostic(prog *vibelangaot.Program, name string, file *ast.SourceFile, d *ast.Diagnostic, code string) Diagnostic {
	msg := d.Localize(locale.Default)
	if m := cannotFindName.FindStringSubmatch(msg); m != nil && !strings.HasPrefix(m[1]+m[2], "$") {
		ident := m[1] + m[2]
		if diag, ok := locateName(prog, ident); ok {
			diag.Code = code
			diag.Message = fmt.Sprintf("vibelang aot cannot lower %s here (generated code: %s)", ident, msg)
			return diag
		}
	}
	line, col := lineColumn(file.Text(), d.Pos())
	return Diagnostic{
		Code: code, File: "<generated " + name + ">", Line: line, Column: col,
		Message: "vibelang aot cannot lower this program: generated code: " + msg,
		Snippet: lineText(file.Text(), line),
	}
}

// locateName finds the first identifier ident in prog's .vibe sources. It
// walks the syntax tree, so a mention in a comment or string never matches.
func locateName(prog *vibelangaot.Program, ident string) (Diagnostic, bool) {
	for _, f := range sourceFiles(prog) {
		text := f.Text()
		first := -1
		var walk func(n *ast.Node) bool
		walk = func(n *ast.Node) bool {
			if n.Kind == ast.KindIdentifier && n.Flags&ast.NodeFlagsReparsed == 0 && n.Text() == ident {
				if pos := skipTrivia(text, n.Pos()); first < 0 || pos < first {
					first = pos
				}
			}
			n.ForEachChild(walk)
			return false
		}
		f.AsNode().ForEachChild(walk)
		if first >= 0 {
			line, col := lineColumn(text, first)
			return Diagnostic{File: string(f.FileName()), Line: line, Column: col, Snippet: lineText(text, line)}, true
		}
	}
	return Diagnostic{}, false
}
