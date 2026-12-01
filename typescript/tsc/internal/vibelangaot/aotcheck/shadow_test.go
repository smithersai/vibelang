package aotcheck

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/namescan"
)

// TestShadowedRestoreAndRunnerNamesAreReported checks names the backends
// match by spelling beyond the first list: `restore` compiled a call to the
// user's effect function as an interruption mask, and `race` skipped the
// failure marking of a tried call.
func TestShadowedRestoreAndRunnerNamesAreReported(t *testing.T) {
	for _, name := range []string{"restore", "race", "any", "retry", "exit", "log", "runSyncExit", "runPromiseExit"} {
		t.Run(name, func(t *testing.T) {
			src := "effect function " + name + "(n: number): number { return n + 1 }\neffect function main(): number {\n  return try " + name + "(4)\n}\nconsole.log(await runPromise(main()))\n"
			wantCode(t, check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"), CodeShadowedIntrinsic, "/app/main.vibe:1:")
		})
	}
}

// TestAliasedEffectImportShadows checks that an import from an effect
// module binds the intrinsic only when it imports that very export: an
// alias such as `increment as succeed` is a different function.
func TestAliasedEffectImportShadows(t *testing.T) {
	for name, imp := range map[string]string{
		"alias-number":   `import { increment as succeed } from "effect/Number"`,
		"alias-function": `import { identity as succeed } from "effect/Function"`,
		"other-module":   `import { succeed } from "effect/Option"`,
		"namespace":      `import * as succeed from "effect/Number"`,
	} {
		t.Run(name, func(t *testing.T) {
			src := imp + "\neffect function main(): number {\n  return succeed(4)\n}\nconsole.log(await runPromise(main()))\n"
			wantCode(t, check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"), CodeShadowedIntrinsic, "/app/main.vibe:1:")
		})
	}
	for name, imp := range map[string]string{
		"effect-namespace": `import { Effect } from "effect"`,
		"effect-module":    `import * as Effect from "effect/Effect"`,
		"effect-member":    `import { succeed } from "effect/Effect"`,
	} {
		t.Run(name, func(t *testing.T) {
			src := imp + "\neffect function main(): number {\n  return 4\n}\nconsole.log(await runPromise(main()))\nconst probe = succeed\n"
			if name != "effect-member" {
				src = imp + "\neffect function main(): number {\n  return try Effect.succeed(4)\n}\nconsole.log(await runPromise(main()))\n"
			}
			for _, d := range check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe") {
				if d.Code == CodeShadowedIntrinsic {
					t.Fatalf("unexpected %v", d)
				}
			}
		})
	}
}

// resolvedByBinding lists names a backend matches by spelling only after
// checking that no declaration of the program binds them (the native
// preview's isUserBinding), so a declaration of that name needs no AOT004.
var resolvedByBinding = map[string]bool{"Number": true}

// TestLoweredIntrinsicsCoverEveryMatchedName reads the AOT sources and
// checks that every name a backend or the analyzer matches by spelling,
// through IsNamedCall, a `name == "…"` or `q == "…"` comparison or
// isEffectBuiltinName, is in loweredIntrinsics, so a declaration with that
// name is reported, unless the backend resolves the binding first.
func TestLoweredIntrinsicsCoverEveryMatchedName(t *testing.T) {
	matched, err := namescan.MatchedNames("..", "../bunemit", "../nativeemit")
	if err != nil {
		t.Fatal(err)
	}
	if len(matched) < 20 || matched["Number"] == "" {
		t.Fatalf("found only %d matched names; the scan no longer recognizes the matching code", len(matched))
	}
	// cFnName renames the C entry point; no VibeLang call is matched by it.
	delete(matched, "main")
	for name, where := range matched {
		if !loweredIntrinsics[name] && !resolvedByBinding[name] {
			t.Errorf("%s matches %q by name, but loweredIntrinsics does not list it", where, name)
		}
	}
}
