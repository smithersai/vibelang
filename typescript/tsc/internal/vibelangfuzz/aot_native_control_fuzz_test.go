package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"
)

// FuzzAOTNativeLoops generates bounded while and for loops whose bodies
// print, accumulate, continue and break at generated iterations, and runs
// them in the native preview and in Bun; the output must be identical.
// Before the second review's fix the native preview dropped a while loop
// whole, so its body never ran.
func FuzzAOTNativeLoops(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	for _, s := range [][4]byte{{0, 3, 0, 9}, {1, 5, 2, 3}, {0, 6, 3, 4}, {1, 0, 1, 1}, {0, 7, 7, 2}} {
		f.Add(s[0], s[1], s[2], s[3])
	}
	f.Fuzz(func(t *testing.T, kind, limit, skip, stop byte) {
		n, a, b := int(limit)%8, 1+int(skip)%4, int(stop)%10
		inner := fmt.Sprintf(`    if (i %% %d === 0) { continue }
    if (i > %d) { break }
    acc = acc + i
    console.log(i, acc)`, a, b)
		var loop string
		if int(kind)%2 == 0 {
			loop = fmt.Sprintf("  while (i < %d) {\n    i = i + 1\n%s\n  }", n, inner)
		} else {
			loop = fmt.Sprintf("  for (i = 0; i < %d; i++) {\n%s\n  }", n, inner)
		}
		body := "  let i = 0\n  let acc = 0\n" + loop + "\n  console.log(\"done\", i, acc)"
		out, stderr, code := aotNativeRun(t, body, false)
		if want := aotBunEval(t, oracle, body); code != 0 || out != want {
			t.Fatalf("native exit %d\nnative %q\nbun    %q\nstderr %q\n%s", code, out, want, stderr, body)
		}
	})
}

// aotStatefulOperands read and write i; each is positive whenever i starts
// at one or more, so no product of two is a negative zero.
var aotStatefulOperands = []string{"i", "i++", "++i", "(i += 2)", "id(i++)", "id(i)", "3"}

// FuzzAOTNativeOperandOrder combines generated operands that read and write
// one variable as binary operands, call arguments, console.log arguments and
// template parts, and runs them in the native preview and in Bun. Every
// printed value and the final state must be identical: operands evaluate
// left to right, as JavaScript requires and C does not.
func FuzzAOTNativeOperandOrder(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	f.Add([]byte{1, 1, 0, 0}, byte(1))
	f.Add([]byte{3, 1, 4, 2, 5}, byte(2))
	f.Add([]byte{4, 2, 6, 3}, byte(3))
	f.Fuzz(func(t *testing.T, picks []byte, start byte) {
		if len(picks) < 2 {
			picks = append(picks, 1, 1)
		}
		ops := make([]string, 0, 6)
		for i := 0; i < len(picks) && i < 6; i++ {
			ops = append(ops, aotStatefulOperands[int(picks[i])%len(aotStatefulOperands)])
		}
		bin := []string{" + ", " - ", " * "}[int(picks[0])%3]
		body := fmt.Sprintf(`  let i = %d
  console.log(%s)
  console.log(%s)
  console.log(add(%s, %s), i)
  console.log(`+"`${%s}-${%s}`"+`, i)`, 1+int(start)%5,
			strings.Join(ops, ", "), strings.Join(ops[:2], bin), ops[0], ops[1], ops[len(ops)-1], ops[0])
		const vibe = "function id(n: number): number { return n }\nfunction add(a: number, b: number): number { return a * 10 + b }\n"
		out, stderr, code := aotNativeRunWith(t, vibe, body, false)
		if want := aotBunEvalWith(t, oracle, vibe, body); code != 0 || out != want {
			t.Fatalf("native exit %d\nnative %q\nbun    %q\nstderr %q\n%s", code, out, want, stderr, body)
		}
	})
}
