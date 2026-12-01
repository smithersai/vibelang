package vibelangfuzz

import (
	"strings"
	"testing"
)

// experimentalGateCase is one route to the experimental builtins: whether it
// must report EK3013 without the opt-in, and whether it needs allowJs.
type experimentalGateCase struct {
	name    string
	files   map[string]string
	gated   bool
	allowJS bool
}

var experimentalGateCases = []experimentalGateCase{
	// Value routes
	{"assign-pattern", map[string]string{
		"main.vibe": "export function f() { let D: unknown; ({ Durable: D } = Experimental); return D }\n",
	}, true, false},
	{"assign-pattern-computed", map[string]string{
		"main.vibe": "export function f() { let D: unknown; ({ [\"Durable\"]: D } = Experimental); return D }\n",
	}, true, false},
	{"computed-binding", map[string]string{
		"main.vibe": "export const d = (() => { const { [\"Durable\"]: D } = Experimental; return D })()\n",
	}, true, false},
	{"union-element-key", map[string]string{
		"main.vibe": "export function f(k: \"Durable\" | \"Fuzz\") { return Experimental[k] }\n",
	}, true, false},
	{"type-param-element-key", map[string]string{
		"main.vibe": "export function f<K extends \"Durable\" | \"Fuzz\">(k: K) { return Experimental[k] }\n",
	}, true, false},
	{"asserted-never-key", map[string]string{
		"main.vibe": "export const d = Experimental[\"Durable\" as never]\n",
	}, true, false},
	{"internal-helper-import", map[string]string{
		"main.vibe": "import { $task } from \"vibelang-runtime/internal\"\nexport const t = $task\n",
	}, true, false},
	{"direct-path-import", map[string]string{
		"main.vibe": "import { memory } from \"../node_modules/vibelang-runtime/dist/experimental/Durable.js\"\nexport const m = memory\n",
	}, true, false},
	{"union-namespace-alias", map[string]string{
		"main.vibe": "export function f(flag: boolean) { const E = flag ? Experimental : { Durable: undefined }; return E.Durable }\n",
	}, true, false},
	{"annotated-pick-alias", map[string]string{
		"main.vibe": "const E: Pick<typeof Experimental, \"Durable\"> = Experimental\nexport const D = E.Durable\n",
	}, true, false},
	{"annotated-readonly-alias", map[string]string{
		"main.vibe": "const E: Readonly<typeof Experimental> = Experimental\nexport const D = E.Durable\n",
	}, true, false},
	{"annotated-object-alias", map[string]string{
		"main.vibe": "const E: { Durable: (typeof Experimental)[\"Durable\"] } = Experimental\nexport const D = E.Durable\n",
	}, true, false},

	// Nine type-only spellings
	{"type-indexed-paren", map[string]string{
		"main.vibe": "export type D = (typeof Experimental)[\"Durable\"]\n",
	}, true, false},
	{"type-indexed-bare", map[string]string{
		"main.vibe": "export type X = typeof Experimental[\"Durable\"]\n",
	}, true, false},
	{"type-indexed-alias", map[string]string{
		"main.vibe": "type NS = typeof Experimental\nexport type D = NS[\"Durable\"]\n",
	}, true, false},
	{"type-pick", map[string]string{
		"main.vibe": "export type P = Pick<typeof Experimental, \"Durable\">\n",
	}, true, false},
	{"type-keyof", map[string]string{
		"main.vibe": "export type K = keyof typeof Experimental\n",
	}, true, false},
	{"type-mapped", map[string]string{
		"main.vibe": "export type M = { [K in keyof typeof Experimental]: (typeof Experimental)[K] }\n",
	}, true, false},
	{"type-extract", map[string]string{
		"main.vibe": "export type E = Extract<keyof typeof Experimental, \"Durable\">\n",
	}, true, false},
	{"type-omit", map[string]string{
		"main.vibe": "export type O = Omit<typeof Experimental, \"NetAddress\">\n",
	}, true, false},
	{"type-conditional", map[string]string{
		"main.vibe": "export type C = typeof Experimental extends { Durable: infer D } ? D : never\n",
	}, true, false},

	// Bridge files (.ts, .js, .d.ts, inline module)
	{"ts-bridge-value", map[string]string{
		"bridge.ts": "export { memory, Durable, TypeId } from \"vibelang-runtime/experimental/Durable\"\n",
		"main.vibe": "import { memory } from \"./bridge.js\"\nexport const m = memory\n",
	}, true, false},
	{"ts-bridge-namespace", map[string]string{
		"bridge.ts": "export { memory, Durable, TypeId } from \"vibelang-runtime/experimental/Durable\"\n",
		"main.vibe": "import * as B from \"./bridge.js\"\nexport const m = B.memory\n",
	}, true, false},
	{"js-bridge-value", map[string]string{
		"bridge.js": "export { memory } from \"vibelang-runtime/experimental/Durable\"\n",
		"main.vibe": "import { memory } from \"./bridge.js\"\nexport const m = memory\n",
	}, true, true},
	{"dts-bridge-type", map[string]string{
		"bridge.d.ts": "export type { Store as S } from \"vibelang-runtime/experimental/Durable\"\n",
		"main.vibe":   "import type { S } from \"./bridge.js\"\nexport type Out = S\n",
	}, true, false},
	{"inline-module-bridge", map[string]string{
		"main.vibe": "module bridge { export { memory, Durable, TypeId } from \"vibelang-runtime/experimental/Durable\" }\nimport { memory, Durable, TypeId } from bridge\nexport const x = [memory, Durable, TypeId]\n",
	}, true, false},

	// Allowed core-only and bare-namespace controls
	{"control-bare-alias", map[string]string{
		"main.vibe": "export const E = Experimental\n",
	}, false, false},
	{"control-import-exp", map[string]string{
		"main.vibe": "import { Experimental as E } from \"vibelang-runtime\"\nexport const x = E\n",
	}, false, false},
	{"control-import-star", map[string]string{
		"main.vibe": "import * as E from \"vibelang-runtime/experimental\"\nexport const x = E\n",
	}, false, false},
	{"control-object-entries", map[string]string{
		"main.vibe": "export const pairs = Object.entries(Experimental)\n",
	}, false, false},
	{"control-core-assign-pattern", map[string]string{
		"main.vibe": "export function f() { let N: unknown; ({ NetAddress: N } = Experimental); return N }\n",
	}, false, false},
	{"control-core-computed-binding", map[string]string{
		"main.vibe": "export const l = (() => { const { [\"Locks\"]: L } = Experimental; return L })()\n",
	}, false, false},
	{"control-core-type-indexed", map[string]string{
		"main.vibe": "type NS = typeof Experimental\nexport type C = NS[\"Encoding\"]\nexport type P = Pick<typeof Experimental, \"Encoding\">\n",
	}, false, false},
	{"control-internal-non-durable", map[string]string{
		"main.vibe": "import { $freeze } from \"vibelang-runtime/internal\"\nexport const g = $freeze\n",
	}, false, false},
	{"control-user-bridge-core", map[string]string{
		"bridge.ts": "export { decodeBase64Lenient } from \"vibelang-runtime/experimental/Encoding\"\n",
		"main.vibe": "import { decodeBase64Lenient } from \"./bridge.js\"\nexport const d = decodeBase64Lenient\n",
	}, false, false},
}

// Every value route, type-only route, and bridge route that previously bypassed
// EK3013 must report EK3013 without the opt-in and compile cleanly with it.
// Core-only controls and bare namespace bindings must still compile without it.
func TestExperimentalGateClosedRoutes(t *testing.T) {
	w := NewWorkspace(t)
	for _, tc := range experimentalGateCases {
		t.Run(tc.name, func(t *testing.T) {
			files := map[string]string{"package.json": `{"type":"module"}`}
			for k, v := range tc.files {
				files[k] = v
			}
			for _, on := range []bool{false, true} {
				checkExperimentalGate(t, w, tc, files, on)
			}
		})
	}
}

// checkExperimentalGate compiles files with the builtins opt-in on or off and
// checks that EK3013 is the only diagnostic, reported exactly when gated.
func checkExperimentalGate(t *testing.T, w *Workspace, tc experimentalGateCase, files map[string]string, on bool) {
	t.Helper()
	cfg := builtinsConfig(files, on)
	if tc.allowJS {
		cfg = strings.Replace(cfg, `"strict": true,`, `"strict": true, "allowJs": true,`, 1)
	}
	r, err := w.Compile(t.Context(), Project{Files: files, Config: cfg})
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	var other []string
	for _, d := range r.Diagnostics {
		key := diagnosticKey(d)
		if key == "EK3013" {
			count++
		} else if strings.HasPrefix(key, "TS") || strings.HasPrefix(key, "EK") {
			other = append(other, key+": "+d.MessageText())
		}
	}
	r.Remove()
	want := 0
	if tc.gated && !on {
		want = 1
	}
	if count != want {
		t.Errorf("optIn=%v: EK3013 count = %d, want %d (other: %v)", on, count, want, other)
	}
	if len(other) > 0 {
		t.Errorf("optIn=%v: unexpected diagnostics %v", on, other)
	}
}
