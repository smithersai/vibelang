package vibelangfuzz

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

const effectWrittenContainerQuote = "A written return type of an `effect` function that is a union containing an `Effect.Effect` member (such as `number!A \\| string!B` or `number!A \\| string`), a type predicate, or `infer _`"

var effectWrittenAnnotations = []struct{ key, text string }{
	{"union-effects", "Effect.Effect<number> | Effect.Effect<string>"},
	{"union-bang", "(number!!) | (string!TypeError)"},
	{"union-alias", "UnionAlias"},
	{"union-mixed-num", "Effect.Effect<number> | number"},
	{"union-mixed-str", "(number!TypeError) | string"},
}

func TestEffectWrittenContainerQuoted(t *testing.T) {
	chapter, err := os.ReadFile(SpecPath("001-functions.md"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(chapter), effectWrittenContainerQuote) {
		t.Fatal("VIP-1 written-container quote changed")
	}
}

// A stable annotation key and a callable mutation exercise the rule and
// its positive controls independently of the compiler's current behavior.
func FuzzEffectWrittenContainer(f *testing.F) {
	startShortBudget(f)
	chapter, err := os.ReadFile(SpecPath("001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	if !strings.Contains(string(chapter), effectWrittenContainerQuote) {
		f.Fatal("stale VIP-1 written-container quote")
	}
	code := chapterCode(f, chapter, effectWrittenContainerQuote)
	w := NewWorkspace(f)
	for _, a := range effectWrittenAnnotations {
		for form := range uint8(5) {
			f.Add([]byte(a.key), form)
		}
	}
	f.Fuzz(func(t *testing.T, data []byte, form uint8) {
		a := effectWrittenAnnotations[0]
		found := false
		for _, candidate := range effectWrittenAnnotations {
			if string(data) == candidate.key {
				a, found = candidate, true
				break
			}
		}
		if !found && len(data) > 0 {
			a = effectWrittenAnnotations[int(data[0])%len(effectWrittenAnnotations)]
		}
		forms := []string{
			"export effect function f(): %s { return 1 }",
			"export const f = effect function(): %s { return 1 }",
			"export const f = effect (): %s => 1",
			"export const o = { effect f(): %s { return 1 } }",
			"export class C { effect f(): %s { return 1 } }",
		}
		prefix := "import { Effect } from \"effect\"; type UnionAlias = (number!!) | (number!TypeError);\n"
		compile := func(annotation string) *Result {
			r, err := w.Compile(context.Background(), Single(prefix+fmt.Sprintf(forms[int(form)%len(forms)], annotation)))
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		// Real containers and bare non-Effect return annotations must remain valid.
		control := compile([]string{"number!!", "any", "unknown", "number"}[int(form)%4])
		defer control.Remove()
		if HasError(control.Diagnostics) {
			t.Fatalf("valid Effect container rejected: %v", Keys(control.Dir, control.Diagnostics))
		}
		r := compile(a.text)
		defer r.Remove()
		count := 0
		for _, d := range r.Diagnostics {
			if IsEK(d) && d.Code() == code && d.Category() == diagnostics.CategoryError {
				count++
			}
		}
		key := fmt.Sprintf("annotation:%s/form:%d", a.key, form%5)
		if count != 1 {
			Gap(t, "FuzzEffectWrittenContainer", key, "%s; want exactly one EK%04d, got %d: %v", effectWrittenContainerQuote, code, count, Keys(r.Dir, r.Diagnostics))
		}
		ExpectPending(t, "FuzzEffectWrittenContainer", key)
	})
}
