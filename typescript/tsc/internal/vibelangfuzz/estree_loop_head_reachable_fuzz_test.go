package vibelangfuzz

import (
	"encoding/json"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangestree"
)

const loopHeadESTreeQuote = "linters, Knip, bundlers and test runners read `.vibe`"

func TestLoopHeadESTreeQuoted(t *testing.T) {
	chapterSays(t, "007-tooling.md", loopHeadESTreeQuote)
}

// loopHeadSource writes one loop whose head the parser gives an environment of
// its own: a for try loop, or a native loop over a do expression that runs an
// Effect. Nothing in it is written after a jump.
func loopHeadSource(form, binding, body, mode uint8) string {
	bindings := []string{"const x", "let x", "const { x }", "const [x]", "const { a: [x], ...rest }"}
	bodies := []string{"{ use(x) }", "use(x);", "{ if (x) { continue } use(x) }", "{ for try (const y of inner(x)) { use(y) } }"}
	gaps := []string{" ", "\n", "/* 😀 */ ", "\r\n"}
	head := bindings[int(binding)%len(bindings)]
	gap := gaps[int(mode)%len(gaps)]
	loop := "for try" + gap + "(" + head + " of items(() => x)) "
	switch form % 3 {
	case 1:
		loop = "for try" + gap + "(" + head + " of try make()) "
	case 2:
		loop = "for" + gap + "(" + head + " of do { const made = try make(); made }) "
	}
	return "effect function f(x: number) { " + loop + bodies[int(body)%len(bodies)] + " after(x) }"
}

// A generated jump out of a loop's head environment is not source code: no
// rule that reads the tree may see a statement after it. ESLint's
// no-unreachable reported the binding of every for try loop.
func FuzzESTreeLoopHeadReachable(f *testing.F) {
	startShortBudget(f)
	for form := uint8(0); form < 3; form++ {
		for binding := uint8(0); binding < 5; binding++ {
			for body := uint8(0); body < 4; body++ {
				f.Add(form, binding, body, form+binding+body)
			}
		}
	}
	f.Fuzz(func(t *testing.T, form, binding, body, mode uint8) {
		chapterSays(t, "007-tooling.md", loopHeadESTreeQuote)
		source := loopHeadSource(form, binding, body, mode)
		name := "main.vibe"
		if mode&4 != 0 {
			name = "main.vibex"
		}
		tree, failure := vibelangestree.Parse(name, source)
		if failure != nil {
			t.Fatal(failure)
		}
		var value any
		if err := json.Unmarshal([]byte(tree), &value); err != nil {
			t.Fatal(err)
		}
		loops := 0
		var visit func(any)
		visit = func(value any) {
			switch v := value.(type) {
			case []any:
				jumped := false
				for _, child := range v {
					node, _ := child.(map[string]any)
					kind, _ := node["type"].(string)
					if jumped && kind != "" {
						Gap(t, "FuzzESTreeLoopHeadReachable", "after-jump", "%s follows a generated jump: %s", kind, source)
					}
					switch kind {
					case "BreakStatement", "ContinueStatement", "ReturnStatement", "ThrowStatement":
						jumped = true
					}
					visit(child)
				}
			case map[string]any:
				if v["type"] == "ForOfStatement" {
					loops++
				}
				for _, child := range v {
					visit(child)
				}
			}
		}
		visit(value)
		if loops == 0 {
			Gap(t, "FuzzESTreeLoopHeadReachable", "loop", "the source loop is missing from the tree: %s", source)
		}
	})
}
