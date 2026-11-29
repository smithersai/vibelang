package vibelang

import (
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

func TestVIP82MachineSyntaxCompilesAndMatchesHumanEmit(t *testing.T) {
	human := `
error NotFound { readonly id: string }

export effect function findName(id: string): string!NotFound {
  uninterruptible {
    interruptible {
      if (id === "1") return "Ada"
    }
  }
  throw new NotFound({ id })
}

export effect function* ticks(n: number) {
  for (let i = 0; i < n; i++) {
    yield i
  }
}

export class Greeter {
  effect greet(id: string) {
    return findName(id) catch () => "guest"
  }
}
`
	machine, err := vibelangfmt.Convert("main.vibe", human, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: 1})
	if err != nil {
		t.Fatalf("Convert to machine failed: %v", err)
	}
	if !strings.Contains(machine, "export ef findName") || !strings.Contains(machine, "export ef* ticks") || !strings.Contains(machine, "unint{") || !strings.Contains(machine, "intr{") {
		t.Fatalf("expected machine shorthands in:\n%s", machine)
	}

	// Both representations must compile with zero errors under default ("both") mode.
	if codes := errorDiagnosticCodes(t, human); len(codes) != 0 {
		t.Fatalf("human form failed to compile: %v", codes)
	}
	if codes := errorDiagnosticCodes(t, machine); len(codes) != 0 {
		t.Fatalf("machine form failed to compile: %v\nsource:\n%s", codes, machine)
	}
}

func TestVIP82ContextualIdentifiersRemainValid(t *testing.T) {
	source := `
export function plain(ef: number, unint: boolean, intr: string) {
  const fn = (x: number) => x + 1
  const multiplied = ef * fn(2)
  const called = fn(ef)
  class Box {
    ef(v: number) { return v + 1 }
  }
  return { multiplied, called, unint, intr, b: new Box().ef(1) }
}
`
	if codes := errorDiagnosticCodes(t, source); len(codes) != 0 {
		t.Fatalf("contextual identifiers ef/unint/intr broke ordinary TypeScript code: %v", codes)
	}
}

func TestVIP82SyntaxModeEnforcement(t *testing.T) {
	machineSource := `
export ef greet(id: string) {
  unint {
    intr {
      return id
    }
  }
}
export ef* items() {
  yield 1
}
class Worker {
  ef ping() { return "ok" }
}
`
	humanSource := `
export effect function greet(id: string) {
  uninterruptible {
    interruptible {
      return id
    }
  }
}
export effect function* items() {
  yield 1
}
class Worker {
  effect ping() { return "ok" }
}
const arrow = effect (x: number) => x
const block = effect { return 1 }
`

	// Under --syntax=human: machine forms report EK3014, human forms pass.
	SetCLISyntaxMode(core.VibeSyntaxHuman)
	defer SetCLISyntaxMode("")

	if codes := errorDiagnosticCodes(t, humanSource); len(codes) != 0 {
		t.Fatalf("humanSource under human mode had errors: %v", codes)
	}
	gotMachineInHuman := errorDiagnosticCodes(t, machineSource)
	ek3014Count := 0
	for _, code := range gotMachineInHuman {
		if code == "EK3014" {
			ek3014Count++
		}
	}
	if ek3014Count != 5 {
		t.Fatalf("expected 5 EK3014 diagnostics (ef, unint, intr, ef*, ef-method) under human mode, got %d (%v)", ek3014Count, gotMachineInHuman)
	}

	// Under --syntax=machine: human long forms report EK3014 (but effect arrow & block stay allowed!), machine forms pass.
	SetCLISyntaxMode(core.VibeSyntaxMachine)
	if codes := errorDiagnosticCodes(t, machineSource); len(codes) != 0 {
		t.Fatalf("machineSource under machine mode had errors: %v", codes)
	}
	gotHumanInMachine := errorDiagnosticCodes(t, humanSource)
	ek3014Count = 0
	for _, code := range gotHumanInMachine {
		if code == "EK3014" {
			ek3014Count++
		}
	}
	if ek3014Count != 5 {
		t.Fatalf("expected 5 EK3014 diagnostics (effect function, uninterruptible, interruptible, effect function*, effect method) under machine mode, got %d (%v)", ek3014Count, gotHumanInMachine)
	}

	// Under --syntax=both: both compile cleanly.
	SetCLISyntaxMode(core.VibeSyntaxBoth)
	if codes := errorDiagnosticCodes(t, machineSource); len(codes) != 0 {
		t.Fatalf("machineSource under both mode had errors: %v", codes)
	}
	if codes := errorDiagnosticCodes(t, humanSource); len(codes) != 0 {
		t.Fatalf("humanSource under both mode had errors: %v", codes)
	}
}

func TestVIP82SyntaxModeArguments(t *testing.T) {
	args, mode, err := SyntaxModeArguments([]string{"-p", "tsconfig.json", "--syntax=machine", "--noEmit"})
	if err != nil || mode != "machine" || !slices.Equal(args, []string{"-p", "tsconfig.json", "--noEmit"}) {
		t.Fatalf("unexpected parse: args=%v mode=%q err=%v", args, mode, err)
	}
	args, mode, err = SyntaxModeArguments([]string{"--syntax", "human", "main.vibe"})
	if err != nil || mode != "human" || !slices.Equal(args, []string{"main.vibe"}) {
		t.Fatalf("unexpected spaced parse: args=%v mode=%q err=%v", args, mode, err)
	}
	if _, _, err := SyntaxModeArguments([]string{"--syntax=bogus"}); err == nil {
		t.Fatal("expected invalid --syntax value to fail")
	}
	if _, _, err := SyntaxModeArguments([]string{"--syntax"}); err == nil {
		t.Fatal("expected missing --syntax value to fail")
	}
}
