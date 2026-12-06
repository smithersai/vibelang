package vibelang

import "testing"

func TestSQLPrefixDepthBudget(t *testing.T) {
	for _, expr := range []string{"NOT true", "-1", "+1"} {
		tokens, _ := lexSqlTemplate([]sqlChunk{{text: expr}}, nil)
		for _, entry := range []int{maxSqlExprDepth - 2, maxSqlExprDepth - 1} {
			p := sqlParser{tokens: tokens, depth: entry}
			result := p.parseExpr()
			if p.depth != entry {
				t.Fatalf("%s leaked depth: %d", expr, p.depth)
			}
			if entry == maxSqlExprDepth-2 {
				if result == nil || len(p.diags) != 0 {
					t.Fatalf("%s inside budget: %v", expr, p.diags)
				}
			} else if result != nil || len(p.diags) != 1 || p.diags[0].code != 8001 || p.diags[0].loc != tokens[0].loc {
				t.Fatalf("%s at limit: expected EK8001 on prefix, got %v", expr, p.diags)
			}
		}
	}
}
