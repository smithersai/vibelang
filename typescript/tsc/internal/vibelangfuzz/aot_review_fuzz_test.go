package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"
)

// aotReviewArrows are nested arrow parameter lists with defaults and rest
// parameters; %d is the default value.
var aotReviewArrows = [...]string{
	"(x = %d) => x",
	"(x: number, y = %d) => x * 10 + y",
	"(...xs: number[]) => xs.length * 100 + %d",
	"(x = %d, ...rest: number[]) => x + rest.length * 1000",
	"(x?: number) => (x ?? %d) + 1",
}

// aotReviewTargets are assignment targets whose receiver, key or old value
// the right-hand effect changes.
var aotReviewTargets = [...]string{"a[i]", "o.v", "x"}

var aotReviewOps = [...]string{"=", "+=", "-=", "*=", "||=", "&&=", "??="}

// aotReviewFields are error field values that read or change n, so their
// evaluation order is observable.
var aotReviewCodes = [...]string{"n", "bump()", "(n = n + 5)", "n * 2"}
var aotReviewDetails = [...]string{`"s" + n`, `"s" + bump()`, "String(n)", `"fixed"`}

// generateAOTReviewPair builds, from seed, a VibeLang program and its
// Effect 4 twin for one of the shapes the first review found miscompiled:
// a nested arrow called with omitted or extra arguments, an assignment
// whose right side is a tried effect that changes the target, or a thrown
// error whose fields read and change state in either order.
func generateAOTReviewPair(seed []byte) AOTDiffCase {
	var b [5]byte
	copy(b[:], seed)
	mode := b[1] % 4
	input := int(b[4]) % 64
	common := fmt.Sprintf("const input: number = %d\nconst mode: number = %d\nconst events: string[] = []\nfunction record(event: string): void { events.push(event) }\n", input, mode)
	var vibe, effect string
	switch b[0] % 3 {
	case 0:
		arrow := fmt.Sprintf(aotReviewArrows[int(b[2])%len(aotReviewArrows)], int(b[3])%10)
		args := strings.TrimSuffix(strings.Repeat("input, ", int(mode)), ", ")
		vibe = fmt.Sprintf("export effect function main(): number {\n  const f = %s\n  record(\"call\")\n  return f(%s)\n}\n", arrow, args)
		effect = fmt.Sprintf("const main = () => Effect.gen(function* () {\n  const f = %s\n  record(\"call\")\n  return f(%s)\n})\n", arrow, args)
	case 1:
		target := aotReviewTargets[int(mode)%len(aotReviewTargets)]
		op := aotReviewOps[int(b[2])%len(aotReviewOps)]
		state := fmt.Sprintf(`let i = 0
const b: number[] = [11, 13, 17]
let a: number[] = [mode %% 2, 5, 7]
const a0 = a
const other = { v: 40 }
let o = { v: mode %% 3 }
const o0 = o
let x: number = mode %% 2
function change(): number {
  record("next:" + i)
  i = i + 1
  a0[0] = a0[0] + 100
  a = b
  o = other
  x = x + 1000
  return input %% %d
}
`, 2+int(b[3])%5)
		vibe = state + fmt.Sprintf("effect function next(): number!Invalid {\n  if (input === 63) throw new Invalid({ code: input, detail: \"next\" })\n  return change()\n}\nexport effect function main(): number[]!Invalid {\n  %s %s try next()\n  return [i, ...a0, ...b, o0.v, other.v, x]\n}\n", target, op)
		effect = state + fmt.Sprintf("const next = () => Effect.suspend(() => input === 63 ? Effect.fail(new Invalid({ code: input, detail: \"next\" })) : Effect.succeed(change()))\nconst main = () => Effect.gen(function* () {\n  %s %s (yield* next())\n  return [i, ...a0, ...b, o0.v, other.v, x]\n})\n", target, op)
	default:
		code := "code: " + aotReviewCodes[int(b[2])%len(aotReviewCodes)]
		detail := "detail: " + aotReviewDetails[int(b[3])%len(aotReviewDetails)]
		fields := code + ", " + detail
		if mode%2 == 1 {
			fields = detail + ", " + code
		}
		state := "let n = mode\nfunction bump(): number { n = n + 1; record(\"bump:\" + n); return n }\n"
		vibe = state + fmt.Sprintf("effect function boom(): number!Invalid {\n  record(\"boom\")\n  throw new Invalid({ %s })\n}\nexport effect function main(): number!Invalid {\n  return try boom()\n}\n", fields)
		effect = state + fmt.Sprintf("const main = () => Effect.suspend(() => {\n  record(\"boom\")\n  return Effect.fail(new Invalid({ %s }))\n})\n", fields)
	}
	return AOTDiffCase{
		VibeSource:    common + aotVibeErrors + vibe + aotPromiseSettlement,
		Effect4Source: aotEffectErrors + common + effect + aotEffectExit,
	}
}

// FuzzAOTReviewShapes compares Bun AOT execution with Effect 4 on the shapes
// generateAOTReviewPair builds. The seeds cover every arrow, target,
// operator and field order.
func FuzzAOTReviewShapes(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	for shape := range 5 {
		for mode := range 4 {
			f.Add([]byte{0, byte(mode), byte(shape), byte(shape + mode), 9})
		}
	}
	for op := range len(aotReviewOps) {
		for target := range len(aotReviewTargets) {
			f.Add([]byte{1, byte(target), byte(op), byte(op + target), 5})
		}
	}
	for code := range len(aotReviewCodes) {
		for detail := range len(aotReviewDetails) {
			f.Add([]byte{2, byte(code + detail), byte(code), byte(detail), 3})
		}
	}
	f.Fuzz(func(t *testing.T, seed []byte) {
		pair := generateAOTReviewPair(seed)
		if err := oracle.run(pair, nil); err != nil {
			t.Fatalf("seed %x: %v\nVibeLang:\n%s\nEffect 4:\n%s", seed, err, pair.VibeSource, pair.Effect4Source)
		}
	})
}
