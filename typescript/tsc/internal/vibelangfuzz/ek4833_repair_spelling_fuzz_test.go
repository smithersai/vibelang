package vibelangfuzz

import (
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// mig-alchemy: EK4833 once suggested (A)!E! for a grouped body return type,
// which is TS17019, and "write ." inside an EK4810 assertion. Chapter 1 says
// an omitted slot is never and is never inferred, so the suggested spelling
// must carry exactly the contract of the Effect.Effect<…> it replaces.
const ek4833RepairQuote = "An omitted slot is `never`, as Effect's own defaults make it. It is never inferred"

var ek4833RepairHomes = []struct{ key, before, after string }{
	{"alias", "export type Sample = ", "\n"},
	{"parameter", "export function take(p: ", ") { return p }\n"},
	{"body-service", "export effect function run(): ", " {\n  return try (try Users).find(\"x\")\n}\n"},
	{"body-fail", "export function fail(): ", " {\n  return Effect.fail(new Gone({ id: \"x\" }))\n}\n"},
	{"assertion", "export function narrow(p: number!Gone!unknown) {\n  return p as ", "\n}\n"},
}
var ek4833RepairSuccesses = []string{"number", "number | string", "() => number"}
var ek4833RepairSlots = []string{"", ", Gone", ", Gone | Timeout", ", Gone, Users", ", never, Users", ", Gone, never"}

const ek4833RepairPrelude = "import * as Effect from \"effect/Effect\"\n\nerror Gone { id: string }\nerror Timeout\n\n" +
	"service Users {\n  static readonly key = \"app/Users\"\n  find(id: string): number!Gone\n}\n\n"

func ek4833RepairQuoted(t testing.TB) {
	t.Helper()
	if !strings.Contains(SpecText("001-functions.md"), ek4833RepairQuote) {
		t.Fatalf("Chapter 1 no longer says %q", ek4833RepairQuote)
	}
}

// ek4833Errors compiles source and returns its error codes at their
// lines, and the EK4833 advisories.
func ek4833Errors(t testing.TB, w *Workspace, source string) ([]string, []*ast.Diagnostic) {
	t.Helper()
	r, err := w.Compile(t.Context(), Single(source))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Remove()
	var errors []string
	var advisories []*ast.Diagnostic
	for _, d := range r.Diagnostics {
		if d.Category() == diagnostics.CategoryError {
			line := strings.Count(source[:min(d.Pos(), len(source))], "\n")
			errors = append(errors, d.Source()+":"+strconv.Itoa(int(d.Code()))+"@"+strconv.Itoa(line))
		}
		if d.Source() == "EK" && d.Code() == 4833 {
			advisories = append(advisories, d)
		}
	}
	slices.Sort(errors)
	return errors, advisories
}

// checkEk4833Repair applies the spelling EK4833 names and requires the
// result to parse and to have the original's errors at the same lines.
func checkEk4833Repair(t testing.TB, w *Workspace, source string) {
	t.Helper()
	before, advisories := ek4833Errors(t, w, source)
	if len(advisories) != 1 {
		t.Fatalf("one written Effect.Effect needs one EK4833 advisory, got %d\n%s", len(advisories), source)
	}
	d := advisories[0]
	text := d.MessageText()
	at := strings.LastIndex(text, "; write ")
	if at < 0 || !strings.HasSuffix(text, ".") {
		t.Fatalf("EK4833 names no spelling: %q\n%s", text, source)
	}
	spelling := strings.TrimSpace(strings.TrimSuffix(text[at+len("; write "):], "."))
	if spelling == "" || strings.HasSuffix(spelling, "!") && !strings.HasSuffix(spelling, "!!") {
		t.Fatalf("EK4833 suggests %q, an empty or dangling spelling\n%s", spelling, source)
	}
	repaired := source[:d.Pos()] + spelling + source[d.End():]
	after, _ := ek4833Errors(t, w, repaired)
	if !slices.Equal(before, after) {
		t.Fatalf("the EK4833 spelling %q changes the program's errors\nbefore %v\nafter  %v\n%s\n---\n%s", spelling, before, after, source, repaired)
	}
}

// FuzzEk4833RepairSpelling writes Effect.Effect<A[, E[, R]]> in a type alias,
// a parameter, body return annotations with and without a service, and an
// assertion that drops R (EK4810), with grouped and ungrouped A.
func FuzzEk4833RepairSpelling(f *testing.F) {
	startShortBudget(f)
	ek4833RepairQuoted(f)
	w := NewWorkspace(f)
	var keys []string
	for h := range ek4833RepairHomes {
		for s := range ek4833RepairSuccesses {
			for a := range ek4833RepairSlots {
				key := strconv.Itoa(h) + ":" + strconv.Itoa(s) + ":" + strconv.Itoa(a)
				keys = append(keys, key)
				f.Add([]byte(key))
			}
		}
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		ek4833RepairQuoted(t)
		i := slices.Index(keys, string(data))
		if i < 0 {
			i = 0
			for _, b := range data {
				i = (i*33 + int(b)) % len(keys)
			}
		}
		home := ek4833RepairHomes[i/(len(ek4833RepairSuccesses)*len(ek4833RepairSlots))]
		success := ek4833RepairSuccesses[i/len(ek4833RepairSlots)%len(ek4833RepairSuccesses)]
		slots := ek4833RepairSlots[i%len(ek4833RepairSlots)]
		written := "Effect.Effect<" + success + slots + ">"
		checkEk4833Repair(t, w, ek4833RepairPrelude+home.before+written+home.after)
	})
}
