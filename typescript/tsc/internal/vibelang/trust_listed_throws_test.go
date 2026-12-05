package vibelang

import (
	"fmt"
	"slices"
	"testing"
)

// rejectsListedThrows: a built-in that lists exceptions, called bare in
// effect code, is EK0403 and adds no expected failure, so a catch around it
// binds never (EK9204). Inside Effect.try the failure is UnknownError, and in
// a plain function the call is no EK0403 at all. (A try statement in effect
// code is itself EK0503; it is the form whose catch shows the binding.)
func TestBareListedThrowsAddNoExpectedFailure(t *testing.T) {
	for _, tc := range []struct {
		name, source string
		want         []string
	}{
		{"bare in effect code", "export effect function f(s: string) { try { return JSON.parse(s) as number } catch (e) { return e } }\n", []string{"EK403", "EK503", "EK9204"}},
		{"method in effect code", "export effect function f(n: number) { try { return n.toFixed(n) } catch (e) { return e } }\n", []string{"EK403", "EK503", "EK9204"}},
		{"inside Effect.try", "export effect function f(s: string) { try { return try Effect.try(() => JSON.parse(s) as number) } catch (e) { return e._tag } }\n", []string{"EK503"}},
		{"plain function", "export function f(s: string) { try { return JSON.parse(s) as number } catch { return 0 } }\n", nil},
		{"no listed exception", "export effect function f(xs: ReadonlyArray<number>) { try { return xs.map((x) => x + 1) } catch (e) { return e } }\n", []string{"EK503", "EK9204"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			program, file, _, _ := editorProgram(t, tc.source)
			var got []string
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				got = append(got, fmt.Sprintf("%s%d", d.Source(), d.Code()))
			}
			slices.Sort(got)
			if !slices.Equal(got, tc.want) {
				t.Fatalf("diagnostics %v, want %v", got, tc.want)
			}
		})
	}
}
