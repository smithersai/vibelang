package vibelangfuzz

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
)

// AOTDiffCase holds the VibeLang program and its independent Effect 4 counterpart.
type AOTDiffCase struct {
	VibeSource    string
	Effect4Source string
	parallel      bool
}

const aotOracleJSON = "\nconsole.log(JSON.stringify({ kind: \"effect\", called: [], events, exit }))\n"

const aotPromiseSettlement = `
const invoke = () => runPromise(main())
let pending
try {
  pending = invoke()
} catch (error) {
  throw new Error("runPromise threw instead of returning a Promise", { cause: error })
}
const settlement = await pending.then(
  value => ({ _tag: "Success" as const, value }),
  error => ({ _tag: "Rejected" as const, error }),
)
`

const aotSyncSettlement = `
const invoke = () => runSync(main())
let settlement
try {
  settlement = { _tag: "Success", value: invoke() }
} catch (error) {
  settlement = { _tag: "Rejected", error }
}
`

const aotCanonicalReasons = `
function canonicalReason(reason) {
  switch (reason._tag) {
    case "Fail": {
      const error = reason.error
      if (!error || typeof error !== "object" || !("_tag" in error)) return { _tag: "Fail", error }
      const { _tag, $tag, ...fields } = error
      return { _tag: "Fail", error: { _tag, fields } }
    }
    case "Die": {
      const defect = reason.defect
      return { _tag: "Die", defect: defect instanceof Error ? { name: defect.name, message: defect.message } : defect }
    }
    case "Interrupt": return { _tag: "Interrupt", fiberId: reason.fiberId }
    default: throw new Error("Unrecognized cause reason: " + reason._tag)
  }
}
`

const aotEffectExit = aotCanonicalReasons + `
const outcome = await Effect.runPromiseExit(main())
const exit = Exit.isSuccess(outcome) ? { _tag: "Success", value: outcome.value } : {
  _tag: "Failure", reasons: outcome.cause.reasons.map(canonicalReason),
}
` + aotOracleJSON

const aotEmittedExit = aotCanonicalReasons + `
// Query the cause attached to the thrown value only after public settlement.
const exit = settlement._tag === "Success" ? settlement : {
  _tag: "Failure", reasons: $causeOf(settlement.error).map(canonicalReason),
}
` + aotOracleJSON

type aotOracle struct{ bun, nodeModules string }

func (o aotOracle) run(pair AOTDiffCase, check func(string, vibelangaot.DiffOracleResult) error) error {
	tmpDir, err := os.MkdirTemp("", "vibelang-aot-oracle-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)
	if err := os.Symlink(o.nodeModules, filepath.Join(tmpDir, "node_modules")); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "baseline.ts"), []byte(pair.Effect4Source), 0o600); err != nil {
		return err
	}
	if err := emitAOTDiffPair(tmpDir, pair); err != nil {
		return err
	}
	want, err := runAOTDiffJSON(tmpDir, o.bun, "Effect 4", "--no-install", "run", "baseline.ts")
	if err != nil {
		return err
	}
	got, err := runAOTDiffJSON(tmpDir, o.bun, "Bun AOT TypeScript", "--no-install", "run", "main.aot.ts")
	if err != nil {
		return err
	}
	if err := CompareDiffOracleResults(want, got); err != nil {
		return fmt.Errorf("Bun AOT TypeScript: %w", err)
	}
	if check != nil {
		return check(tmpDir, want)
	}
	return nil
}

type aotEmitSystem struct {
	tsc.System
	output bytes.Buffer
}

// Writer returns the buffer that captures CLI output.
func (s *aotEmitSystem) Writer() io.Writer { return &s.output }

// ErrorWriter returns the buffer that captures CLI diagnostics.
func (s *aotEmitSystem) ErrorWriter() io.Writer { return &s.output }

func emitAOTDiffPair(tmpDir string, pair AOTDiffCase) error {
	entry := filepath.Join(tmpDir, "main.vibe")
	source, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute(entry), PathKey: tspath.PathKey(entry),
	}, pair.VibeSource)
	if diags := source.Diagnostics(); len(diags) != 0 {
		return fmt.Errorf("parse VibeLang at byte %d: %s", diags[0].Pos(), diags[0].MessageText())
	}
	if err := os.WriteFile(entry, []byte(pair.VibeSource), 0o600); err != nil {
		return err
	}
	mainTS := filepath.Join(tmpDir, "main.aot.ts")
	sys := &aotEmitSystem{}
	if status := cli.Command(context.Background(), sys, []string{entry, "--emit-only", "--threads", "2", "-o", mainTS}); status != 0 {
		return fmt.Errorf("vibelang aot exited %d: %s", status, sys.output.String())
	}
	if pair.parallel {
		if _, err := os.Stat(filepath.Join(tmpDir, "main.aot.worker.ts")); err != nil {
			return fmt.Errorf("try.all did not emit a Sendable Bun worker: %w", err)
		}
	}
	emitted, err := os.ReadFile(mainTS)
	if err != nil {
		return err
	}
	return os.WriteFile(mainTS, append(emitted, aotEmittedExit...), 0o600)
}

func runAOTDiffJSON(dir, executable, label string, args ...string) (vibelangaot.DiffOracleResult, error) {
	var wire struct {
		vibelangaot.DiffOracleResult
		Exit json.RawMessage `json:"exit"`
	}
	stdout, err := aotCommand(dir, executable, args...)
	if err != nil {
		return wire.DiffOracleResult, fmt.Errorf("%s: %w", label, err)
	}
	if err := json.Unmarshal(stdout, &wire); err != nil {
		return wire.DiffOracleResult, fmt.Errorf("%s JSON: %w\n%s", label, err, stdout)
	}
	wire.DiffOracleResult.Exit = wire.Exit
	return wire.DiffOracleResult, nil
}

func aotCommand(dir, executable string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, executable, args...)
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%w (context %v)\nstdout: %s\nstderr: %s", err, ctx.Err(), stdout, stderr.String())
	}
	return stdout, nil
}

// CompareDiffOracleResults requires completed Effects with identical canonical
// Exit payloads and ordered event traces.
func CompareDiffOracleResults(want, got vibelangaot.DiffOracleResult) error {
	toVIP := func(r vibelangaot.DiffOracleResult) (VIPOutcome, error) {
		if r.Kind != "effect" || r.Events == nil || r.Called == nil || r.Log != "" {
			return VIPOutcome{}, fmt.Errorf("incomplete Effect result: %+v", r)
		}
		exit, err := json.Marshal(r.Exit)
		return VIPOutcome{Kind: "exit", Exit: exit, Events: r.Events, Called: r.Called}, err
	}
	w, err := toVIP(want)
	if err != nil {
		return fmt.Errorf("expected result: %w", err)
	}
	g, err := toVIP(got)
	if err != nil {
		return fmt.Errorf("observed result: %w", err)
	}
	if aspect, diff := VIPCompare(w, g); aspect != "" {
		return fmt.Errorf("%s differs: %s", aspect, diff)
	}
	return nil
}
