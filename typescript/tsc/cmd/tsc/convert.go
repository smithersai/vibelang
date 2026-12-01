package main

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

const convertUsage = `usage: vibe convert --to=machine|human [--write | --check] [--indent=0|1] [--stdin-filepath=<path>] [files-or-dirs...]

Losslessly converts .vibe and .vibex files between human and machine representations (VIP-82),
verifying exact AST and module-body equivalence via SameProgram before writing or printing.`

// convertFlags is the parsed `vibe convert` command line.
type convertFlags struct {
	toMode        string
	writeFiles    bool
	checkOnly     bool
	indent        int
	stdinFilePath string
	inputs        []string
}

func runConvert(args []string) int {
	flags, code, done := parseConvertArgs(args)
	if done {
		return code
	}
	if flags.toMode != string(vibelangfmt.ModeMachine) && flags.toMode != string(vibelangfmt.ModeHuman) {
		fmt.Fprintf(os.Stderr, "vibe convert: missing or invalid --to (use --to=machine or --to=human)\n%s\n", convertUsage)
		return 2
	}
	if flags.writeFiles && flags.checkOnly {
		fmt.Fprintln(os.Stderr, "vibe convert: --write and --check cannot be combined")
		return 2
	}
	opts := vibelangfmt.ConvertOptions{To: vibelangfmt.Mode(flags.toMode), Indent: flags.indent}
	// Stdin mode: explicit `-`, `--stdin-filepath`, or no file inputs.
	if flags.stdinFilePath != "" || len(flags.inputs) == 0 || (len(flags.inputs) == 1 && flags.inputs[0] == "-") {
		return runConvertStdin(flags, opts)
	}
	return runConvertFiles(flags, opts)
}

// parseConvertArgs reads the command line. done reports that the command is
// finished (help or a usage error) and code is its exit status.
func parseConvertArgs(args []string) (flags convertFlags, code int, done bool) {
	flags.indent = 1
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, hasValue := strings.Cut(arg, "=")
		switch {
		case arg == "-h" || arg == "--help":
			fmt.Println(convertUsage)
			return flags, 0, true
		case arg == "--write" || arg == "-w":
			flags.writeFiles = true
		case arg == "--check" || arg == "-c":
			flags.checkOnly = true
		case name == "--to" || name == "--indent" || name == "--stdin-filepath":
			if !hasValue {
				if i+1 >= len(args) {
					fmt.Fprintf(os.Stderr, "vibe convert: %s requires a value\n", name)
					return flags, 2, true
				}
				i++
				value = args[i]
			}
			if !setConvertValue(&flags, name, value) {
				return flags, 2, true
			}
		case arg == "--":
			flags.inputs = append(flags.inputs, args[i+1:]...)
			i = len(args)
		case arg != "-" && strings.HasPrefix(arg, "-"):
			fmt.Fprintf(os.Stderr, "vibe convert: unknown option %s\n%s\n", arg, convertUsage)
			return flags, 2, true
		default:
			flags.inputs = append(flags.inputs, arg)
		}
	}
	return flags, 0, false
}

// setConvertValue stores one valued option and reports whether it was valid.
func setConvertValue(flags *convertFlags, name string, value string) bool {
	switch name {
	case "--to":
		flags.toMode = strings.ToLower(value)
	case "--indent":
		v, err := strconv.Atoi(value)
		if err != nil || v < 0 || v > 4 {
			fmt.Fprintf(os.Stderr, "vibe convert: invalid --indent %q (expected 0..4)\n", value)
			return false
		}
		flags.indent = v
	case "--stdin-filepath":
		flags.stdinFilePath = value
	}
	return true
}

func runConvertStdin(flags convertFlags, opts vibelangfmt.ConvertOptions) int {
	if flags.writeFiles {
		fmt.Fprintln(os.Stderr, "vibe convert: --write cannot be used with stdin")
		return 2
	}
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibe convert:", err)
		return 1
	}
	name := flags.stdinFilePath
	if name == "" {
		name = "stdin.vibe"
	}
	out, err := vibelangfmt.Convert(name, string(data), opts)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if flags.checkOnly {
		if out != string(data) {
			fmt.Fprintf(os.Stderr, "%s: needs conversion to %s\n", name, flags.toMode)
			return 1
		}
		return 0
	}
	return printConverted(out)
}

func runConvertFiles(flags convertFlags, opts vibelangfmt.ConvertOptions) int {
	files, err := collectConvertFiles(flags.inputs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibe convert:", err)
		return 1
	}
	if !flags.writeFiles && !flags.checkOnly && len(files) > 1 {
		fmt.Fprintln(os.Stderr, "vibe convert: pass --write or --check when converting multiple files")
		return 2
	}
	dirty := 0
	for _, filePath := range files {
		data, err := os.ReadFile(filePath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "vibe convert:", err)
			return 1
		}
		before := string(data)
		after, err := vibelangfmt.Convert(filePath, before, opts)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		switch {
		case flags.checkOnly:
			if after != before {
				fmt.Fprintf(os.Stderr, "%s: needs conversion to %s\n", filePath, flags.toMode)
				dirty++
			}
		case flags.writeFiles:
			if after == before {
				continue
			}
			if err := replaceFileAtomic(filePath, []byte(after), writeAll); err != nil {
				fmt.Fprintln(os.Stderr, "vibe convert:", err)
				return 1
			}
		default:
			if code := printConverted(after); code != 0 {
				return code
			}
		}
	}
	if dirty > 0 {
		return 1
	}
	return 0
}

func collectConvertFiles(inputs []string) ([]string, error) {
	var files []string
	seen := map[string]bool{}
	skipDir := map[string]bool{
		"node_modules": true,
		".git":         true,
		".jj":          true,
		"dist":         true,
		".vibe":        true,
	}
	for _, input := range inputs {
		info, err := os.Stat(input)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			if !seen[input] {
				seen[input] = true
				files = append(files, input)
			}
			continue
		}
		err = filepath.WalkDir(input, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if d.IsDir() {
				if path != input && skipDir[d.Name()] {
					return filepath.SkipDir
				}
				return nil
			}
			if isConvertibleVibeFile(path) && !seen[path] {
				seen[path] = true
				files = append(files, path)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	slices.Sort(files)
	return files, nil
}

func isConvertibleVibeFile(path string) bool {
	if strings.HasSuffix(path, ".d.vibe.ts") || strings.HasSuffix(path, ".d.vibex.ts") {
		return false
	}
	return strings.HasSuffix(path, ".vibe") || strings.HasSuffix(path, ".vibex")
}
