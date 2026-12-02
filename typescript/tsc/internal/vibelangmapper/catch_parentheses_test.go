package vibelangmapper

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"gotest.tools/v3/assert"
)

// The editor projection must type the handler, and executable output must
// invoke it without leaving its closing source parentheses.
func TestParenthesizedCatchHandlersInBothRenderings(t *testing.T) {
	root, err := filepath.Abs("../../../..")
	assert.NilError(t, err)
	stock := stockTypeScriptPath(t, root)
	requireStockTypeScript(t, stock)
	source, err := os.ReadFile(filepath.Join(root, "typescript/vibelang/cases/catch-handler-parentheses/main.vibe"))
	assert.NilError(t, err)
	text := "import { Effect } from \"effect\";\n" + string(source)
	projection := Project(text, testContext)
	assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
	js, _, diagnostics := Emit(text, testContext)
	assert.Equal(t, len(diagnostics), 0, "%v", diagnostics)

	dir := t.TempDir()
	runtimeTestDependencies(t, root, dir, stock)
	assert.NilError(t, os.WriteFile(filepath.Join(dir, "package.json"), []byte("{\"name\":\"vibelang-ts-mapper\",\"type\":\"module\",\"exports\":{\"./prelude\":\"./prelude.d.ts\"}}"), 0600))
	prelude, err := os.ReadFile(filepath.Join(root, "packages/ts-mapper/prelude.d.ts"))
	assert.NilError(t, err)
	assert.NilError(t, os.WriteFile(filepath.Join(dir, "prelude.d.ts"), prelude, 0600))
	runner := "\nimport * as RunEffect from \"effect/Effect\";\nconsole.log(JSON.stringify(await RunEffect.runPromise(main())));\n"
	assert.NilError(t, os.WriteFile(filepath.Join(dir, "project.ts"), []byte(projection.Text+runner), 0600))
	cmd := exec.Command(stock, "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--target", "es2022", "--module", "nodenext", "project.ts")
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	assert.NilError(t, err, "%s\n%s", out, projection.Text)
	assert.NilError(t, os.WriteFile(filepath.Join(dir, "emit.mjs"), []byte(js+runner), 0600))
	cmd = exec.Command("node", "--no-warnings", "emit.mjs")
	cmd.Dir = dir
	out, err = cmd.CombinedOutput()
	assert.NilError(t, err, "%s", out)
	assert.Equal(t, strings.TrimSpace(string(out)), "[2,7,8,9,[\"xx\"]]")
}

// currentRuntime is packages/runtime compiled from its current sources, once
// per test binary; TestMain removes it.
var currentRuntime struct {
	sync.Once
	path string
	err  error
}

// runtimeTestDependencies uses the current runtime sources and pinned Effect,
// so execution tests depend neither on an earlier parity run's package copy nor
// on a packages/runtime/dist that a fresh checkout doesn't have.
func runtimeTestDependencies(t *testing.T, root, dir, stock string) {
	t.Helper()
	effect := filepath.Join(root, "packages/runtime/node_modules/effect")
	currentRuntime.Do(func() { currentRuntime.err = buildCurrentRuntime(root, effect, stock) })
	assert.NilError(t, currentRuntime.err)
	modules := filepath.Join(dir, "node_modules")
	assert.NilError(t, os.MkdirAll(modules, 0700))
	for name, target := range map[string]string{
		"effect":           effect,
		"vibelang-runtime": currentRuntime.path,
	} {
		assert.NilError(t, os.Symlink(target, filepath.Join(modules, name)))
	}
}

// buildCurrentRuntime compiles packages/runtime with stock TypeScript into a
// temporary package that resolves the same Effect.
func buildCurrentRuntime(root, effect, stock string) error {
	pkg, err := os.MkdirTemp("", "vibelang-test-runtime-")
	if err != nil {
		return err
	}
	currentRuntime.path = pkg
	runtime := filepath.Join(root, "packages/runtime")
	manifest, err := os.ReadFile(filepath.Join(runtime, "package.json"))
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(pkg, "package.json"), manifest, 0600); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(pkg, "node_modules"), 0700); err != nil {
		return err
	}
	if err := os.Symlink(effect, filepath.Join(pkg, "node_modules/effect")); err != nil {
		return err
	}
	if out, err := exec.Command(stock, "-p", filepath.Join(runtime, "tsconfig.json"), "--outDir", filepath.Join(pkg, "dist")).CombinedOutput(); err != nil {
		return fmt.Errorf("build packages/runtime: %w: %s", err, out)
	}
	return nil
}
