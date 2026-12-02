package vibelangmapper

import (
	"context"
	"io"
	"net"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

// VIP-43: the TypeScript 7 mapper erases theorems, spec functions and proof
// blocks from canonical and executable renderings, so a file with them emits
// the JavaScript of the same file without them and projects no proof syntax
// into canonical output, while emitting a valid Supplemental virtual file for
// stock tsc to type-check the proofs.
func TestProofSyntaxErases(t *testing.T) {
	count := "export function count(xs: readonly boolean[]): number {\n%s  let total = 0\n  for (let i = 0; i < xs.length; i++) {\n%s    if (xs[i]) total++\n  }\n  return total\n}\n"
	countPrefix := "spec function countPrefix(xs: readonly boolean[], end: number): number {\n  proof {\n    assume(0 <= end && end <= xs.length)\n    ensures((r) => 0 <= r && r <= end)\n    decreases(end)\n  }\n  if (end <= 0) return 0\n  return countPrefix(xs, end - 1) + (xs[end - 1] ? 1 : 0)\n}\n"
	clamp := "export function clamp(x: number, lo: number, hi: number): number {\n  if (x < lo) return lo\n  if (x > hi) return hi\n  return x\n}\n"
	clampTheorem := "theorem clampInRange(x: number, lo: number, hi: number) {\n  assume(lo <= hi)\n  const result = clamp(x, lo, hi)\n  assert(lo <= result && result <= hi)\n}\n"
	fill := func(format string, a ...string) string {
		for _, s := range a {
			format = strings.Replace(format, "%s", s, 1)
		}
		return format
	}
	for _, c := range []struct{ name, with, without string }{
		{
			name: "spec function and proof blocks",
			with: countPrefix + fill(count,
				"  proof {\n    ensures((r) => r === countPrefix(xs, xs.length))\n  }\n",
				"    proof {\n      invariant(total === countPrefix(xs, i))\n      decreases(xs.length - i)\n    }\n"),
			without: fill(count, "", ""),
		},
		{
			name:    "theorem erases completely from canonical and executable",
			with:    clamp + clampTheorem,
			without: clamp,
		},
		{
			name:    "a proof block before a statement that starts with [",
			with:    "export function f(n: number): number {\n  let a = n\n  proof {\n    assert(a === n)\n  }\n  ;[a].forEach((x) => x)\n  return a\n}\n",
			without: "export function f(n: number): number {\n  let a = n\n  ;[a].forEach((x) => x)\n  return a\n}\n",
		},
		{
			name:    "a proof block ends the statement before it",
			with:    "export function f(n: number): number {\n  let a = n\n  proof {\n    assert(a === n)\n  }\n  (globalThis as any).seen = a\n  return a\n}\n",
			without: "export function f(n: number): number {\n  let a = n;\n  (globalThis as any).seen = a\n  return a\n}\n",
		},
		{
			name:    "modifiers and an effect spec function erase with it",
			with:    "export spec function exported(n: number): number { return n }\nspec effect function running(n: number) { return n }\nexport theorem exportedThm(n: number) { assert(n === n) }\nexport const one = 1\n",
			without: "export const one = 1\n",
		},
		{
			name:    "an import used only by proofs",
			with:    "import { helper } from \"./helper.js\"\nspec function lifted(n: number): number {\n  return helper(n)\n}\nexport function f(n: number): number {\n  proof {\n    ensures((r) => lifted(r) === lifted(r))\n  }\n  return n\n}\n",
			without: "import { helper } from \"./helper.js\"\nexport function f(n: number): number {\n  return n\n}\n",
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			js, _, diagnostics := Emit(c.with, testContext)
			assert.Equal(t, len(diagnostics), 0, "%+v", diagnostics)
			want, _, _ := Emit(c.without, testContext)
			assert.Equal(t, js, want)
			projection := Project(c.with, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%+v", projection.Diagnostics)
			for _, word := range []string{"theorem", "spec", "proof", "assume", "assert", "ensures", "invariant", "decreases", "countPrefix", "lifted", "clampInRange", "exportedThm"} {
				assert.Assert(t, !strings.Contains(projection.Text, word), "the canonical projection holds %q:\n%s", word, projection.Text)
			}
			for _, f := range projection.Purity {
				assert.Assert(t, f.Name != "countPrefix" && f.Name != "exported" && f.Name != "running" && f.Name != "lifted" && f.Name != "clampInRange" && f.Name != "exportedThm", "purity fact for erased %s", f.Name)
			}
			// Canonical span map must validate.
			assert.Assert(t, spanmap.New(projection.Segments).Validate(projection.Text, c.with) == nil)
			// Supplemental output must be emitted with valid span map.
			assert.Equal(t, len(projection.Supplemental), 1)
			supp := projection.Supplemental[0]
			assert.Assert(t, spanmap.New(supp.Segments).Validate(supp.Text, c.with) == nil, "invalid supplemental spanmap:\n%s", supp.Text)
			assert.Assert(t, len(supp.Segments) > 0, "expected proof segments in supplemental:\n%s", supp.Text)
			// Wire encoding must succeed with supplemental output.
			wire, err := TransformResult(projection)
			assert.NilError(t, err)
			assert.Equal(t, len(wire.Supplemental), 1)
		})
	}
}

func TestProofNoSupplementalWithoutProofSyntax(t *testing.T) {
	t.Parallel()
	source := "export function add(a: number, b: number): number {\n  const theorem = a\n  const spec = b\n  const proof = theorem + spec\n  return proof\n}\n"
	projection := Project(source, testContext)
	assert.Equal(t, len(projection.Diagnostics), 0, "%+v", projection.Diagnostics)
	assert.Equal(t, len(projection.Supplemental), 0)
	wire, err := TransformResult(projection)
	assert.NilError(t, err)
	assert.Equal(t, len(wire.Supplemental), 0)
}

func TestProofSupplementalProjectionDetails(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name         string
		ctx          FileContext
		source       string
		wantContains []string
		wantExt      string
	}{
		{
			name:    "theorem with assume, const, if, assert",
			ctx:     testContext,
			wantExt: ".ts",
			source: `export function clamp(x: number, lo: number, hi: number): number {
  if (x < lo) return lo
  if (x > hi) return hi
  return x
}

theorem clampInRange(x: number, lo: number, hi: number) {
  assume(lo <= hi)
  const result = clamp(x, lo, hi)
  if (lo <= hi) assert(lo <= result && result <= hi)
}
`,
			wantContains: []string{
				"declare function $assume(condition: boolean): void;",
				"declare function $assert(condition: boolean): void;",
				"declare function $ensures<R>(postcondition: (r: R) => boolean): void;",
				"declare function $invariant(condition: boolean): void;",
				"declare function $decreases(measure: number | bigint): void;",
				"function clampInRange(x: number, lo: number, hi: number) : void {",
				"$assume(lo <= hi)",
				"$assert(lo <= result && result <= hi)",
				"; void clampInRange;",
				"export {};",
			},
		},
		{
			name:    "generic theorem",
			ctx:     testContext,
			wantExt: ".ts",
			source: `theorem reverseKeepsLength<T>(xs: readonly T[]) {
  assert(xs.length >= 0)
}
`,
			wantContains: []string{
				"function reverseKeepsLength<T>(xs: readonly T[]) : void {",
				"$assert(xs.length >= 0)",
				"; void reverseKeepsLength;",
			},
		},
		{
			name:    "spec function and function/loop proof blocks",
			ctx:     testContext,
			wantExt: ".ts",
			source: `spec function isSortedFrom(xs: readonly number[], i: number): boolean {
  proof {
    assume(0 <= i)
    decreases(xs.length - i)
  }
  return i + 1 >= xs.length || (xs[i] <= xs[i + 1] && isSortedFrom(xs, i + 1))
}

export function linearSearch(xs: readonly number[], target: number): number {
  proof {
    ensures((r) => r < xs.length)
    ensures((r) => r < 0 || xs[r] === target)
  }
  let i = 0
  while (i < xs.length) {
    proof {
      invariant(0 <= i && i <= xs.length)
      invariant(!xs.slice(0, i).includes(target))
      decreases(xs.length - i)
    }
    if (xs[i] === target) return i
    i += 1
  }
  return -1
}
`,
			wantContains: []string{
				"function isSortedFrom(xs: readonly number[], i: number): boolean",
				"$assume(0 <= i)",
				"$decreases(xs.length - i)",
				"$ensures<number>((r) => r < xs.length)",
				"$ensures<number>((r) => r < 0 || xs[r] === target)",
				"$invariant(0 <= i && i <= xs.length)",
				"$invariant(!xs.slice(0, i).includes(target))",
			},
		},
		{
			name:    "hygienic helper renaming when file mentions $assume",
			ctx:     testContext,
			wantExt: ".ts",
			source: `const $assume = 1
theorem t(x: number) {
  assume(x > $assume)
  assert(x > 0)
}
`,
			wantContains: []string{
				"declare function $assume_1(condition: boolean): void;",
				"$assume_1(x > $assume)",
				"$assert(x > 0)",
			},
		},
		{
			name:    "vibex file preserves .tsx extension for supplemental",
			ctx:     FileContext{FileName: "/p/view.vibex", ModuleKey: "p/view"},
			wantExt: ".tsx",
			source: `export function double(n: number): number {
  proof {
    ensures((r) => r === n + n)
  }
  return n + n
}
theorem doubleEven(n: number) {
  assert(double(n) === n + n)
}
`,
			wantContains: []string{
				"$ensures<number>((r) => r === n + n)",
				"$assert(double(n) === n + n)",
			},
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			projection := Project(c.source, c.ctx)
			assert.Equal(t, len(projection.Diagnostics), 0, "%+v", projection.Diagnostics)
			assert.Equal(t, len(projection.Supplemental), 1)
			supp := projection.Supplemental[0]
			assert.Equal(t, supp.Extension, c.wantExt)
			sm := spanmap.New(supp.Segments)
			assert.Assert(t, sm.Validate(supp.Text, c.source) == nil, "invalid spanmap:\n%s", supp.Text)
			for _, snippet := range c.wantContains {
				assert.Assert(t, strings.Contains(supp.Text, snippet), "missing %q in supplemental:\n%s", snippet, supp.Text)
			}
			// No top-level export declarations other than `export {};`.
			assert.Equal(t, strings.Count(supp.Text, "export "), 1, "unexpected exports in supplemental:\n%s", supp.Text)
			// Ignore directives must be strictly non-overlapping and in-bounds.
			prevEnd := 0
			for _, d := range supp.DiagnosticDirectives {
				assert.Equal(t, d.Policy, contentmapper.DiagnosticDirectivePolicyIgnore)
				assert.Assert(t, d.VirtualStart >= prevEnd && d.VirtualStart < d.VirtualEnd && d.VirtualEnd <= len(supp.Text), "invalid directive %+v (prevEnd=%d, len=%d)", d, prevEnd, len(supp.Text))
				prevEnd = d.VirtualEnd
			}
		})
	}
}

// newProofCheckerProgram builds a real TypeScript 7.1 compiler.Program wired to
// vibelangmapper.Serve over an in-memory contentmapper.Host, so tests verify
// stock tsc type-checking of both canonical and supplemental outputs.
func newProofCheckerProgram(t *testing.T, files map[string]string, rootFiles []string, options *core.CompilerOptions) (*compiler.Program, func()) {
	t.Helper()
	if !bundled.Embedded {
		t.Skip("bundled lib files are not embedded")
	}
	spawner := contentmapper.SpawnerFunc(func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
		client, server := net.Pipe()
		go func() { _ = Serve(context.Background(), server) }()
		return client, nil
	})
	host := contentmapper.NewHost(t.Context(), spawner, locale.Default)
	mapper := &contentmapper.Mapper{
		Definition: contentmapper.Definition{
			Package:          "vibelang-ts-mapper",
			Extensions:       []string{".vibe", ".vibex"},
			OutputExtensions: map[string]string{".vibe": ".js", ".vibex": ".jsx"},
		},
		Manifest: contentmapper.Manifest{Name: "vibelang-ts-mapper", Version: "0.0.1", Exec: []string{"./bin/vibelang-mapper"}, DynamicConfig: true},
	}
	project := host.Project(contentmapper.ProjectSpec{
		ConfigFileName:  "/p/tsconfig.json",
		Mappers:         []*contentmapper.Mapper{mapper},
		CompilerOptions: options,
	})
	fs := vfstest.FromMap[any](nil, tspath.CaseSensitive)
	fs = bundled.WrapFS(fs)
	// Minimal prelude stub so canonical's `$PreludeLoaded` sentinel resolves in VFS.
	_ = fs.WriteFile("/p/node_modules/vibelang-ts-mapper/package.json", `{"name":"vibelang-ts-mapper","exports":{"./prelude":{"types":"./prelude.d.ts"}}}`)
	_ = fs.WriteFile("/p/node_modules/vibelang-ts-mapper/prelude.d.ts", `export type $PreludeLoaded = true;`)
	for name, content := range files {
		_ = fs.WriteFile(tspath.RootedFilePathFromNormalized(name), content)
	}
	roots := make([]tspath.RootedFilePath, len(rootFiles))
	for i, r := range rootFiles {
		roots[i] = tspath.RootedFilePathFromNormalized(r)
	}
	config := tsoptions.NewParsedCommandLine(options, roots, nil, "/p", fs.CaseSensitivity())
	config.ParsedConfig.ContentMappers = []*contentmapper.Mapper{mapper}
	program := compiler.NewProgram(compiler.ProgramOptions{
		Config:         config,
		Host:           compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, project),
		SingleThreaded: core.TSTrue,
	})
	cleanup := func() {
		_ = project.Close()
		_ = host.Close()
	}
	return program, cleanup
}

func proofTestCompilerOptions() *core.CompilerOptions {
	return &core.CompilerOptions{
		Strict:             core.TSTrue,
		NoUnusedLocals:     core.TSTrue,
		NoUnusedParameters: core.TSTrue,
		SkipLibCheck:       core.TSTrue,
		Target:             core.ScriptTargetES2022,
		Module:             core.ModuleKindESNext,
		ModuleResolution:   core.ModuleResolutionKindBundler,
	}
}

func collectAllProgramDiagnostics(ctx context.Context, program *compiler.Program, file *ast.SourceFile) []*ast.Diagnostic {
	var all []*ast.Diagnostic
	for _, sf := range append([]*ast.SourceFile{file}, file.SupplementalSourceFiles()...) {
		all = append(all, program.GetSyntacticDiagnostics(ctx, sf)...)
		all = append(all, program.GetSemanticDiagnostics(ctx, sf)...)
	}
	return all
}

func mappedOriginalText(t *testing.T, d *ast.Diagnostic, original string) string {
	t.Helper()
	sf := d.File()
	assert.Assert(t, sf != nil && sf.SpanMap() != nil, "expected mapped source file on diagnostic %v", d)
	origRange, fidelity := sf.SpanMap().VirtualToOriginalSpan(d.Loc())
	assert.Assert(t, fidelity != spanmap.FidelityNone, "diagnostic landed in synthesized text: %v", d)
	return original[origRange.Pos():origRange.End()]
}

func TestProofSupplementalTypeChecking(t *testing.T) {
	t.Parallel()

	t.Run("valid theorems, spec functions, and function/loop proof blocks type-check cleanly", func(t *testing.T) {
		t.Parallel()
		source := `export function clamp(x: number, lo: number, hi: number): number {
  proof {
    assume(lo <= hi)
    ensures((r) => lo <= r && r <= hi)
  }
  if (x < lo) return lo
  if (x > hi) return hi
  return x
}

theorem clampInRange(x: number, lo: number, hi: number) {
  assume(lo <= hi)
  const result = clamp(x, lo, hi)
  assert(lo <= result && result <= hi)
}

spec function isSortedFrom(xs: readonly number[], i: number): boolean {
  proof {
    assume(0 <= i)
    decreases(xs.length - i)
  }
  return i + 1 >= xs.length || (xs[i] <= xs[i + 1] && isSortedFrom(xs, i + 1))
}

theorem sortedSuffix(xs: readonly number[], i: number) {
  assume(0 <= i)
  assume(isSortedFrom(xs, i))
  assert(isSortedFrom(xs, i + 1))
}

export function linearSearch(xs: readonly number[], target: number): number {
  proof {
    ensures((r) => r < xs.length)
    ensures((r) => r < 0 || xs[r] === target)
  }
  let i = 0
  while (i < xs.length) {
    proof {
      invariant(0 <= i && i <= xs.length)
      invariant(!xs.slice(0, i).includes(target))
      decreases(xs.length - i)
    }
    if (xs[i] === target) return i
    i += 1
  }
  return -1
}

theorem reverseKeepsLength<T>(xs: readonly T[]) {
  assert(xs.length >= 0)
}
`
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/proofs.vibe": source}, []string{"/p/proofs.vibe"}, proofTestCompilerOptions())
		defer cleanup()

		canonical := program.GetSourceFile("/p/proofs.vibe")
		assert.Assert(t, canonical != nil)
		assert.Equal(t, len(canonical.SupplementalSourceFiles()), 1)
		diags := collectAllProgramDiagnostics(t.Context(), program, canonical)
		assert.Equal(t, len(diags), 0, "unexpected diagnostics: %v", diags)
	})

	t.Run("type errors in theorem map back to original .vibe coordinates", func(t *testing.T) {
		t.Parallel()
		source := `export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

theorem badTheorem(x: number, lo: number) {
  assume(123)
  const r = clamp(x, lo)
  assert("nope")
  assert(r > 0)
}
`
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/bad.vibe": source}, []string{"/p/bad.vibe"}, proofTestCompilerOptions())
		defer cleanup()

		canonical := program.GetSourceFile("/p/bad.vibe")
		assert.Assert(t, canonical != nil)
		assert.Equal(t, len(program.GetSemanticDiagnostics(t.Context(), canonical)), 0)
		assert.Equal(t, len(canonical.SupplementalSourceFiles()), 1)
		suppDiags := program.GetSemanticDiagnostics(t.Context(), canonical.SupplementalSourceFiles()[0])
		assert.Equal(t, len(suppDiags), 3, "got diagnostics: %v", suppDiags)
		assert.Equal(t, suppDiags[0].Code(), int32(2345))
		assert.Equal(t, mappedOriginalText(t, suppDiags[0], source), "123")
		assert.Equal(t, suppDiags[1].Code(), int32(2554))
		assert.Equal(t, mappedOriginalText(t, suppDiags[1], source), "clamp")
		assert.Equal(t, suppDiags[2].Code(), int32(2345))
		assert.Equal(t, mappedOriginalText(t, suppDiags[2], source), `"nope"`)
	})

	t.Run("type errors in spec function and function/loop proof blocks map to original .vibe coordinates", func(t *testing.T) {
		t.Parallel()
		source := `spec function badSpec(n: number): number {
  proof {
    decreases("bad")
  }
  return n
}

export function search(xs: readonly number[]): number {
  proof {
    ensures((r) => r.toUpperCase())
  }
  for (let i = 0; i < xs.length; i++) {
    proof {
      invariant(42)
      decreases(true)
      assert(badSpec(i) >= 0)
    }
  }
  return 0
}
`
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/blocks.vibe": source}, []string{"/p/blocks.vibe"}, proofTestCompilerOptions())
		defer cleanup()

		canonical := program.GetSourceFile("/p/blocks.vibe")
		assert.Assert(t, canonical != nil)
		assert.Equal(t, len(program.GetSemanticDiagnostics(t.Context(), canonical)), 0)
		suppDiags := program.GetSemanticDiagnostics(t.Context(), canonical.SupplementalSourceFiles()[0])
		assert.Equal(t, len(suppDiags), 4, "got diagnostics: %v", suppDiags)
		assert.Equal(t, suppDiags[0].Code(), int32(2345))
		assert.Equal(t, mappedOriginalText(t, suppDiags[0], source), `"bad"`)
		assert.Equal(t, suppDiags[1].Code(), int32(2339))
		assert.Equal(t, mappedOriginalText(t, suppDiags[1], source), "toUpperCase")
		assert.Equal(t, suppDiags[2].Code(), int32(2345))
		assert.Equal(t, mappedOriginalText(t, suppDiags[2], source), "42")
		assert.Equal(t, suppDiags[3].Code(), int32(2345))
		assert.Equal(t, mappedOriginalText(t, suppDiags[3], source), "true")
	})

	t.Run("user assert binding does not shadow proof assert", func(t *testing.T) {
		t.Parallel()
		source := `function assert(msg: string): string {
  return msg
}

export function f(x: number): string {
  proof {
    assert(x > 0)
    ensures((r) => r.length >= 0)
  }
  return assert(String(x))
}
`
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/shadow.vibe": source}, []string{"/p/shadow.vibe"}, proofTestCompilerOptions())
		defer cleanup()

		canonical := program.GetSourceFile("/p/shadow.vibe")
		assert.Assert(t, canonical != nil)
		diags := collectAllProgramDiagnostics(t.Context(), program, canonical)
		assert.Equal(t, len(diags), 0, "unexpected diagnostics: %v", diags)
	})

	t.Run("non-proof error is reported once by canonical and suppressed in supplemental", func(t *testing.T) {
		t.Parallel()
		source := `export function bad(): number {
  return "oops"
}

theorem ok(x: number) {
  assert(x === x)
}
`
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/nodupe.vibe": source}, []string{"/p/nodupe.vibe"}, proofTestCompilerOptions())
		defer cleanup()

		canonical := program.GetSourceFile("/p/nodupe.vibe")
		assert.Assert(t, canonical != nil)
		canonDiags := program.GetSemanticDiagnostics(t.Context(), canonical)
		assert.Equal(t, len(canonDiags), 1, "expected 1 canonical diagnostic: %v", canonDiags)
		assert.Equal(t, canonDiags[0].Code(), int32(2322))
		suppDiags := program.GetSemanticDiagnostics(t.Context(), canonical.SupplementalSourceFiles()[0])
		assert.Equal(t, len(suppDiags), 0, "expected 0 supplemental diagnostics: %v", suppDiags)
	})

	t.Run("declaration emit has zero theorem, spec, or proof footprint", func(t *testing.T) {
		t.Parallel()
		source := `spec function helper(n: number): number {
  return n + 1
}

export function inc(n: number): number {
  proof {
    ensures((r) => r === helper(n))
  }
  return n + 1
}

theorem incGt(n: number) {
  assert(inc(n) > n)
}
`
		opts := proofTestCompilerOptions()
		opts.Declaration = core.TSTrue
		opts.EmitDeclarationOnly = core.TSTrue
		program, cleanup := newProofCheckerProgram(t, map[string]string{"/p/decl.vibe": source}, []string{"/p/decl.vibe"}, opts)
		defer cleanup()

		emitted := map[string]string{}
		res := program.Emit(t.Context(), compiler.EmitOptions{
			WriteFile: func(fileName tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
				emitted[fileName.AsString()] = text
				return nil
			},
		})
		assert.Equal(t, len(res.Diagnostics), 0, "emit diagnostics: %v", res.Diagnostics)
		var canonicalDts string
		for name, content := range emitted {
			if strings.HasSuffix(name, ".d.vibe.ts") || strings.HasSuffix(name, "decl.d.ts") {
				canonicalDts = content
			}
			for _, word := range []string{"helper", "incGt", "theorem", "spec", "proof", "assume", "assert", "ensures", "invariant", "decreases"} {
				assert.Assert(t, !strings.Contains(content, word), "emitted declaration %s leaked %q:\n%s", name, word, content)
			}
		}
		assert.Assert(t, strings.Contains(canonicalDts, "export declare function inc(n: number): number;"), "unexpected canonical d.ts (%v):\n%s", emitted, canonicalDts)
	})
}
