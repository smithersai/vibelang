package vibelangfuzz

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
)

// aotP0Case is a generated program whose main() returns a list of numbers,
// and the list source evaluation gives. shadows marks a program that declares
// succeed and calls it, which AOT refuses with AOT004 instead of lowering the
// call as the intrinsic (aot.md).
type aotP0Case struct {
	source  string
	want    []int
	shadows bool
}

const aotP0Entry = "\nconst out = runSync(main())\n"

// FuzzAOTP0Lowering generates programs around four P0 review findings in the
// Bun AOT backend and compares what the emitted TypeScript computes with what
// the source means: a user binding named succeed keeps its call or is refused
// with AOT004, never lowered as the intrinsic, a nested
// arrow keeps default and rest parameters, an assignment evaluates its target
// before a right-hand effect, and an unboxed error reads its field values in
// source order.
func FuzzAOTP0Lowering(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	p0Seeds(f.Add, len(aotP0Generators), []byte{0, 0, 0, 0, 0, 0, 0, 0}, []byte{1, 1, 3, 2, 1, 5, 1, 2}, []byte{2, 2, 5, 1, 3, 1, 4, 0, 2},
		[]byte{3, 3, 7, 4, 2, 0, 5, 1, 1}, []byte{4, 0, 2, 6, 5, 3, 1, 4, 3}, []byte{5, 1, 4, 3, 0, 2, 6, 1, 7}, []byte{6, 2, 6, 1, 1, 4, 2, 0}, []byte{7, 3, 1, 5, 4, 1, 0, 3})
	f.Fuzz(func(t *testing.T, seed []byte) {
		c := generateAOTP0Case(seed)
		got, err := oracle.runP0(c.source)
		if err != nil && c.shadows && strings.Contains(err.Error(), "error AOT004") {
			return
		}
		if err != nil {
			t.Fatalf("seed %x: %v\nVibeLang:\n%s", seed, err, c.source)
		}
		if !slices.Equal(got, c.want) {
			t.Fatalf("seed %x: Bun AOT returned %v, source evaluation gives %v\nVibeLang:\n%s", seed, got, c.want, c.source)
		}
	})
}

// runP0 emits source with the AOT command, runs it under Bun and returns the
// number list main() produced.
func (o aotOracle) runP0(source string) ([]int, error) {
	dir, err := os.MkdirTemp("", "vibelang-aot-p0-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	if err := os.Symlink(o.nodeModules, filepath.Join(dir, "node_modules")); err != nil {
		return nil, err
	}
	entry, mainTS := filepath.Join(dir, "main.vibe"), filepath.Join(dir, "main.aot.ts")
	if err := os.WriteFile(entry, []byte(source+aotP0Entry), 0o600); err != nil {
		return nil, err
	}
	sys := &aotEmitSystem{}
	if status := cli.Command(context.Background(), sys, []string{entry, "--emit-only", "--threads", "2", "-o", mainTS}); status != 0 {
		return nil, fmt.Errorf("vibelang aot exited %d: %s", status, sys.output.String())
	}
	emitted, err := os.ReadFile(mainTS)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(mainTS, append(emitted, "\nconsole.log(JSON.stringify(out))\n"...), 0o600); err != nil {
		return nil, err
	}
	stdout, err := aotCommand(dir, o.bun, "--no-install", "run", "main.aot.ts")
	if err != nil {
		return nil, fmt.Errorf("Bun AOT TypeScript: %w\n%s", err, emitted)
	}
	var got []int
	if err := json.Unmarshal(stdout, &got); err != nil {
		return nil, fmt.Errorf("Bun AOT TypeScript printed %q: %w\n%s", stdout, err, emitted)
	}
	return got, nil
}

var aotP0Generators = [...]func(*p0Bytes) aotP0Case{aotP0ShadowedSucceed, aotP0ArrowParameters, aotP0AssignmentOrder, aotP0ErrorFieldOrder}

func generateAOTP0Case(seed []byte) aotP0Case {
	b := &p0Bytes{data: seed}
	return aotP0Generators[b.pick(len(aotP0Generators))](b)
}

// aotP0ShadowedSucceed declares succeed as a function, a constant, a
// parameter, a local or an effect function, or leaves it the intrinsic, and
// calls it in four positions.
func aotP0ShadowedSucceed(b *p0Bytes) aotP0Case {
	decl, use := b.pick(6), b.pick(4)
	k, x, y := 1+b.pick(9), b.pick(20), b.pick(20)
	top, param, arg, local := "", "", "", ""
	call := func(n int) string { return fmt.Sprintf("succeed(%d)", n) }
	fn := func(n int) int { return n + k }
	switch decl {
	case 0:
		top = fmt.Sprintf("function succeed(n: number): number { return n + %d }\n", k)
	case 1:
		top = fmt.Sprintf("const succeed = (n: number): number => n * %d\n", k)
		fn = func(n int) int { return n * k }
	case 2:
		param, arg = "succeed: (n: number) => number", fmt.Sprintf("(n: number) => n - %d", k)
		fn = func(n int) int { return n - k }
	case 3:
		local = fmt.Sprintf("  const succeed = (n: number): number => n + %d\n", k+1)
		fn = func(n int) int { return n + k + 1 }
	case 4:
		call = func(n int) string { return fmt.Sprintf("(try succeed(%d))", n) }
		fn = func(n int) int { return n }
	default:
		top = fmt.Sprintf("effect function succeed(n: number): number { return n + %d }\n", k)
		call = func(n int) string { return fmt.Sprintf("(try succeed(%d))", n) }
	}
	body, want := "", 0
	switch use {
	case 0:
		body, want = "  return "+call(x), fn(x)
	case 1:
		body, want = fmt.Sprintf("  const v = %s\n  return v + %d", call(x), y), fn(x)+y
	case 2:
		body, want = fmt.Sprintf("  return wrap(%s)", call(x)), 2*fn(x)
	default:
		body, want = fmt.Sprintf("  return %s + %s", call(x), call(y)), fn(x)+fn(y)
	}
	source := top + "function wrap(n: number): number { return n * 2 }\n" +
		"effect function body(" + param + "): number {\n" + local + body + "\n}\n" +
		"export effect function main(): number[] {\n  return [try body(" + arg + ")]\n}\n"
	return aotP0Case{source: source, want: []int{want}, shadows: decl != 4}
}

// aotP0ArrowParameters declares one to three arrows inside an effect function
// with default, rest, optional and destructured parameters, and calls each
// with a generated number of arguments.
func aotP0ArrowParameters(b *p0Bytes) aotP0Case {
	var decls, calls []string
	var want []int
	for i := range 1 + b.pick(3) {
		shape, d, a1, a2, extra := b.pick(8), 1+b.pick(9), b.pick(9), b.pick(9), b.pick(4)
		given := b.flag()
		args := func(first string, rest ...string) string {
			if !given {
				return first
			}
			return strings.Join(append([]string{first}, rest...), ", ")
		}
		pickInt := func(without, with int) int {
			if given {
				return with
			}
			return without
		}
		spread := strings.Repeat(", 0", extra)
		arrow, call, result := "", "", 0
		switch shape {
		case 0:
			arrow, call, result = fmt.Sprintf("(x = %d) => x", d), pickStr(given, fmt.Sprint(a1), ""), pickInt(d, a1)
		case 1:
			arrow, call, result = fmt.Sprintf("(x: number, y = %d) => x + y", d), args(fmt.Sprint(a1), fmt.Sprint(a2)), pickInt(a1+d, a1+a2)
		case 2:
			arrow, call, result = "(...xs: number[]) => xs.length", strings.TrimPrefix(spread, ", "), extra
		case 3:
			arrow, call, result = "(x: number, ...xs: number[]) => x + xs.length", fmt.Sprint(a1)+spread, a1+extra
		case 4:
			arrow, call, result = fmt.Sprintf("(x?: number) => x === undefined ? %d : x", d), pickStr(given, fmt.Sprint(a1), ""), pickInt(d, a1)
		case 5:
			arrow, call, result = fmt.Sprintf("(x = %d) => { return x + 1 }", d), pickStr(given, fmt.Sprint(a1), ""), pickInt(d, a1)+1
		case 6:
			arrow, call, result = "(x: number, y = x * 2) => x + y", args(fmt.Sprint(a1), fmt.Sprint(a2)), pickInt(3*a1, a1+a2)
		default:
			arrow, call, result = fmt.Sprintf("({ a } = { a: %d }) => a", d), pickStr(given, fmt.Sprintf("{ a: %d }", a1), ""), pickInt(d, a1)
		}
		decls = append(decls, fmt.Sprintf("  const f%d = %s\n", i, arrow))
		calls = append(calls, fmt.Sprintf("f%d(%s)", i, call))
		want = append(want, result)
	}
	source := "export effect function main(): number[] {\n" + strings.Join(decls, "") + "  return [" + strings.Join(calls, ", ") + "]\n}\n"
	return aotP0Case{source: source, want: want}
}

func pickStr(cond bool, yes, no string) string {
	if cond {
		return yes
	}
	return no
}

// aotP0AssignmentOrder assigns the result of a fallible effect call that
// rewrites the index, the array, the object and the variable the target reads.
func aotP0AssignmentOrder(b *p0Bytes) aotP0Case {
	form, j, z, v, s2 := b.pick(8), 1+b.pick(2), b.pick(9), 1+b.pick(9), 20+b.pick(9)
	a, i, s, ov := []int{10, 20, 30}, 0, 5, 100
	var ev []int
	// next is what the callee does, after the target was evaluated.
	next := func() int { ev, i, a[0], s, ov = append(ev, 2), j, z, s2, 7; return v }
	stmt := ""
	switch form {
	case 0:
		stmt = "a[i] = try next()"
		a[0] = next()
	case 1:
		stmt = "a[i] += try next()"
		old := a[0]
		a[0] = old + next()
	case 2:
		stmt = "a[idx()] = try next()"
		ev = append(ev, 1)
		a[0] = next()
	case 3:
		stmt = "s += try next()"
		old := s
		s = old + next()
	case 4:
		stmt = "box().v = try next()"
		ev = append(ev, 1)
		ov = next()
	case 5:
		stmt = "a[i] -= try next()"
		old := a[0]
		a[0] = old - next()
	case 6:
		stmt = "o.v *= try next()"
		old := ov
		ov = old * next()
	default:
		stmt = "a[1] = try next()"
		a[1] = next()
	}
	source := fmt.Sprintf(`error N { n: number }
let i = 0
let s = 5
const a: number[] = [10, 20, 30]
const o = { v: 100 }
const ev: number[] = []
function idx(): number { ev.push(1); return i }
function box(): { v: number } { ev.push(1); return o }
effect function next(): number!N {
  if (i > 5) throw new N({ n: 1 })
  ev.push(2)
  i = %d
  a[0] = %d
  s = %d
  o.v = 7
  return %d
}
effect function run(): number!N {
  %s
  return 0
}
export effect function main(): number[] {
  const r = try (run() catch (e) => -1)
  return [a[0], a[1], a[2], i, s, o.v, r].concat(ev)
}
`, j, z, s2, v, stmt)
	return aotP0Case{source: source, want: append([]int{a[0], a[1], a[2], i, s, ov, 0}, ev...)}
}

// aotP0ErrorFieldOrder throws an error whose field values read and change one
// variable, with the literal's fields in a generated order.
func aotP0ErrorFieldOrder(b *p0Bytes) aotP0Case {
	n, x := 2+b.pick(3), b.pick(5)
	viaFail := b.flag()
	order := make([]int, n)
	for i := range order {
		order[i] = i
	}
	for i := n - 1; i > 0; i-- {
		j := b.pick(i + 1)
		order[i], order[j] = order[j], order[i]
	}
	source := fmt.Sprintf("let x = %d\nfunction bump(): number { x = x + 1; return x }\nfunction peek(): number { return x }\nerror E {", x)
	want := make([]int, n+1)
	var inits, reads []string
	for i := range n {
		source += fmt.Sprintf(" f%d: number;", i)
		reads = append(reads, fmt.Sprintf("e.f%d", i))
	}
	for _, field := range order {
		text, value := "", 0
		switch kind, lit := b.pick(6), b.pick(50); kind {
		case 0:
			text, value = "x", x
		case 1:
			x++
			text, value = "bump()", x
		case 2:
			text, value = fmt.Sprint(lit), lit
		case 3:
			text, value = "x * 2", x*2
		case 4:
			text, value = "peek()", x
		default:
			x++
			text, value = "bump() + x", 2*x
		}
		inits = append(inits, fmt.Sprintf("f%d: %s", field, text))
		want[field] = value
	}
	want[n] = x
	throw := "throw new E({ " + strings.Join(inits, ", ") + " })"
	if viaFail {
		throw = "return try fail(new E({ " + strings.Join(inits, ", ") + " }))"
	}
	source += " }\neffect function raise(): number[]!E {\n  " + throw + "\n}\n" +
		"export effect function main(): number[] {\n  return raise() catch (e) => [" + strings.Join(reads, ", ") + ", x]\n}\n"
	return aotP0Case{source: source, want: want}
}
