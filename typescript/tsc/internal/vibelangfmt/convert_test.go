package vibelangfmt

import (
	"strings"
	"testing"
)

func TestConvertHumanMachineRoundTrip(t *testing.T) {
	human := `// Leading comment: effect function in comment stays untouched
error NotFound { id: string }

service Store {
  get(id: string): string!NotFound
}

/** JSDoc on exported effect function */
export effect function findName(id: string): string!NotFound {
  const note = "effect function uninterruptible"
  const pat = /^\d+$/
  if (pat.test(id)) return note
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

class Worker {
  effect run(id: string) {
    return findName(id) catch () => "guest"
  }
  ef(x: number) {
    return x + 1
  }
}

module rawTs {
  export function effectHelper(ef: number) {
    return ef * 2
  }
}

export effect function main() {
  const ef = 3
  const fn = (x: number) => x + 1
  const prod = ef * fn(2)
  const unint = true
  const intr = false
  return { prod, unint, intr, v: try findName("1") catch () => "fallback" }
}
`

	machine, err := Convert("main.vibe", human, ConvertOptions{To: ModeMachine, Indent: 1})
	if err != nil {
		t.Fatalf("Convert to machine failed: %v", err)
	}
	if len(machine) >= len(human) {
		t.Fatalf("expected machine form to be shorter than human form (%d >= %d):\n%s", len(machine), len(human), machine)
	}
	for _, want := range []string{
		"export ef findName(",
		"export ef* ticks(",
		"ef run(",
		"unint{",
		"intr{",
		`const note="effect function uninterruptible"`,
		`// Leading comment: effect function in comment stays untouched`,
		`/** JSDoc on exported effect function */`,
		`export function effectHelper(ef: number)`,
		`ef(x:number)`,
		`const ef=3`,
	} {
		if !strings.Contains(machine, want) {
			t.Errorf("machine output missing %q:\n%s", want, machine)
		}
	}
	if err := SameProgram(human, machine); err != nil {
		t.Fatalf("SameProgram(human, machine) failed: %v\nmachine:\n%s", err, machine)
	}

	// Idempotence: machine -> machine is a fixed point.
	machine2, err := Convert("main.vibe", machine, ConvertOptions{To: ModeMachine, Indent: 1})
	if err != nil {
		t.Fatalf("second Convert to machine failed: %v", err)
	}
	if machine2 != machine {
		t.Errorf("machine conversion not idempotent:\n--- first ---\n%s\n--- second ---\n%s", machine, machine2)
	}

	// Reverse conversion: machine -> human restores canonical human keywords.
	backHuman, err := Convert("main.vibe", machine, ConvertOptions{To: ModeHuman})
	if err != nil {
		t.Fatalf("Convert back to human failed: %v", err)
	}
	for _, want := range []string{
		"export effect function findName(",
		"export effect function* ticks(",
		"effect run(",
		"uninterruptible {",
		"interruptible {",
		`const note = "effect function uninterruptible"`,
		`export function effectHelper(ef: number)`,
	} {
		if !strings.Contains(backHuman, want) {
			t.Errorf("human output missing %q:\n%s", want, backHuman)
		}
	}
	if err := SameProgram(human, backHuman); err != nil {
		t.Fatalf("SameProgram(human, backHuman) failed: %v\nbackHuman:\n%s", err, backHuman)
	}

	// Idempotence: human -> human is a fixed point.
	backHuman2, err := Convert("main.vibe", backHuman, ConvertOptions{To: ModeHuman})
	if err != nil {
		t.Fatalf("second Convert to human failed: %v", err)
	}
	if backHuman2 != backHuman {
		t.Errorf("human conversion not idempotent:\n--- first ---\n%s\n--- second ---\n%s", backHuman, backHuman2)
	}
}

func TestConvertIndentZero(t *testing.T) {
	src := `export effect function f(x: number) {
  if (x > 0) {
    return x + 1
  }
  return 0
}
`
	flat, err := Convert("flat.vibe", src, ConvertOptions{To: ModeMachine, Indent: 0})
	if err != nil {
		t.Fatalf("Convert --indent=0 failed: %v", err)
	}
	for _, line := range strings.Split(strings.TrimSpace(flat), "\n") {
		if strings.HasPrefix(line, " ") {
			t.Errorf("expected 0-space indentation, got indented line %q in:\n%s", line, flat)
		}
	}
	if err := SameProgram(src, flat); err != nil {
		t.Fatalf("SameProgram failed on flat output: %v", err)
	}
}

func TestConvertSyntaxErrorRefuses(t *testing.T) {
	if _, err := Convert("bad.vibe", "effect function broken( {", ConvertOptions{To: ModeMachine}); err == nil {
		t.Fatal("expected syntax error to refuse conversion")
	}
}

func TestConvertPreservesEffectBlocksAndArrows(t *testing.T) {
	src := `export effect function main() {
  const blk = effect { return 42 }
  const fn = effect (x: number) => x + 1
  return try blk + try fn(1)
}
`
	machine, err := Convert("arrows.vibe", src, ConvertOptions{To: ModeMachine, Indent: 1})
	if err != nil {
		t.Fatalf("Convert failed: %v", err)
	}
	if !strings.Contains(machine, "export ef main()") {
		t.Fatalf("expected export ef main(), got:\n%s", machine)
	}
	if !strings.Contains(machine, "effect{") && !strings.Contains(machine, "effect {") {
		t.Fatalf("expected effect block keyword preserved, got:\n%s", machine)
	}
	if !strings.Contains(machine, "effect (") && !strings.Contains(machine, "effect(") {
		t.Fatalf("expected effect arrow keyword preserved, got:\n%s", machine)
	}
	if err := SameProgram(src, machine); err != nil {
		t.Fatalf("SameProgram failed: %v", err)
	}
}

func TestFormatPreservesMachineSyntax(t *testing.T) {
	src := `export ef greet(name: string) {
  unint {
    return name
  }
}

export ef* nums() {
  yield 1
}

class Svc {
  ef ping() {
    return "ok"
  }
}
`
	got, err := Format("machine.vibe", src, func(ts string) (string, error) { return ts, nil })
	if err != nil {
		t.Fatalf("Format on machine syntax failed: %v", err)
	}
	if err := SameProgram(src, got); err != nil {
		t.Fatalf("SameProgram after Format failed: %v\ngot:\n%s", err, got)
	}
	for _, want := range []string{"export ef greet", "export ef* nums", "ef ping", "unint {"} {
		if !strings.Contains(got, want) {
			t.Errorf("Format dropped machine spelling %q:\n%s", want, got)
		}
	}
}

func FuzzConvertRoundTrip(f *testing.F) {
	seeds := []string{
		`error NotFound { id: string }
export effect function f(id: string): string!NotFound {
  if (id === "1") return "ok"
  throw new NotFound({ id })
}`,
		`export effect function* stream(n: number) {
  for (let i = 0; i < n; i++) {
    yield i
  }
}`,
		`export ef run() {
  unint {
    intr {
      return 1
    }
  }
}`,
		`const obj = { ef run(x: number) { return x }, ef(y: number) { return y } }`,
		`export effect function matchIt(x: number) {
  return match (x) {
    when 0: "zero";
    default: "other";
  }
}`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, src string) {
		m, err := Convert("fuzz.vibe", src, ConvertOptions{To: ModeMachine, Indent: 1})
		if err != nil {
			return // invalid syntax or unsupported input is safely refused
		}
		if err := SameProgram(src, m); err != nil {
			t.Fatalf("human->machine violated SameProgram: %v\nsrc:\n%s\nm:\n%s", err, src, m)
		}
		h, err := Convert("fuzz.vibe", m, ConvertOptions{To: ModeHuman})
		if err != nil {
			t.Fatalf("machine->human failed on valid machine output: %v\nm:\n%s", err, m)
		}
		if err := SameProgram(src, h); err != nil {
			t.Fatalf("human->machine->human violated SameProgram: %v\nsrc:\n%s\nh:\n%s", err, src, h)
		}
	})
}
