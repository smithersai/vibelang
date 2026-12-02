package vibelangmapper

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

func TestDataUnitAndPayloadVariants(t *testing.T) {
	t.Parallel()
	source := "data Delivery {\n" +
		"  Waiting\n" +
		"  Sent { tracking: string }\n" +
		"  Rejected { readonly reason: string; code?: number; meta: { retries: number } }\n" +
		"}\n" +
		"const d: Delivery = Delivery.Sent({ tracking: \"1Z\" })\n"
	want := "type Delivery = Data.TaggedEnum<{\n" +
		"  Waiting: {}\n" +
		"  Sent: { readonly tracking: string }\n" +
		"  Rejected: { readonly reason: string; readonly code?: number; readonly meta: { retries: number } }\n" +
		"}>; const Delivery = Data.taggedEnum<Delivery>();\n" +
		"const d: Delivery = Delivery.Sent({ tracking: \"1Z\" })\n"

	projection := Project(source, testContext)
	assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
	assert.Equal(t, virtualBody(t, projection), want)
	assert.Assert(t, strings.Contains(projection.Text, "Data"), "missing Data prelude import:\n%s", projection.Text)
	assertParses(t, projection.Text)
	assertValidMap(t, projection, source)
	assert.Assert(t, spanmap.New(projection.Segments).Validate(projection.Text, source) == nil)
}

func TestDataEmptyDeclaration(t *testing.T) {
	t.Parallel()
	source := "data Empty {}\n"
	want := "type Empty = Data.TaggedEnum<{}>; const Empty = Data.taggedEnum<Empty>();\n"

	projection := Project(source, testContext)
	assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
	assert.Equal(t, virtualBody(t, projection), want)
	assertParses(t, projection.Text)
	assertValidMap(t, projection, source)
}

func TestDataExportedDeclarations(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		source string
		want   string
	}{
		{
			name:   "exported non-generic",
			source: "export data Status {\n  Pending\n  Done { value: number }\n}\n",
			want:   "export type Status = Data.TaggedEnum<{\n  Pending: {}\n  Done: { readonly value: number }\n}>; export const Status = Data.taggedEnum<Status>();\n",
		},
		{
			name:   "exported generic",
			source: "export data Option<T> {\n  None\n  Some { value: T }\n}\n",
			want: "export type Option<T> = Data.TaggedEnum<{\n  None: {}\n  Some: { readonly value: T }\n}>; " +
				`export interface $Option$Definition extends Data.TaggedEnum.WithGenerics<1> { readonly taggedEnum: Option<this["A"]>; } ` +
				"export const Option: Data.TaggedEnum.GenericConstructor<$Option$Definition> = Data.taggedEnum<$Option$Definition>();\n",
		},
		{
			name:   "exported in namespace",
			source: "namespace Models {\n  export data Event { Start; Stop { code: number } }\n}\n",
			want:   "namespace Models {\n  export type Event = Data.TaggedEnum<{ Start: {}; Stop: { readonly code: number } }>; export const Event = Data.taggedEnum<Event>();\n}\n",
		},
		{
			name:   "export with comment before data keyword",
			source: "/** Status docs. */\nexport /* keep */ data Flag { On; Off }\n",
			want:   "/** Status docs. */\nexport /* keep */ type Flag = Data.TaggedEnum<{ On: {}; Off: {} }>; export const Flag = Data.taggedEnum<Flag>();\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			projection := Project(tc.source, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
			assert.Equal(t, virtualBody(t, projection), tc.want)
			assertParses(t, projection.Text)
			assertValidMap(t, projection, tc.source)
		})
	}
}

func TestDataGenericAritiesAndHygiene(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		source string
		want   string
	}{
		{
			name:   "arity 1",
			source: "data Option<T> { None; Some { value: T } }\n",
			want: "type Option<T> = Data.TaggedEnum<{ None: {}; Some: { readonly value: T } }>; " +
				`interface $Option$Definition extends Data.TaggedEnum.WithGenerics<1> { readonly taggedEnum: Option<this["A"]>; } ` +
				"const Option: Data.TaggedEnum.GenericConstructor<$Option$Definition> = Data.taggedEnum<$Option$Definition>();\n",
		},
		{
			name:   "arity 2",
			source: "data Outcome<A, E> { Ok { value: A }; Err { error: E } }\n",
			want: "type Outcome<A, E> = Data.TaggedEnum<{ Ok: { readonly value: A }; Err: { readonly error: E } }>; " +
				`interface $Outcome$Definition extends Data.TaggedEnum.WithGenerics<2> { readonly taggedEnum: Outcome<this["A"], this["B"]>; } ` +
				"const Outcome: Data.TaggedEnum.GenericConstructor<$Outcome$Definition> = Data.taggedEnum<$Outcome$Definition>();\n",
		},
		{
			name:   "arity 4",
			source: "data Quad<A, B, C, D> { Empty; Full { a: A; b: B; c: C; d: D } }\n",
			want: "type Quad<A, B, C, D> = Data.TaggedEnum<{ Empty: {}; Full: { readonly a: A; readonly b: B; readonly c: C; readonly d: D } }>; " +
				`interface $Quad$Definition extends Data.TaggedEnum.WithGenerics<4> { readonly taggedEnum: Quad<this["A"], this["B"], this["C"], this["D"]>; } ` +
				"const Quad: Data.TaggedEnum.GenericConstructor<$Quad$Definition> = Data.taggedEnum<$Quad$Definition>();\n",
		},
		{
			name:   "hygienic helper avoids declared $G$Definition",
			source: "type $G$Definition = string;\nexport data G<T> { V { value: T } }\n",
			want: "type $G$Definition = string;\n" +
				"export type G<T> = Data.TaggedEnum<{ V: { readonly value: T } }>; " +
				`export interface $G$Definition$2 extends Data.TaggedEnum.WithGenerics<1> { readonly taggedEnum: G<this["A"]>; } ` +
				"export const G: Data.TaggedEnum.GenericConstructor<$G$Definition$2> = Data.taggedEnum<$G$Definition$2>();\n",
		},
		{
			name:   "hygienic helper increments past $2",
			source: "type $G$Definition = string;\ntype $G$Definition$2 = number;\ndata G<T> { V { value: T } }\n",
			want: "type $G$Definition = string;\ntype $G$Definition$2 = number;\n" +
				"type G<T> = Data.TaggedEnum<{ V: { readonly value: T } }>; " +
				`interface $G$Definition$3 extends Data.TaggedEnum.WithGenerics<1> { readonly taggedEnum: G<this["A"]>; } ` +
				"const G: Data.TaggedEnum.GenericConstructor<$G$Definition$3> = Data.taggedEnum<$G$Definition$3>();\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			projection := Project(tc.source, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
			assert.Equal(t, virtualBody(t, projection), tc.want)
			assertParses(t, projection.Text)
			assertValidMap(t, projection, tc.source)
		})
	}
}

func TestDataShadowedPreludeAndEffectFieldTypes(t *testing.T) {
	t.Parallel()
	t.Run("shadowed Data uses fresh alias", func(t *testing.T) {
		t.Parallel()
		source := "const Data = 1;\ndata Delivery { Waiting; Sent { tracking: string } }\n"
		projection := Project(source, testContext)
		assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
		assert.Assert(t, strings.Contains(projection.Text, "Data as Data_1"), projection.Text)
		want := "const Data = 1;\ntype Delivery = Data_1.TaggedEnum<{ Waiting: {}; Sent: { readonly tracking: string } }>; const Delivery = Data_1.taggedEnum<Delivery>();\n"
		assert.Equal(t, virtualBody(t, projection), want)
		assertParses(t, projection.Text)
		assertValidMap(t, projection, source)
	})

	t.Run("effect bang types inside payload fields lower", func(t *testing.T) {
		t.Parallel()
		source := "data Action { Idle; Run { work: number!string } }\n"
		projection := Project(source, testContext)
		assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
		want := "type Action = Data.TaggedEnum<{ Idle: {}; Run: { readonly work: Effect.Effect<number, string, never> } }>; const Action = Data.taggedEnum<Action>();\n"
		assert.Equal(t, virtualBody(t, projection), want)
		assertParses(t, projection.Text)
		assertValidMap(t, projection, source)
	})

	t.Run("written constructor companion avoids duplicate const", func(t *testing.T) {
		t.Parallel()
		for _, before := range []bool{false, true} {
			source := "/** Type docs. */\nexport data Item { A; B { value: number } }\n/** Constructor docs. */\nexport const Item = Data.taggedEnum<Item>();\n"
			if before {
				source = "/** Constructor docs. */\nexport const Item = Data.taggedEnum<Item>();\n/** Type docs. */\nexport data Item { A; B { value: number } }\n"
			}
			projection := Project(source, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
			assert.Equal(t, strings.Count(projection.Text, "const Item = Data.taggedEnum<Item>()"), 1, projection.Text)
			assert.Assert(t, strings.Contains(projection.Text, "/** Type docs. */\nexport type Item = Data.TaggedEnum<"), projection.Text)
			assert.Assert(t, strings.Contains(projection.Text, "/** Constructor docs. */\nexport const Item = Data.taggedEnum<Item>();"), projection.Text)
			assertParses(t, projection.Text)
			assertValidMap(t, projection, source)
		}
	})
}

func TestDataSpanMappingsAndExecutableEmit(t *testing.T) {
	t.Parallel()
	source := "export data Result<OkT, ErrT> {\n" +
		"  Ok { value: OkT }\n" +
		"  Err { message: ErrT; code?: number }\n" +
		"  Empty\n" +
		"}\n" +
		"export const ok = Result.Ok({ value: 42 })\n"

	for rendering, project := range map[string]func(string, FileContext) Projection{"checking": Project, "executable": Executable} {
		t.Run(rendering, func(t *testing.T) {
			projection := project(source, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
			assertParses(t, projection.Text)
			assertValidMap(t, projection, source)
			mapping := spanmap.New(projection.Segments)
			assert.Assert(t, mapping.Validate(projection.Text, source) == nil)

			// Verify exact round-trip mapping for declaration name, type params,
			// variant names, payload field names, and field types.
			body := strings.Index(projection.Text, "\n") + 1
			for _, token := range []string{"Result<OkT, ErrT>", "OkT", "ErrT", "value", "message", "code", "Empty"} {
				origAt := strings.Index(source, token)
				assert.Assert(t, origAt >= 0, "token %q not in source", token)
				virtRel := strings.Index(projection.Text[body:], token)
				assert.Assert(t, virtRel >= 0, "token %q not in virtual:\n%s", token, projection.Text)
				virtAt := body + virtRel

				origSpan, fidelity := mapping.VirtualToOriginalSpanForFeature(core.NewTextRange(virtAt, virtAt+len(token)), spanmap.FeatureRename)
				assert.Assert(t, fidelity.IsExact(), "%s: %q mapped with fidelity %v", rendering, token, fidelity)
				assert.Equal(t, origSpan, core.NewTextRange(origAt, origAt+len(token)), "%s: %q", rendering, token)
				assert.Equal(t, source[origSpan.Pos():origSpan.End()], token)

				back := mapping.OriginalToVirtualSpans(origSpan, spanmap.FeatureDefinition)
				assert.Assert(t, len(back) == 1 && back[0].Fidelity.IsExact() && back[0].Span.Pos() == virtAt,
					"%s: %q reverse mapped to %v, want %d", rendering, token, back, virtAt)
			}
		})
	}

	t.Run("emit produces runnable Effect Data.taggedEnum JavaScript", func(t *testing.T) {
		js, sourceMap, diags := Emit(source, testContext)
		assert.Equal(t, len(diags), 0, "%v", diags)
		assert.Assert(t, strings.Contains(js, `import { Data } from "effect";`), js)
		assert.Assert(t, strings.Contains(js, "export const Result = Data.taggedEnum();"), js)
		assert.Assert(t, strings.Contains(js, "export const ok = Result.Ok({ value: 42 });"), js)
		assert.Assert(t, sourceMap != "", "expected non-empty source map")
	})

	t.Run("lint mode preserves line numbers", func(t *testing.T) {
		lintCtx := testContext
		lintCtx.Lint = true
		projection := Project(source, lintCtx)
		assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
		assertParses(t, projection.Text)
		assertValidMap(t, projection, source)
		origLine := strings.Count(source[:strings.Index(source, "export const ok")], "\n")
		virtLine := strings.Count(projection.Text[:strings.Index(projection.Text, "export const ok")], "\n")
		assert.Equal(t, virtLine, origLine, "lint mode shifted line number:\n%s", projection.Text)
	})
}

func TestDataDiagnostics(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		source string
		code   int32
	}{
		{
			name:   "EK1601 _tag field",
			source: "data D { A { _tag: string } }\n",
			code:   1601,
		},
		{
			name:   "EK1602 $is variant",
			source: "data D { $is; Ok }\n",
			code:   1602,
		},
		{
			name:   "EK1602 $match variant",
			source: "data D { $match { x: number } }\n",
			code:   1602,
		},
		{
			name:   "EK1606 parenthesized payload",
			source: "data D { A(x: number); B }\n",
			code:   1606,
		},
		{
			name:   "EK1606 mutable field",
			source: "data D { A { mutable x: number } }\n",
			code:   1606,
		},
		{
			name:   "EK1606 method member",
			source: "data D { A { run(): void } }\n",
			code:   1606,
		},
		{
			name:   "EK1607 ambient data",
			source: "declare data D { A; B { x: number } }\n",
			code:   1607,
		},
		{
			name:   "EK2126 constrained type param",
			source: "data Box<A extends string> { V { value: A } }\n",
			code:   2126,
		},
		{
			name:   "EK2801 more than four type params",
			source: "data Five<A, B, C, D, E> { V { a: A; e: E } }\n",
			code:   2801,
		},
		{
			name:   "EK2803 defaulted type param",
			source: "data Box<A = string> { V { value: A } }\n",
			code:   2803,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			projection := Project(tc.source, testContext)
			assertValidMap(t, projection, tc.source)
			assertParses(t, projection.Text)
			found := false
			for _, d := range projection.Diagnostics {
				assert.Assert(t, d.Code != CodeUnprojectedForm, "unexpected EK9001: %v", projection.Diagnostics)
				if d.Code == tc.code {
					found = true
				}
			}
			assert.Assert(t, found, "expected EK%04d, got %v", tc.code, projection.Diagnostics)
		})
	}
}

// TestDataTypeChecks verifies that projected virtual TypeScript for unit,
// payload, generic, exported, and shadowed-Data declarations type-checks with
// zero errors under strict TypeScript + declaration emit.
func TestDataTypeChecks(t *testing.T) {
	t.Parallel()
	const preludeStub = `export type $PreludeLoaded = true;
export namespace Data {
  export type TaggedEnum<A extends Record<string, Record<string, any>>> = {
    readonly [Tag in keyof A]: { readonly _tag: Tag } & { readonly [K in keyof A[Tag]]: A[Tag][K] };
  }[keyof A];
  export namespace TaggedEnum {
    export interface WithGenerics<Count extends number> {
      readonly A: unknown;
      readonly B: unknown;
      readonly C: unknown;
      readonly D: unknown;
      readonly taggedEnum: { readonly _tag: string };
    }
    export type Constructor<A extends { readonly _tag: string }> = {
      readonly [Tag in A["_tag"]]: (
        args: Omit<Extract<A, { readonly _tag: Tag }>, "_tag"> extends Record<string, never>
          ? void
          : Omit<Extract<A, { readonly _tag: Tag }>, "_tag">
      ) => Extract<A, { readonly _tag: Tag }>;
    } & {
      readonly $is: <Tag extends A["_tag"]>(tag: Tag) => (u: unknown) => u is Extract<A, { readonly _tag: Tag }>;
      readonly $match: unknown;
    };
    type Kind<Z extends WithGenerics<any>, A, B, C, D> = (Z & {
      readonly A: A;
      readonly B: B;
      readonly C: C;
      readonly D: D;
    })["taggedEnum"];
    export type GenericConstructor<Z extends WithGenerics<any>> = {
      readonly [Tag in Z["taggedEnum"]["_tag"]]: <A = never, B = never, C = never, D = never>(
        args: Omit<Extract<Kind<Z, A, B, C, D>, { readonly _tag: Tag }>, "_tag"> extends Record<string, never>
          ? void
          : Omit<Extract<Kind<Z, A, B, C, D>, { readonly _tag: Tag }>, "_tag">
      ) => Extract<Kind<Z, A, B, C, D>, { readonly _tag: Tag }>;
    } & {
      readonly $is: <Tag extends Z["taggedEnum"]["_tag"]>(tag: Tag) => (u: unknown) => u is Extract<Z["taggedEnum"], { readonly _tag: Tag }>;
      readonly $match: unknown;
    };
  }
  export declare function taggedEnum<A extends { readonly _tag: string }>(): TaggedEnum.Constructor<A>;
  export declare function taggedEnum<Z extends TaggedEnum.WithGenerics<any>>(): TaggedEnum.GenericConstructor<Z>;
}
`
	source := `export data Delivery {
  Waiting
  Sent { tracking: string; code?: number }
}

export data Option<T> {
  None
  Some { value: T }
}

export data Pair<A, B> {
  Both { left: A; right: B }
}

export const waiting: Delivery = Delivery.Waiting();
export const sent: Delivery = Delivery.Sent({ tracking: "1Z" });
export function describe(d: Delivery): string {
  if (d._tag === "Sent") {
    return d.tracking;
  }
  return "waiting";
}

export const none: Option<number> = Option.None<number>();
export const some: Option<number> = Option.Some({ value: 42 });
export const pair: Pair<string, boolean> = Pair.Both({ left: "ok", right: true });
`
	projection := Project(source, testContext)
	assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
	assertValidMap(t, projection, source)

	fs := bundled.WrapFS(vfstest.FromMap(map[string]any{
		"/app/tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"declaration":true,"noEmit":true},"files":["main.ts"]}`,
		"/app/node_modules/vibelang-ts-mapper/package.json": `{"name":"vibelang-ts-mapper","exports":{"./prelude":{"types":"./prelude.d.ts"}}}`,
		"/app/node_modules/vibelang-ts-mapper/prelude.d.ts": preludeStub,
		"/app/main.ts": projection.Text,
	}, tspath.CaseSensitive))
	config, configErrors := tsoptions.GetParsedCommandLineOfConfigFile(
		tspath.RootedFilePathFromAbsolute("/app/tsconfig.json"),
		&core.CompilerOptions{}, nil, fs, nil,
	)
	assert.Equal(t, len(configErrors), 0, "%v", configErrors)
	program := compiler.NewProgram(compiler.ProgramOptions{
		Config: config,
		Host:   compiler.NewCachedFSCompilerHost(fs, bundled.LibPath(), nil, nil, nil),
	})
	file := program.GetSourceFile("/app/main.ts")
	assert.Assert(t, file != nil)
	for _, d := range append(
		append(program.GetSyntacticDiagnostics(t.Context(), file), program.GetSemanticDiagnostics(t.Context(), file)...),
		program.GetDeclarationDiagnostics(t.Context(), file)...,
	) {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("unexpected TS%d: %s\nprojected:\n%s", d.Code(), d.String(), projection.Text)
		}
	}
}

// TestDataWithMatchAndIsPatterns pins that a leading data declaration combines
// cleanly with downstream match/is patterns (whose checking witnesses insert at
// statement 0's token start without overlapping the `data` -> `type` edit).
func TestDataWithMatchAndIsPatterns(t *testing.T) {
	t.Parallel()
	source := "// leading comment\n" +
		"data Delivery {\n" +
		"  Waiting\n" +
		"  Sent { tracking: string }\n" +
		"}\n" +
		"function describe(d: Delivery): string {\n" +
		"  return match (d) {\n" +
		"    when { _tag: \"Waiting\" }: \"waiting\";\n" +
		"    when { _tag: \"Sent\", let tracking }: tracking;\n" +
		"  }\n" +
		"}\n" +
		"function isSent(value: unknown): boolean {\n" +
		"  return value is { _tag: \"Sent\" }\n" +
		"}\n"
	for rendering, project := range map[string]func(string, FileContext) Projection{"checking": Project, "executable": Executable} {
		t.Run(rendering, func(t *testing.T) {
			projection := project(source, testContext)
			assert.Equal(t, len(projection.Diagnostics), 0, "%v", projection.Diagnostics)
			assertParses(t, projection.Text)
			assertValidMap(t, projection, source)
			assert.Assert(t, strings.Contains(projection.Text, "type Delivery = Data.TaggedEnum<"), projection.Text)
			assert.Assert(t, strings.Contains(projection.Text, "const Delivery = Data.taggedEnum<Delivery>();"), projection.Text)
		})
	}
}
