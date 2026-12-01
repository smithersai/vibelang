package parser

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

func parseVibeDeferFile(t *testing.T, text string) *ast.SourceFile {
	t.Helper()
	opts := ast.SourceFileParseOptions{
		FileName: "/test.vibe",
		PathKey:  "/test.vibe",
	}
	return ParseSourceFile(opts, text, core.ScriptKindTS)
}

func TestVibeLangDeferFormsInEffectCode(t *testing.T) {
	src := `
effect function work() {
  defer cleanup()
  defer try orDie(tmp.remove())
  defer {
    log("block")
  }
  defer (exit) {
    log(exit._tag)
  }
}
const arrow = effect () => {
  defer cleanup()
}
class Box {
  effect close() {
    defer this.dispose()
  }
}
const blk = effect {
  defer cleanup()
}
effect function* gen() {
  defer cleanup()
  yield 1
}
`
	file := parseVibeDeferFile(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v", file.Diagnostics())
	}
	defers := VibeLangDeferStatements(file)
	if len(defers) != 8 {
		t.Fatalf("expected 8 defer statements, got %d", len(defers))
	}
	exprCount, blockCount, exitCount := 0, 0, 0
	for _, info := range defers {
		switch {
		case info.ExprForm:
			exprCount++
		case info.ExitBinding != nil:
			exitCount++
		default:
			blockCount++
		}
	}
	if exprCount != 6 || blockCount != 1 || exitCount != 1 {
		t.Fatalf("unexpected defer form counts: expr=%d block=%d exit=%d", exprCount, blockCount, exitCount)
	}
}

func TestVibeLangDeferIdentifierOutsideEffectCode(t *testing.T) {
	src := `
function plain(fn: (x: number) => void) {
  const defer = 1
  const obj = { defer: 2 }
  fn(defer + obj.defer)
}
function callDefer(defer: (x: number) => void) {
  defer(1)
  defer(2)
  {
    const a = 3
  }
}
async function asyncPlain(defer: () => Promise<number>) {
  return await defer()
}
import defer * as ns from "./mod"
`
	file := parseVibeDeferFile(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics in plain/async code: %v", file.Diagnostics())
	}
	if got := len(VibeLangDeferStatements(file)); got != 0 {
		t.Fatalf("expected 0 defer statements for ordinary identifier uses, got %d", got)
	}
}

func TestVibeLangDeferRecoveryOutsideEffectCode(t *testing.T) {
	src := `
function plain() {
  defer {
    cleanup()
  }
  defer (exit) {
    cleanup(exit)
  }
}
`
	file := parseVibeDeferFile(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("expected clean parser recovery for unambiguous defer outside effect code, got %v", file.Diagnostics())
	}
	if got := len(VibeLangDeferStatements(file)); got != 2 {
		t.Fatalf("expected 2 recovered defer statements outside effect code, got %d", got)
	}
}

func TestVibeLangDeferLineBreakASI(t *testing.T) {
	src := `
effect function f(defer: number) {
  defer
  {
    const x = 1
  }
  defer as number
}
`
	file := parseVibeDeferFile(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics for ASI defer: %v", file.Diagnostics())
	}
	if got := len(VibeLangDeferStatements(file)); got != 0 {
		t.Fatalf("expected 0 defer statements across newline/as, got %d", got)
	}
}

// An existing binding named `defer` keeps its meaning inside effect code when
// the next token continues an expression that starts with that identifier.
func TestVibeLangDeferIdentifierInsideEffectCode(t *testing.T) {
	src := `
import { defer } from "lodash"
declare const flush: () => void
declare const x: number
effect function f() {
  defer(() => flush())
  defer()
  defer[0]
  defer + 1
  defer - x
  defer / x
  defer < x
  defer` + "`tag`" + `
  defer!.name
  return 1
}
`
	file := parseVibeDeferFile(t, src)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v", file.Diagnostics())
	}
	if got := len(VibeLangDeferStatements(file)); got != 0 {
		t.Fatalf("expected 0 defer statements for identifier uses in effect code, got %d", got)
	}
}
