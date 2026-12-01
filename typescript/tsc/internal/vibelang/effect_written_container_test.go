package vibelang

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// VIP-1 (2026-11-28): bare non-Effect return annotations on effect functions
// wrap to Effect.Effect<T, never, never>, while unions containing at least one
// Effect member remain EK0106 (like TS1064 on a union of Promises).
func TestEffectWrittenContainer(t *testing.T) {
	for _, annotation := range []string{
		"Effect.Effect<number> | Effect.Effect<string>",
		"(number!!) | (string!TypeError)",
		"UnionAlias",
		"Effect.Effect<number> | number",
		"(number!TypeError) | string",
	} {
		for _, form := range []string{
			"export effect function f(): %s { return 1 }",
			"export const f = effect function(): %s { return 1 }",
			"export const f = effect (): %s => { return 1 }",
			"export const o = { effect f(): %s { return 1 } }",
			"export class C { effect f(): %s { return 1 } }",
		} {
			t.Run("rejected/"+annotation+"/"+form, func(t *testing.T) {
				source := "type UnionAlias = (number!!) | (number!TypeError);\n" + strings.Replace(form, "%s", annotation, 1)
				program, file, _, _ := editorProgram(t, source)
				count := 0
				for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
					if d.Source() == diagnosticSource && d.Code() == EK0106.Code {
						count++
						if d.Category() != diagnostics.CategoryError {
							t.Errorf("EK0106 must be an error: %v", d)
						}
					}
				}
				if count != 1 {
					t.Fatalf("got %d EK0106, want 1 in %s", count, source)
				}
			})
		}
	}
	for _, annotation := range []string{
		"any", "unknown", "AnyAlias", "UnknownAlias", "(unknown)",
		"number | unknown", "number | any", "unknown & any", "number", "number | string",
	} {
		for _, form := range []string{
			"export effect function f(): %s { return 1 }",
			"export const f = effect function(): %s { return 1 }",
			"export const f = effect (): %s => 1",
			"export const o = { effect f(): %s { return 1 } }",
			"export class C { effect f(): %s { return 1 } }",
		} {
			if annotation == "(unknown)" && strings.Contains(form, "=>") {
				continue // In TypeScript syntax, `(): (unknown) =>` parses `(unknown) =>` as a function type.
			}
			t.Run("bare/"+annotation+"/"+form, func(t *testing.T) {
				source := "type AnyAlias = any; type UnknownAlias = unknown;\n" + strings.Replace(form, "%s", annotation, 1)
				program, file, _, _ := editorProgram(t, source)
				for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
					if d.Category() == diagnostics.CategoryError {
						t.Errorf("bare return annotation %q reports %s %d: %s", annotation, d.Source(), d.Code(), d.String())
					}
				}
			})
		}
	}
	for _, source := range []string{
		"export effect function f(): number!! { return 1 }",
		"type E = number!!; export effect function f(): E { return 1 }",
		"export effect function f(): unknown!! { return 1 }",
		"export effect function f(): any!! { return 1 }",
		"export effect function f(): never { for (;;) {} }",
		"export effect function f(): void { }",
		"export effect function f() { return 1 }",
		"export function f(): unknown { return 1 }",
		"export effect function* f(): Stream.Stream<number> { yield 1 }",
		// Identical members reduce to one Effect type, as Promise<number> | Promise<number> does for TS1064.
		"export effect function f(): Effect.Effect<number> | Effect.Effect<number> { return 1 }",
		"type Same = (number!TypeError) | (number!TypeError); export effect function f(): Same { return 1 }",
	} {
		t.Run("control/"+source, func(t *testing.T) {
			program, file, _, _ := editorProgram(t, source)
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Category() == diagnostics.CategoryError {
					t.Errorf("valid control reports %s %d: %s", d.Source(), d.Code(), d.String())
				}
			}
		})
	}
}

// EK0106's text names one repair for union-of-Effects and retired `infer _`
// return annotations.
func TestEffectWrittenContainerMessage(t *testing.T) {
	for _, test := range []struct{ annotation, want string }{
		{"Effect.Effect<number> | Effect.Effect<string>", "write (string | number)!!, or leave the return type out."},
		{"(number!!) | (string!TypeError)", "write (string | number)!TypeError, or leave the return type out."},
		// A bare `: infer _` has no meaning in a return annotation (Chapter 1),
		// and infer _!! reports EK4857, so the only repair is to delete it.
		{"infer _", "its return type can't be infer _: leave the return type out, and the function infers its Effect."},
	} {
		t.Run(test.annotation, func(t *testing.T) {
			source := "export effect function f(): " + test.annotation + " { return 1 }"
			program, file, _, _ := editorProgram(t, source)
			found := false
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Source() != diagnosticSource || d.Code() != EK0106.Code {
					continue
				}
				found = true
				if text := d.String(); !strings.Contains(text, test.want) || strings.Contains(text, "write no return annotation") {
					t.Fatalf("EK0106 text %q, want it to contain %q", text, test.want)
				}
			}
			if !found {
				t.Fatalf("no EK0106 in %s", source)
			}
		})
	}
}

// The spelling EK0106 recommends compiles: following the message must not
// lead to another error, such as EK4857 for infer _!!.
func TestEffectWrittenContainerAdviceCompiles(t *testing.T) {
	for _, annotation := range []string{
		"Effect.Effect<number> | Effect.Effect<string>",
		"(number!!) | (string!TypeError)",
		"Effect.Effect<number> | number",
		"infer _",
	} {
		t.Run(annotation, func(t *testing.T) {
			source := "export effect function f(): " + annotation + " { return 1 as never }"
			program, file, _, _ := editorProgram(t, source)
			fixed := ""
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Source() != diagnosticSource || d.Code() != EK0106.Code {
					continue
				}
				text := d.String()
				if _, rest, ok := strings.Cut(text, ": write "); ok {
					advice, _, _ := strings.Cut(rest, ", or leave the return type out.")
					fixed = strings.Replace(source, "(): "+annotation, "(): "+advice, 1)
				} else if strings.Contains(text, "leave the return type out") {
					fixed = strings.Replace(source, "(): "+annotation, "()", 1)
				} else {
					t.Fatalf("EK0106 text %q names no repair", text)
				}
			}
			if fixed == "" {
				t.Fatalf("no EK0106 in %s", source)
			}
			program, file, _, _ = editorProgram(t, fixed)
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Category() == diagnostics.CategoryError {
					t.Errorf("EK0106 advice %q reports %s%d: %s", fixed, d.Source(), d.Code(), d.String())
				}
			}
		})
	}
}
