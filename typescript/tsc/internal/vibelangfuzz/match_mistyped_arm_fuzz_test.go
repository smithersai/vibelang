package vibelangfuzz

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

const matchMistypedArmTarget = "FuzzMatchMistypedArmDiagnosed"

// Chapter 4, Mistyped arms: only an arm TypeScript reports may stand for a
// case the match leaves.
const matchMistypedArmQuote = "When every case left has such an arm of its own, the match reports the comparisons alone."

func TestMatchMistypedArmQuoted(t *testing.T) {
	if !strings.Contains(SpecText("004-match.md"), matchMistypedArmQuote) {
		t.Fatalf("Chapter 4 no longer says %q; review the mistyped arm oracle", matchMistypedArmQuote)
	}
}

// matchMistypedStrays are the ways an arm can test a value no case has. Only
// a written literal is a comparison TypeScript types against the subject and
// reports (TS2367); a constant, an enum member and null are not.
var matchMistypedStrays = []struct {
	name, value string
	compared    bool
}{
	{"string", `"zz"`, true},
	{"template", "`zz`", true},
	{"number", `7`, true},
	{"constant", `STRAY`, false},
	{"enum", `Stray.Member`, false},
	{"null", `null`, false},
}

// matchMistypedProgram writes a subject of two to four cases told apart by
// key, an arm for each case that covered selects, and one stray arm for each
// entry of strays. It returns the source, how many cases are left, and how
// many stray arms TypeScript reports.
func matchMistypedProgram(cases, covered, strays, flags uint8) (source string, left, compared int) {
	key := "status"
	if flags&1 != 0 {
		key = "_tag"
	}
	count := 2 + int(cases%3)
	var members, arms, values []string
	for i := 0; i < count; i++ {
		members = append(members, fmt.Sprintf("{ readonly %s: \"c%d\" }", key, i))
		values = append(values, fmt.Sprintf("{ %s: \"c%d\" }", key, i))
		if covered&(1<<i) != 0 {
			arms = append(arms, fmt.Sprintf("when { %s: \"c%d\" }: %d;", key, i, i))
		} else {
			left++
		}
	}
	for i := 0; i < int(strays%3); i++ {
		stray := matchMistypedStrays[(int(strays/3)+i*int(1+flags>>2&3))%len(matchMistypedStrays)]
		if stray.compared {
			compared++
		}
		arm := fmt.Sprintf("when { %s: %s }: -1;", key, stray.value)
		if flags&2 != 0 {
			arms = append([]string{arm}, arms...)
		} else {
			arms = append(arms, arm)
		}
	}
	if len(arms) == 0 {
		arms = append(arms, fmt.Sprintf("when { %s: \"zz\" }: -1;", key))
		compared++
	}
	source = "const STRAY = \"zz\" as const\nenum Stray { Member = \"zz\" }\n" +
		"type S = " + strings.Join(members, " | ") + "\n" +
		"const witnesses: ReadonlyArray<S> = [" + strings.Join(values, ", ") + "]\n" +
		"function probe(s: S): number { return match (s) { " + strings.Join(arms, " ") + " } }\n" +
		"export effect function main() { return witnesses.map(probe) }\n"
	return source, left, compared
}

// FuzzMatchMistypedArmDiagnosed generates matches over a literal
// discriminant with some cases left and stray arms written as a literal, a
// constant, an enum member or null. A match that leaves a case never
// compiles clean; EK4701 names the cases unless a reported comparison stands
// for each of them; and a match that compiles clean matches every case.
func FuzzMatchMistypedArmDiagnosed(f *testing.F) {
	startShortBudget(f)
	for strays := uint8(0); strays < 18; strays++ {
		f.Add(uint8(strays%3), uint8(1), strays, uint8(strays%8))
		f.Add(uint8(strays%3), uint8(0b101), strays, uint8((strays+1)%16))
		f.Add(uint8(strays%3), uint8(0b1111), strays, uint8((strays+5)%16))
	}
	w := NewWorkspace(f)
	node, err := NewNode(w.Dir)
	if err != nil {
		f.Fatal(err)
	}
	f.Fuzz(func(t *testing.T, cases, covered, strays, flags uint8) {
		TestMatchMistypedArmQuoted(t)
		source, left, compared := matchMistypedProgram(cases, covered, strays, flags)
		key := fmt.Sprintf("%d:%d:%d:%d", cases%3, covered%16, strays%18, flags%16)
		var result *Result
		var compileErr error
		within(t, "compile mistyped arm match", func() { result, compileErr = w.Compile(t.Context(), Single(source)) })
		if compileErr != nil {
			t.Fatal(compileErr)
		}
		defer result.Remove()
		missing, comparisons, dead := false, 0, false
		for _, d := range result.Diagnostics {
			switch {
			case !IsEK(d) && d.Code() == 2339 && left == 0:
				// A stray arm after every case is covered tests a subject of type never.
				dead = true
			case IsEK(d) && d.Code() == 4701:
				missing = true
			case !IsEK(d) && d.Code() == 2367:
				comparisons++
			default:
				t.Fatalf("unexpected diagnostic %v\n%s", d, source)
			}
		}
		if comparisons != compared && !dead {
			Gap(t, matchMistypedArmTarget, key, "%d TS2367, want %d: one for each stray arm written as a literal\n%s", comparisons, compared, source)
			return
		}
		if wantMissing := left > 0 && left > compared; missing != wantMissing && (left == 0 || wantMissing) {
			Gap(t, matchMistypedArmTarget, key, "%s: EK4701=%v with %d cases left and %d reported comparisons\n%s", matchMistypedArmQuote, missing, left, compared, source)
			return
		}
		if left > 0 && !missing && comparisons == 0 {
			Gap(t, matchMistypedArmTarget, key, "a match that leaves %d cases compiled without a diagnostic\n%s", left, source)
			return
		}
		if len(result.Diagnostics) == 0 {
			outcome := node.Run(result, "out/main.js", "main")
			var got []int
			if outcome.Kind != "success" || json.Unmarshal(outcome.Value, &got) != nil {
				Gap(t, matchMistypedArmTarget, key, "a match that compiled clean ran to %+v\n%s", outcome, source)
				return
			}
		}
		ExpectPending(t, matchMistypedArmTarget, key)
	})
}
