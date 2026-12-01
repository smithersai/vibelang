package vibelangestree

import "testing"

// statementsAfterJump lists the type of every statement that follows a break,
// continue, return or throw in the same statement list.
func statementsAfterJump(value any, found *[]string) {
	switch v := value.(type) {
	case []any:
		jumped := false
		for _, child := range v {
			node, _ := child.(map[string]any)
			kind, _ := node["type"].(string)
			if jumped && kind != "" {
				*found = append(*found, kind)
			}
			switch kind {
			case "BreakStatement", "ContinueStatement", "ReturnStatement", "ThrowStatement":
				jumped = true
			}
			statementsAfterJump(child, found)
		}
	case map[string]any:
		for _, child := range v {
			statementsAfterJump(child, found)
		}
	}
}

func TestLoopHeadCellsAreReachable(t *testing.T) {
	for _, source := range []string{
		"effect function f(s: Stream.Stream<number>) { for try (const x of s) { use(x) } after() }",
		"effect function f(s: Stream.Stream<number>) { for try (let x of s) use(x) }",
		"effect function f() { for try (const { a, b: [c] } of try make()) { use(a, c) } }",
		"effect function f(xs: number[]) { for (const x of do { const y = try load(); y }) { use(x) } after() }",
		"effect function f(xs: number[]) { for concurrent (const x of xs) { use(x) } after() }",
	} {
		var found []string
		statementsAfterJump(parse(t, "main.vibe", source), &found)
		if len(found) != 0 {
			t.Errorf("statements %v follow a generated jump in %s", found, source)
		}
	}
}

func TestWrittenUnreachableStatementsStayUnreachable(t *testing.T) {
	for _, source := range []string{
		"effect function f(s: Stream.Stream<number>) { for try (const x of s) { continue; use(x) } }",
		"effect function f(s: Stream.Stream<number>) { for try (const x of s) { use(x) } return; after() }",
	} {
		var found []string
		statementsAfterJump(parse(t, "main.vibe", source), &found)
		if len(found) != 1 || found[0] != "ExpressionStatement" {
			t.Errorf("statements after a written jump = %v, want one ExpressionStatement, in %s", found, source)
		}
	}
}
