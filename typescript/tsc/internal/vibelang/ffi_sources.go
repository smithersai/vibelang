package vibelang

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	goast "go/ast"
	goparser "go/parser"
	gotoken "go/token"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// VIP-81: Multi-language native FFI export extractors (C, Zig, Rust, Go)
// and content-addressed dynamic library compiler (zero N-API, zero node-gyp).

// FfiParamSig describes one extracted parameter of an exported native function.
type FfiParamSig struct {
	Name    string
	Type    string
	Mutable bool
}

// FfiExportedFunc describes one C-ABI function extracted from native source.
type FfiExportedFunc struct {
	Name     string
	Language string
	Params   []FfiParamSig
	Return   string
}

var (
	reCExportFunc    = regexp.MustCompile(`(?m)^(?:VIBE_EXPORT\s+|extern\s+"C"\s+)?([A-Za-z_][A-Za-z0-9_\s\*]*[\s\*])([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*[{;]`)
	reZigExportFunc  = regexp.MustCompile(`(?m)\bexport\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:callconv\([^)]*\)\s*)?([A-Za-z0-9_\*\[\]\.\s]+?)\s*\{`)
	reRustExportFunc = regexp.MustCompile(`(?ms)#\[(?:unsafe\()?no_mangle\)?\]\s*(?:pub\s+)?extern\s+"C"\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:->\s*([A-Za-z0-9_\*\s:<>]+?))?\s*\{`)
)

// ExtractFfiExportsForFile detects language by extension and extracts exports.
func ExtractFfiExportsForFile(path string) (map[string]FfiExportedFunc, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	src := string(data)
	switch strings.ToLower(filepath.Ext(path)) {
	case ".c", ".h", ".cc", ".cpp":
		return ExtractCExports(src)
	case ".zig":
		return ExtractZigExports(src)
	case ".rs":
		return ExtractRustExports(src)
	case ".go":
		return ExtractGoExports(src)
	default:
		return nil, fmt.Errorf("unsupported FFI source extension %q", filepath.Ext(path))
	}
}

// ExtractCExports parses exported C/C++ C-ABI function signatures.
func ExtractCExports(source string) (map[string]FfiExportedFunc, error) {
	cleaned := stripCComments(source)
	out := make(map[string]FfiExportedFunc)
	for _, m := range reCExportFunc.FindAllStringSubmatch(cleaned, -1) {
		retRaw, name, paramsRaw := strings.TrimSpace(m[1]), strings.TrimSpace(m[2]), strings.TrimSpace(m[3])
		if isCSkipKeyword(name) || strings.HasPrefix(retRaw, "static ") || strings.HasPrefix(retRaw, "typedef ") || strings.HasPrefix(retRaw, "return") {
			continue
		}
		retNorm, _ := normalizeCType(retRaw)
		if retNorm == "" {
			continue
		}
		params := parseCParamList(paramsRaw)
		out[name] = FfiExportedFunc{Name: name, Language: "c", Params: params, Return: retNorm}
	}
	return out, nil
}

func isCSkipKeyword(name string) bool {
	switch name {
	case "if", "for", "while", "switch", "sizeof", "main":
		return true
	default:
		return false
	}
}

func parseCParamList(raw string) []FfiParamSig {
	if raw == "" || raw == "void" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]FfiParamSig, 0, len(parts))
	for i, part := range parts {
		p := strings.TrimSpace(part)
		if p == "" || p == "void" {
			continue
		}
		typ, name := splitCParam(p, i)
		norm, mut := normalizeCType(typ)
		out = append(out, FfiParamSig{Name: name, Type: norm, Mutable: mut})
	}
	return out
}

func splitCParam(param string, idx int) (typ, name string) {
	lastPtr := strings.LastIndex(param, "*")
	if lastPtr >= 0 {
		typ = strings.TrimSpace(param[:lastPtr+1])
		name = strings.TrimSpace(param[lastPtr+1:])
		if name == "" {
			name = fmt.Sprintf("arg%d", idx)
		}
		return typ, name
	}
	fields := strings.Fields(param)
	if len(fields) <= 1 {
		return param, fmt.Sprintf("arg%d", idx)
	}
	return strings.Join(fields[:len(fields)-1], " "), fields[len(fields)-1]
}

func normalizeCType(raw string) (vibeType string, mutable bool) {
	s := strings.TrimSpace(raw)
	isConst := strings.Contains(s, "const ")
	s = strings.TrimSpace(strings.ReplaceAll(s, "const ", ""))
	if strings.Contains(s, "*") {
		base := strings.TrimSpace(strings.TrimSuffix(s, "*"))
		if base == "char" && isConst {
			return "cstring", false
		}
		if isConst {
			return "ptr<" + mapCBaseScalar(base) + ">", false
		}
		return "mut ptr<" + mapCBaseScalar(base) + ">", true
	}
	return mapCBaseScalar(s), false
}

func mapCBaseScalar(s string) string {
	switch strings.TrimSpace(s) {
	case "void":
		return "void"
	case "bool", "_Bool":
		return "bool"
	case "int8_t", "signed char":
		return "i8"
	case "uint8_t", "unsigned char":
		return "u8"
	case "int16_t", "short":
		return "i16"
	case "uint16_t", "unsigned short":
		return "u16"
	case "int32_t", "int":
		return "i32"
	case "uint32_t", "unsigned int":
		return "u32"
	case "int64_t", "long long":
		return "i64"
	case "uint64_t", "unsigned long long":
		return "u64"
	case "ssize_t", "intptr_t":
		return "isize"
	case "size_t", "uintptr_t":
		return "usize"
	case "float":
		return "f32"
	case "double":
		return "f64"
	default:
		return strings.TrimSpace(s)
	}
}

// ExtractZigExports parses `export fn` declarations from Zig source.
func ExtractZigExports(source string) (map[string]FfiExportedFunc, error) {
	out := make(map[string]FfiExportedFunc)
	for _, m := range reZigExportFunc.FindAllStringSubmatch(source, -1) {
		name := strings.TrimSpace(m[1])
		params := parseColonParams(m[2], normalizeZigType)
		ret, _ := normalizeZigType(strings.TrimSpace(m[3]))
		out[name] = FfiExportedFunc{Name: name, Language: "zig", Params: params, Return: ret}
	}
	return out, nil
}

func normalizeZigType(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(s, "[*]const ") || strings.HasPrefix(s, "*const ") {
		inner := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(s, "[*]const "), "*const "))
		return "ptr<" + inner + ">", false
	}
	if strings.HasPrefix(s, "[*]") || strings.HasPrefix(s, "*") {
		inner := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(s, "[*]"), "*"))
		return "mut ptr<" + inner + ">", true
	}
	return s, false
}

// ExtractRustExports parses `#[no_mangle] pub extern "C" fn` items from Rust source.
func ExtractRustExports(source string) (map[string]FfiExportedFunc, error) {
	out := make(map[string]FfiExportedFunc)
	for _, m := range reRustExportFunc.FindAllStringSubmatch(source, -1) {
		name := strings.TrimSpace(m[1])
		params := parseColonParams(m[2], normalizeRustType)
		retRaw := strings.TrimSpace(m[3])
		ret := "void"
		if retRaw != "" {
			ret, _ = normalizeRustType(retRaw)
		}
		out[name] = FfiExportedFunc{Name: name, Language: "rust", Params: params, Return: ret}
	}
	return out, nil
}

func normalizeRustType(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(s, "*const ") {
		inner := strings.TrimSpace(strings.TrimPrefix(s, "*const "))
		return "ptr<" + inner + ">", false
	}
	if strings.HasPrefix(s, "*mut ") {
		inner := strings.TrimSpace(strings.TrimPrefix(s, "*mut "))
		return "mut ptr<" + inner + ">", true
	}
	return s, false
}

// ExtractGoExports uses Go stdlib go/parser + go/ast to extract `//export Name` functions.
func ExtractGoExports(source string) (map[string]FfiExportedFunc, error) {
	fset := gotoken.NewFileSet()
	file, err := goparser.ParseFile(fset, "ffi.go", source, goparser.ParseComments)
	if err != nil {
		return nil, err
	}
	out := make(map[string]FfiExportedFunc)
	for _, decl := range file.Decls {
		fn, ok := decl.(*goast.FuncDecl)
		if !ok || fn.Doc == nil {
			continue
		}
		exportName := goExportDirectiveName(fn.Doc)
		if exportName == "" {
			continue
		}
		params := extractGoFuncParams(fn.Type.Params)
		ret := extractGoFuncReturn(fn.Type.Results)
		out[exportName] = FfiExportedFunc{Name: exportName, Language: "go", Params: params, Return: ret}
	}
	return out, nil
}

func goExportDirectiveName(doc *goast.CommentGroup) string {
	for _, c := range doc.List {
		if strings.HasPrefix(c.Text, "//export ") {
			return strings.TrimSpace(strings.TrimPrefix(c.Text, "//export "))
		}
	}
	return ""
}

func extractGoFuncParams(fl *goast.FieldList) []FfiParamSig {
	if fl == nil {
		return nil
	}
	var out []FfiParamSig
	for _, f := range fl.List {
		typ, mut := normalizeGoCType(f.Type)
		if len(f.Names) == 0 {
			out = append(out, FfiParamSig{Name: "_", Type: typ, Mutable: mut})
			continue
		}
		for _, id := range f.Names {
			out = append(out, FfiParamSig{Name: id.Name, Type: typ, Mutable: mut})
		}
	}
	return out
}

func extractGoFuncReturn(fl *goast.FieldList) string {
	if fl == nil || len(fl.List) == 0 {
		return "void"
	}
	typ, _ := normalizeGoCType(fl.List[0].Type)
	return typ
}

func normalizeGoCType(expr goast.Expr) (string, bool) {
	switch t := expr.(type) {
	case *goast.StarExpr:
		inner, _ := normalizeGoCType(t.X)
		return "mut ptr<" + inner + ">", true
	case *goast.SelectorExpr:
		if id, ok := t.X.(*goast.Ident); ok && id.Name == "C" {
			return mapCBaseScalar(t.Sel.Name), false
		}
		return t.Sel.Name, false
	case *goast.Ident:
		return mapGoPrimitive(t.Name), false
	default:
		return "unknown", false
	}
}

func mapGoPrimitive(name string) string {
	switch name {
	case "bool":
		return "bool"
	case "int8":
		return "i8"
	case "uint8", "byte":
		return "u8"
	case "int16":
		return "i16"
	case "uint16":
		return "u16"
	case "int32":
		return "i32"
	case "uint32":
		return "u32"
	case "int64":
		return "i64"
	case "uint64":
		return "u64"
	case "float32":
		return "f32"
	case "float64":
		return "f64"
	default:
		return name
	}
}

func parseColonParams(raw string, norm func(string) (string, bool)) []FfiParamSig {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]FfiParamSig, 0, len(parts))
	for _, part := range parts {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		name, typRaw, ok := strings.Cut(p, ":")
		if !ok {
			continue
		}
		t, mut := norm(typRaw)
		out = append(out, FfiParamSig{Name: strings.TrimSpace(name), Type: t, Mutable: mut})
	}
	return out
}

func stripCComments(src string) string {
	var b strings.Builder
	for i := 0; i < len(src); i++ {
		if i+1 < len(src) && src[i] == '/' && src[i+1] == '/' {
			for i < len(src) && src[i] != '\n' {
				i++
			}
			if i < len(src) {
				b.WriteByte('\n')
			}
			continue
		}
		if i+1 < len(src) && src[i] == '/' && src[i+1] == '*' {
			i += 2
			for i+1 < len(src) && !(src[i] == '*' && src[i+1] == '/') {
				i++
			}
			i++
			continue
		}
		b.WriteByte(src[i])
	}
	return b.String()
}

// CompileFfiSource compiles a .c, .zig, .rs, or .go source file into a
// dynamic library inside cacheDir (no N-API, no node-gyp) and returns the
// library's path.
//
// Every call builds. What a native source compiles to depends on files the
// compiler cannot list for every language (C headers, Zig imports, Rust
// modules, sibling Go files) and on the toolchain, so no key computed from
// the source file alone can say that an earlier library is still current.
// The library is named by the hash of its own bytes: an edit anywhere in
// what it was built from gives the program a new library, and an unchanged
// build finds the file it would have written already there.
func CompileFfiSource(sourcePath, cacheDir string) (string, error) {
	if _, err := os.Stat(sourcePath); err != nil {
		return "", err
	}
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		return "", err
	}
	ext := strings.ToLower(filepath.Ext(sourcePath))
	stem := strings.TrimSuffix(filepath.Base(sourcePath), filepath.Ext(sourcePath))
	// Two files of one program may import the same source and build it at
	// once: each builds its own file, and the rename that publishes it is atomic.
	scratch, err := os.MkdirTemp(cacheDir, "build-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(scratch)
	built := filepath.Join(scratch, "lib"+stem+"."+ffiSharedSuffix())
	cmd, err := buildFfiCompileCmd(runtime.GOOS, ext, sourcePath, built)
	if err != nil {
		return "", err
	}
	if output, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("compile %s failed: %w\n%s", sourcePath, err, strings.TrimSpace(string(output)))
	}
	library, err := os.ReadFile(built)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(library)
	outPath := filepath.Join(cacheDir, fmt.Sprintf("lib%s-%s.%s", stem, hex.EncodeToString(sum[:8]), ffiSharedSuffix()))
	if _, err := os.Stat(outPath); err == nil {
		return outPath, nil // the same bytes; a running program may have it open
	}
	if err := os.Rename(built, outPath); err != nil {
		return "", err
	}
	return outPath, nil
}

func ffiSharedSuffix() string {
	switch runtime.GOOS {
	case "darwin":
		return "dylib"
	case "windows":
		return "dll"
	default:
		return "so"
	}
}

// buildFfiCompileCmd is the toolchain invocation that builds sourcePath into
// the shared library outPath on goos.
//
// On macOS the linker records a library's install name inside it and takes
// the output path when none is given. outPath is in a scratch directory with
// a random name, so the name is stated: a library is named by the hash of
// its bytes, and an unchanged source must build the same bytes. rustc states
// `@rpath/<file name>` itself; a Go c-shared library is left to Go's linker.
func buildFfiCompileCmd(goos, ext, sourcePath, outPath string) (*exec.Cmd, error) {
	installName := "@rpath/" + filepath.Base(outPath)
	switch ext {
	case ".c":
		args := []string{"-shared", "-fPIC", "-O2", sourcePath, "-o", outPath}
		if goos == "darwin" {
			args = append(args, "-Wl,-install_name,"+installName)
		}
		return exec.Command("cc", args...), nil
	case ".zig":
		args := []string{"build-lib", "-dynamic", "-OReleaseFast", "-femit-bin=" + outPath}
		if goos == "darwin" {
			args = append(args, "-install_name="+installName)
		}
		return exec.Command("zig", append(args, sourcePath)...), nil
	case ".rs":
		return exec.Command("rustc", "--crate-type", "cdylib", "-O", sourcePath, "-o", outPath), nil
	case ".go":
		cmd := exec.Command("go", "build", "-buildmode=c-shared", "-o", outPath, sourcePath)
		cmd.Dir = filepath.Dir(sourcePath)
		cmd.Env = append(os.Environ(), "CGO_ENABLED=1")
		return cmd, nil
	default:
		return nil, fmt.Errorf("unsupported FFI compilation extension %q", ext)
	}
}
