package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

const declarationValueReferencesKit = `export interface Leaf<T> { readonly leaf: T }
export interface Struct<F> { readonly fields: F }
export interface Union<M> { readonly members: M }
export declare function leaf<T>(): Leaf<T>
export declare function struct<const F>(fields: F): Struct<F>
export declare function union<const M extends ReadonlyArray<unknown>>(members: M): Union<M>
export type Shape<S> = S extends Leaf<infer T> ? T
  : S extends Struct<infer F> ? { readonly [K in keyof F]: Shape<F[K]> }
  : S extends Union<infer M extends ReadonlyArray<unknown>> ? Shape<M[number]> : never
`

// declarationValueReferencesModule writes depth schemas, each holding the
// width schemas before it, and the union of all of them. Written out, schema i
// is about width times as long as schema i-1 for width 1, and grows
// exponentially for a wider one. Odd shapes leave every other schema
// unexported and read the first one through an import.
func declarationValueReferencesModule(depth, width int, shape uint8) (base, source string) {
	base = "import { leaf, struct } from './kit.ts'\nexport const Base = struct({ id: leaf<string>(), size: leaf<number>() })\n"
	var b strings.Builder
	b.WriteString("import { leaf, struct, union } from './kit.ts'\n")
	first := "leaf<number>()"
	switch shape % 3 {
	case 1:
		b.WriteString("import { Base } from './base.vibe'\n")
		first = "Base"
	case 2:
		b.WriteString("import * as Names from './base.vibe'\n")
		first = "Names.Base"
	}
	fmt.Fprintf(&b, "export const S0 = struct({ tag: leaf<'s0'>(), base: %s })\n", first)
	names := []string{"S0"}
	for i := 1; i < depth; i++ {
		export := "export "
		if shape&4 != 0 && i%2 == 1 && i != depth-1 {
			export = ""
		}
		fmt.Fprintf(&b, "%sconst S%d = struct({ tag: leaf<'s%d'>()", export, i, i)
		for k := 1; k <= width && i-k >= 0; k++ {
			fmt.Fprintf(&b, ", f%d: S%d", k, i-k)
		}
		b.WriteString(" })\n")
		names = append(names, fmt.Sprintf("S%d", i))
	}
	fmt.Fprintf(&b, "export const Wide = union([%s])\n", strings.Join(names, ", "))
	return base, b.String()
}

// FuzzDeclarationValueReferences generates modules of schemas that build on
// one another, with a wide union over them. The declaration of such a module
// must stay within a size linear in its source, must not report TS7056, and
// must give a standalone consumer the same types: the tag reached by walking
// f1 from the last schema, and the tags of the union's members.
func FuzzDeclarationValueReferences(f *testing.F) {
	startShortBudget(f)
	f.Add(uint8(24), uint8(3), uint8(0))
	f.Add(uint8(18), uint8(2), uint8(1))
	f.Add(uint8(20), uint8(3), uint8(6))
	f.Add(uint8(26), uint8(1), uint8(5))
	f.Add(uint8(3), uint8(3), uint8(2))
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, depthSeed, widthSeed, shape uint8) {
		depth, width := 2+int(depthSeed)%26, 1+int(widthSeed)%3
		key := fmt.Sprintf("depth-%d-width-%d-shape-%d", depth, width, shape%8)
		base, source := declarationValueReferencesModule(depth, width, shape)
		compile := func(config string, files map[string]string) *Result {
			r, err := w.Compile(t.Context(), Project{Config: config, Files: files})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(r.Remove)
			return r
		}
		failed := func(r *Result) bool {
			for _, d := range r.Diagnostics {
				if d.Category() == diagnostics.CategoryError {
					return true
				}
			}
			return false
		}
		options := `"target":"ES2022","module":"NodeNext","strict":true,"types":[],"skipLibCheck":true,"allowImportingTsExtensions":true`
		config := `{"compilerOptions":{` + options + `,"declaration":true,"emitDeclarationOnly":true,"outDir":"out"},"vibe":{"effectGlobals":false,"effectModules":false},"files":["main.vibe"]}`
		published := compile(config, map[string]string{"kit.ts": declarationValueReferencesKit, "base.vibe": base, "main.vibe": source})
		if failed(published) {
			Gap(t, "FuzzDeclarationValueReferences", key, "the module's declaration was rejected: %v", published.Diagnostics)
			return
		}
		dts, ok := published.Outputs["out/main.d.ts"]
		if !ok {
			t.Fatal("no declaration")
		}
		if limit := 8192 * (depth + 2); len(dts) > limit {
			Gap(t, "FuzzDeclarationValueReferences", key, "the declaration is %d bytes for %d bytes of source, over %d", len(dts), len(source), limit)
			return
		}
		steps := min(depth-1, 4)
		walk := strings.Repeat(`["f1"]`, steps)
		last := depth - 1
		reader := "import type * as API from './out/main.js';import type {Shape} from './kit.ts';" +
			"type _Same<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;type _Assert<T extends true>=T;" +
			fmt.Sprintf("export type Walk=_Assert<_Same<Shape<typeof API.S%d>%s[\"tag\"],\"s%d\">>;", last, walk, last-steps) +
			fmt.Sprintf("export type First=_Assert<_Same<Shape<typeof API.Wide>[\"tag\"] extends `s${number}`?true:false,true>>;") +
			fmt.Sprintf("export type Member=_Assert<_Same<\"s%d\" extends Shape<typeof API.Wide>[\"tag\"]?true:false,true>>;", last)
		consumer := `{"compilerOptions":{` + options + `,"noEmit":true},"files":["reader.ts"]}`
		files := map[string]string{"kit.ts": declarationValueReferencesKit, "reader.ts": reader}
		for name, text := range published.Outputs {
			if strings.HasSuffix(name, ".d.ts") {
				files[name] = text
			}
		}
		if read := compile(consumer, files); failed(read) {
			Gap(t, "FuzzDeclarationValueReferences", key, "a standalone consumer reads different types: %v\n%s", read.Diagnostics, dts)
		}
	})
}
