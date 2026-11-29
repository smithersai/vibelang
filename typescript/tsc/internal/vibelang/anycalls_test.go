package vibelang

import (
	"strings"
	"testing"
)

// Chapter 900: EK4409 any-call warning in a legacy Effect function - rule-evidence: docs/design/src/900-appendices.md#5048abc92958c40b
func TestAnyCallResultIgnoresErrorRecovery(t *testing.T) {
	p, file, _, _ := editorProgram(t, `import * as Effect from "effect/Effect"
export effect function missingMember(value: { present: number }) {
  try Effect.yieldNow()
  return value.missing()
}
export effect function missingName() {
  try Effect.yieldNow()
  return notDeclared()
}
export effect function genuineAny(value: any) {
  try Effect.yieldNow()
  return value()
}`)
	count := 0
	missingMember, missingName := false, false
	for _, d := range p.GetSemanticDiagnostics(t.Context(), file) {
		switch d.Code() {
		case EK4409.Code:
			count++
			if got := diagnosticWithNotes(d); !strings.Contains(got, "genuineAny") {
				t.Errorf("unexpected any-call warning: %s", got)
			}
		case 2339:
			missingMember = true
		case 2304:
			missingName = true
		}
	}
	if count != 1 || !missingMember || !missingName {
		t.Fatalf("got %d EK4409 warnings, missing member=%v, missing name=%v", count, missingMember, missingName)
	}
}

func TestAnyCallResultTracksLocalsMutationsAndContainers(t *testing.T) {
	p, file, _, _ := editorProgram(t, `import * as Effect from "effect/Effect"
export effect function intermediateEffect(fn: any) {
  try Effect.yieldNow()
  const res = fn()
  return res
}
export effect function intermediateSafeTry(fn: any) {
  try Effect.yieldNow()
  const res = try fn()
  return res
}
export effect function mutableReassign(): number!! {
  let h: any = () => 1
  h = effect () => 2
  return h()
}
export effect function chainedAliasIntermediate(): number!! {
  const a: any = effect () => 1
  const b: any = a
  const res = b()
  return res
}
export effect function objectContainer(): number!! {
  const box: any = { run: effect () => 1 }
  return box.run()
}
export effect function objectMutatedContainer(): number!! {
  const box: any = {}
  box.run = effect () => 1
  return box.run()
}
export effect function arrayContainer(): number!! {
  const fns: any = [effect () => 1]
  return fns[0]()
}
export function plainFunctionSafe(): number {
  const box: any = { run: () => 1 }
  return box.run()
}
export effect function typedContainerSafe(): number!! {
  const box = { run: (): number => 1 }
  return box.run()
}
export effect function triedContainerSafe(): number!! {
  const box: any = { run: effect () => 1 }
  return try box.run()
}
`)
	var warned []string
	for _, d := range p.GetSemanticDiagnostics(t.Context(), file) {
		if d.Code() == EK4409.Code {
			warned = append(warned, diagnosticWithNotes(d))
		}
	}
	want := []string{"intermediateEffect", "mutableReassign", "chainedAliasIntermediate", "objectContainer", "objectMutatedContainer", "arrayContainer"}
	if len(warned) != len(want) {
		t.Fatalf("got %d EK4409 warnings (%v), want %d (%v)", len(warned), warned, len(want), want)
	}
	for _, name := range want {
		found := false
		for _, w := range warned {
			if strings.Contains(w, name) {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("missing EK4409 warning for %s; got %v", name, warned)
		}
	}
}
