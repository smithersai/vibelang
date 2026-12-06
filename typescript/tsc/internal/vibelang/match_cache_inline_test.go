package vibelang

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
)

func emitInlineMatchTestFile(t *testing.T, source string) string {
	t.Helper()
	dir := t.TempDir()
	write := func(name, text string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("package.json", `{"name":"match-inline-test","type":"module"}`)
	write("tsconfig.json", `{"compilerOptions":{"target":"es2022","lib":["esnext"],"module":"nodenext","moduleResolution":"nodenext","strict":true,"types":[],"skipLibCheck":true,"outDir":"out"},"include":["*.vibe"]}`)
	write("main.vibe", source)
	fs := bundled.WrapFS(osvfs.FS())
	cfgPath := tspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "tsconfig.json")))
	config, errs := tsoptions.GetParsedCommandLineOfConfigFile(cfgPath, &core.CompilerOptions{}, nil, fs, nil)
	if len(errs) != 0 {
		t.Fatalf("config: %v", errs)
	}
	prog := compiler.NewProgram(compiler.ProgramOptions{Config: config, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)})
	var mu sync.Mutex
	var js string
	res := prog.Emit(t.Context(), compiler.EmitOptions{WriteFile: func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
		mu.Lock()
		defer mu.Unlock()
		if filepath.Base(string(name)) == "main.js" {
			js = text
		}
		return nil
	}})
	if res.EmitSkipped {
		t.Fatalf("emit skipped: %v", res.Diagnostics)
	}
	return js
}

func TestInlineMatchPropertyCacheElidesRuntimeCache(t *testing.T) {
	js := emitInlineMatchTestFile(t, strings.Join([]string{
		`type R =`,
		`  | { readonly _tag: "Initial" }`,
		`  | { readonly _tag: "Success"; readonly value: number }`,
		`  | { readonly _tag: "Failure"; readonly error: string }`,
		`export const viaPattern = (r: R): number => match (r) {`,
		`  when { _tag: "Initial" }: 0;`,
		`  when { _tag: "Success", let value }: value;`,
		`  when { _tag: "Failure" }: -1;`,
		`}`,
		`export const isSuccess = (v: unknown): boolean => v is { _tag: "Success" }`,
	}, "\n"))
	for _, forbidden := range []string{"$matchCache", "propertyHas", "catch (matchError", ".finish()"} {
		if strings.Contains(js, forbidden) {
			t.Errorf("flat property-only match should omit %q:\n%s", forbidden, js)
		}
	}
	if !strings.Contains(js, `"value" in `) {
		t.Errorf("single-use key should emit direct in check:\n%s", js)
	}
}

func TestInlineMatchPropertyCacheFallsBackWhenUnsafe(t *testing.T) {
	cases := map[string]string{
		"nested-object": strings.Join([]string{
			`export const f = (v: unknown): number => match (v) {`,
			`  when { a: { b: 1 } }: 1;`,
			`  when { a: { b: 2 } }: 2;`,
			`  default: 0;`,
			`}`,
		}, "\n"),
		"iterator-arm": strings.Join([]string{
			`export const f = (v: unknown): number => match (v) {`,
			`  when [let x]: typeof x === "number" ? x : 0;`,
			`  when { _tag: "A" }: 1;`,
			`  default: 0;`,
			`}`,
		}, "\n"),
		"computed-key": strings.Join([]string{
			`export const f = (v: unknown, k: string): number => match (v) {`,
			`  when { [k]: 1 }: 1;`,
			`  when { [k]: 2 }: 2;`,
			`  default: 0;`,
			`}`,
		}, "\n"),
		"hoisted-is-condition": strings.Join([]string{
			`export function f(v: unknown): number {`,
			`  if (v is { _tag: "A", let x } && typeof x === "number") return x`,
			`  return 0`,
			`}`,
		}, "\n"),
	}
	for name, source := range cases {
		t.Run(name, func(t *testing.T) {
			js := emitInlineMatchTestFile(t, source)
			if !strings.Contains(js, "$matchCache()") {
				t.Errorf("%s should retain $matchCache():\n%s", name, js)
			}
		})
	}
}

func TestInlineMatchPropertyCachePreservesHygiene(t *testing.T) {
	js := emitInlineMatchTestFile(t, strings.Join([]string{
		`export function f(v: unknown): number {`,
		`  const $mh2_0 = 10`,
		`  const $mg2_0 = 20`,
		`  const $mv2_0 = 30`,
		`  const r = match (v) {`,
		`    when { _tag: "A" }: $mh2_0;`,
		`    when { _tag: "B" }: $mg2_0;`,
		`    default: $mv2_0;`,
		`  }`,
		`  return r`,
		`}`,
	}, "\n"))
	if strings.Contains(js, "$matchCache") {
		t.Errorf("expected inline cache even with colliding user names:\n%s", js)
	}
	if !strings.Contains(js, "$mh2_0$1") && !strings.Contains(js, "$mh") {
		t.Errorf("expected fresh inline cache slot name:\n%s", js)
	}
}
