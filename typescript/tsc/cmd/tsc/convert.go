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

func runConvert(args []string) int {
	var (
		toMode        string
		writeFiles    bool
		checkOnly     bool
		indent        = 1
		stdinFilePath string
		inputs        []string
	)
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "-h" || arg == "--help":
			fmt.Println(convertUsage)
			return 0
		case arg == "--write" || arg == "-w":
			writeFiles = true
		case arg == "--check" || arg == "-c":
			checkOnly = true
		case arg == "--to":
			if i+1 >= len(args) {
				fmt.Fprintln(os.Stderr, "vibe convert: --to requires machine or human")
				return 2
			}
			i++
			toMode = strings.ToLower(args[i])
		case strings.HasPrefix(arg, "--to="):
			toMode = strings.ToLower(strings.TrimPrefix(arg, "--to="))
		case arg == "--indent":
			if i+1 >= len(args) {
				fmt.Fprintln(os.Stderr, "vibe convert: --indent requires 0 or 1")
				return 2
			}
			i++
			v, err := strconv.Atoi(args[i])
			if err != nil || v < 0 || v > 4 {
				fmt.Fprintf(os.Stderr, "vibe convert: invalid --indent %q (expected 0..4)\n", args[i])
				return 2
			}
			indent = v
		case strings.HasPrefix(arg, "--indent="):
			raw := strings.TrimPrefix(arg, "--indent=")
			v, err := strconv.Atoi(raw)
			if err != nil || v < 0 || v > 4 {
				fmt.Fprintf(os.Stderr, "vibe convert: invalid --indent %q (expected 0..4)\n", raw)
				return 2
			}
			indent = v
		case arg == "--stdin-filepath":
			if i+1 >= len(args) {
				fmt.Fprintln(os.Stderr, "vibe convert: --stdin-filepath requires a path")
				return 2
			}
			i++
			stdinFilePath = args[i]
		case strings.HasPrefix(arg, "--stdin-filepath="):
			stdinFilePath = strings.TrimPrefix(arg, "--stdin-filepath=")
		case arg == "--":
			inputs = append(inputs, args[i+1:]...)
			i = len(args)
		case arg != "-" && strings.HasPrefix(arg, "-"):
			fmt.Fprintf(os.Stderr, "vibe convert: unknown option %s\n%s\n", arg, convertUsage)
			return 2
		default:
			inputs = append(inputs, arg)
		}
	}

	if toMode != string(vibelangfmt.ModeMachine) && toMode != string(vibelangfmt.ModeHuman) {
		fmt.Fprintf(os.Stderr, "vibe convert: missing or invalid --to (use --to=machine or --to=human)\n%s\n", convertUsage)
		return 2
	}
	if writeFiles && checkOnly {
		fmt.Fprintln(os.Stderr, "vibe convert: --write and --check cannot be combined")
		return 2
	}

	opts := vibelangfmt.ConvertOptions{
		To:     vibelangfmt.Mode(toMode),
		Indent: indent,
	}

	// Stdin mode: explicit `-`, `--stdin-filepath`, or no file inputs.
	if stdinFilePath != "" || len(inputs) == 0 || (len(inputs) == 1 && inputs[0] == "-") {
		if writeFiles {
			fmt.Fprintln(os.Stderr, "vibe convert: --write cannot be used with stdin")
			return 2
		}
		data, err := io.ReadAll(os.Stdin)
		if err != nil {
			fmt.Fprintln(os.Stderr, "vibe convert:", err)
			return 1
		}
		name := stdinFilePath
		if name == "" {
			name = "stdin.vibe"
		}
		out, err := vibelangfmt.Convert(name, string(data), opts)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if checkOnly {
			if out != string(data) {
				fmt.Fprintf(os.Stderr, "%s: needs conversion to %s\n", name, toMode)
				return 1
			}
			return 0
		}
		os.Stdout.WriteString(out)
		return 0
	}

	files, err := collectConvertFiles(inputs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibe convert:", err)
		return 1
	}
	if len(files) == 0 {
		return 0
	}
	if !writeFiles && !checkOnly && len(files) > 1 {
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
		if checkOnly {
			if after != before {
				fmt.Fprintf(os.Stderr, "%s: needs conversion to %s\n", filePath, toMode)
				dirty++
			}
			continue
		}
		if writeFiles {
			if after != before {
				if err := os.WriteFile(filePath, []byte(after), 0o644); err != nil {
					fmt.Fprintln(os.Stderr, "vibe convert:", err)
					return 1
				}
			}
			continue
		}
		os.Stdout.WriteString(after)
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
