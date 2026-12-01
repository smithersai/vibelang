package vibelangfuzz

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"github.com/microsoft/TypeScript/tsc/internal/vibelang"
)

// VIP-43 soundness (Appendix F): three inputs that let a false theorem prove.
// A reference to a copied declaration that a binder of the lowering file
// captures; a comparison of objects, which JavaScript compares by identity
// and the prover as values; and a numeric form the integer model does not
// share with JavaScript. Each target generates the class of input and fails
// when the rule that closes it is removed.

const (
	proofNamesQuote    = "is renamed the same way when a parameter, a local or any other binding that is not a copied declaration spells its name"
	proofIndexQuote    = "that is the lowering-file name of no copied declaration"
	proofCompareQuote  = "Verified code compares only primitive values (4312)."
	proofNumberQuote   = "`/` appears only as the whole argument of `Math.floor`"
	proofFloorQuote    = "`Math.floor` is the standard library's function"
	proofProveQuote    = "`vibelang prove` reports rules 4312 and 4313 in step 1"
	proofAppendixFile  = "900-appendices.md"
	proofFuzzDirectory = "/app"
)

// proofFuzzProgram is the program of sources, the .vibe and .ts files of one
// project.
func proofFuzzProgram(t testing.TB, sources map[string]string) *compiler.Program {
	t.Helper()
	files := map[string]any{proofFuzzDirectory + "/tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ESNext","module":"NodeNext","types":[]},"include":["*.vibe","*.ts"]}`}
	for name, text := range sources {
		files[proofFuzzDirectory+"/"+name] = text
	}
	fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	config, errors := tsoptions.GetParsedCommandLineOfConfigFile(proofFuzzDirectory+"/tsconfig.json", &core.CompilerOptions{}, nil, fs, nil)
	if len(errors) != 0 {
		t.Fatalf("config: %v", errors)
	}
	return compiler.NewProgram(compiler.ProgramOptions{Config: config, Host: compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)})
}

// proofFuzzCompile fails when the ordinary compile of p reports an error:
// every generated program is one the compiler accepts.
func proofFuzzCompile(t testing.TB, p *compiler.Program, sources map[string]string) {
	t.Helper()
	for _, d := range append(p.GetSyntacticDiagnostics(t.Context(), nil), p.GetSemanticDiagnostics(t.Context(), nil)...) {
		if d.Category() == diagnostics.CategoryError {
			t.Fatalf("the ordinary compile rejects the generated program: %s\n%v", d.String(), sources)
		}
	}
}

// proofFuzzVerified returns the codes that step 1 of vibelang prove adds for
// p, each with the 1-based line of main.vibe it stands on.
func proofFuzzVerified(t testing.TB, p *compiler.Program) []string {
	t.Helper()
	c, done := p.GetTypeChecker(t.Context())
	defer done()
	var found []string
	for _, d := range vibelang.VerifiedCodeDiagnostics(p, c, proofFuzzDirectory) {
		found = append(found, "EK"+strconv.Itoa(int(d.Code()))+"@"+strconv.Itoa(scanner.GetECMALineOfPosition(d.File(), d.Pos())+1))
	}
	return found
}

// ---------------------------------------------------------------------------
// Capture: an import alias, a namespace qualifier or a default import names
// a copied declaration, and a binder of the referencing declaration spells
// the copied declaration's name.

var (
	proofCaptureSpellings = []string{"alias", "namespace", "default"}
	proofCaptureBinders   = []string{"parameter", "proofconst", "element", "index", "generated", "local"}
	proofCaptureNames     = []string{"limit", "k0", "k1", "k2", "res", "n"}
)

func proofCaptureKeys() []string {
	var keys []string
	for _, spelling := range proofCaptureSpellings {
		for _, binder := range proofCaptureBinders {
			for _, name := range proofCaptureNames {
				keys = append(keys, spelling+"/"+binder+"/"+name)
			}
		}
	}
	return keys
}

// proofCaptureInput decodes data: a key of proofCaptureKeys, or bytes that
// pick the spelling and the binder and write the name. A written name is
// k and a number, the shape of a quantifier index, or lower-case letters
// and a digit, which no keyword is. The fixed names of the generated
// program start with a capital, so no generated name is one of them.
func proofCaptureInput(data []byte) (spelling, binder, name string) {
	if key, ok := strings.CutPrefix(string(data), "key:"); ok {
		if parts := strings.Split(key, "/"); len(parts) == 3 {
			return parts[0], parts[1], parts[2]
		}
	}
	at := func(i int) int {
		if i < len(data) {
			return int(data[i])
		}
		return 0
	}
	spelling = proofCaptureSpellings[at(0)%len(proofCaptureSpellings)]
	binder = proofCaptureBinders[at(1)%len(proofCaptureBinders)]
	if at(2)%2 == 0 {
		return spelling, binder, "k" + strconv.Itoa(at(3)%4)
	}
	var letters strings.Builder
	for i := 3; i < len(data) && i < 9; i++ {
		letters.WriteByte('a' + data[i]%26)
	}
	return spelling, binder, letters.String() + "v" + strconv.Itoa(at(2)%10)
}

// proofCaptureSources is the generated program: lib.vibe declares name, and
// main.vibe reaches it through spelling beside a binder of that name.
func proofCaptureSources(spelling, binder, name string) (sources map[string]string, reference string) {
	lib := "export const " + name + " = 3\n"
	imports := ""
	switch spelling {
	case "alias":
		imports, reference = "import { "+name+" as Cap } from \"./lib.js\"\n", "Cap"
	case "namespace":
		imports, reference = "import * as Lib from \"./lib.js\"\n", "Lib."+name
	default:
		lib = "export default function " + name + "(): number { return 3 }\n"
		imports, reference = "import Dflt from \"./lib.js\"\n", "Dflt()"
	}
	body := ""
	switch binder {
	case "parameter":
		body = "theorem Thm(" + name + ": number) { assert(" + reference + " === " + name + ") }\n"
	case "proofconst":
		body = "theorem Thm(Num: number) { const " + name + " = Num\nassert(" + reference + " === " + name + ") }\n"
	case "element":
		body = "theorem Thm(Xs: readonly number[]) { assert(Xs.every((" + name + ") => " + reference + " === " + name + ")) }\n"
	case "index":
		body = "theorem Thm(Xs: readonly number[]) { assert(Xs.every((Elem, " + name + ") => " + reference + " === " + name + ")) }\n"
	case "generated":
		body = "theorem Thm(Xs: readonly number[]) { assert(Xs.some((Elem, Idx) => " + reference + " === Idx)) }\n"
	default:
		body = "function Shadow(Num: number): number {\n  const " + name + " = Num\n  return " + name + " + " + reference + "\n}\n" +
			"theorem Thm(Num: number) { assert(Shadow(Num) === Num + 3) }\n"
	}
	return map[string]string{"lib.vibe": lib, "main.vibe": imports + body}, reference
}

var (
	proofCopiedConst    = regexp.MustCompile(`(?m)^export const (\S+) = 3;$`)
	proofCopiedFunction = regexp.MustCompile(`(?m)^export function (\S+)\(\): number \{$`)
	proofIndexName      = regexp.MustCompile(`(?:forall|exists)\((k\d+): nat`)
)

// proofCaptureCheck fails when the lowering text prints the reference to
// the copied declaration as a name that a binder in scope owns, or prints
// anything but the comparison the source states.
func proofCaptureCheck(t *testing.T, text, spelling, binder, name string) {
	t.Helper()
	pattern, suffix := proofCopiedConst, ""
	if spelling == "default" {
		pattern, suffix = proofCopiedFunction, "()"
	}
	copies := pattern.FindAllStringSubmatch(text, -1)
	if len(copies) != 1 {
		t.Fatalf("the lowering copies %d declarations of lib.vibe, want 1:\n%s", len(copies), text)
	}
	copied := copies[0][1]
	index := ""
	if match := proofIndexName.FindStringSubmatch(text); match != nil {
		index = match[1]
	}
	if copied == index {
		t.Fatalf("the quantifier index %s captures the copied declaration:\n%s", index, text)
	}
	want := ""
	switch binder {
	case "parameter":
		want = "//@ ensures (" + copied + suffix + " === " + name + ")"
	case "proofconst":
		want = "//@ ensures (" + copied + suffix + " === Num)"
	case "element":
		want = "//@ ensures forall(" + index + ": nat, ((" + index + " < Xs.length) ==> (" + copied + suffix + " === Xs[" + index + "])))"
	case "index":
		want = "//@ ensures forall(" + index + ": nat, ((" + index + " < Xs.length) ==> (" + copied + suffix + " === " + index + ")))"
	case "generated":
		want = "//@ ensures exists(" + index + ": nat, ((" + index + " < Xs.length) && (" + copied + suffix + " === " + index + ")))"
	default:
		want = "return " + name + " + " + copied + suffix + ";"
	}
	if !strings.Contains(text, want) {
		t.Fatalf("the lowering has no %q:\n%s", want, text)
	}
	// The parameter and the local stay in scope under their own names, so
	// the copied declaration has another.
	if (binder == "parameter" || binder == "local") && copied == name {
		t.Fatalf("the binder %s captures the copied declaration:\n%s", name, text)
	}
}

func FuzzProofLoweringCapture(f *testing.F) {
	startShortBudget(f)
	r4Quoted(f, proofAppendixFile, proofNamesQuote, proofIndexQuote)
	r4Seeds(f, proofCaptureKeys())
	f.Add([]byte{1, 4, 0, 0})
	f.Add([]byte{0, 0, 1, 7, 3})
	f.Fuzz(func(t *testing.T, data []byte) {
		spelling, binder, name := proofCaptureInput(data)
		sources, _ := proofCaptureSources(spelling, binder, name)
		p := proofFuzzProgram(t, sources)
		proofFuzzCompile(t, p, sources)
		c, done := p.GetTypeChecker(t.Context())
		modules := vibelang.LowerProofs(p, c, proofFuzzDirectory)
		done()
		if len(modules) != 1 {
			t.Fatalf("got %d lowered modules, want 1", len(modules))
		}
		proofCaptureCheck(t, modules[0].Text, spelling, binder, name)
	})
}

// ---------------------------------------------------------------------------
// Identity: two values that are structurally equal and distinct. JavaScript
// says a !== b and [v].includes(v') is false; the prover says the opposite.

// proofValueType writes a type from data and reports whether it is
// primitive, with a literal of the type.
func proofValueType(data []byte) (typeText, literal string, primitive bool) {
	primitives := []struct{ typeText, literal string }{
		{"number", "1"}, {"string", `"a"`}, {"boolean", "true"}, {"bigint", "1n"}, {"number | undefined", "1"}, {`"a" | "b"`, `"a"`},
	}
	pick := 0
	if len(data) > 0 {
		pick = int(data[0])
	}
	base := primitives[pick%len(primitives)]
	typeText, literal, primitive = base.typeText, base.literal, true
	for i := 1; i < len(data) && i < 4; i++ {
		switch data[i] % 4 {
		case 1:
			typeText, literal, primitive = "readonly ("+typeText+")[]", "["+literal+"]", false
		case 2:
			typeText, literal, primitive = "{ readonly part: "+typeText+" }", "{ part: "+literal+" }", false
		case 3:
			typeText, literal, primitive = "readonly ["+typeText+", number]", "["+literal+", 0]", false
		}
	}
	return typeText, literal, primitive
}

// proofIdentityForms are the comparisons rule 4312 names, each as the lines
// of a program over the type T and its literal V, with the 1-based line the
// comparison stands on, under the line that declares T.
var proofIdentityForms = []struct {
	name   string
	source string
	line   int
}{
	{"theorem-strict", "theorem Thm(A: T, B: T, N: number) {\nassert(A === B || N === N) }\n", 2},
	{"theorem-not", "theorem Thm(A: T, B: T, N: number) {\nassert(A !== B || N === N) }\n", 2},
	{"code-strict", "function Same(A: T, B: T): boolean {\nreturn A === B }\ntheorem Thm(A: T, N: number) { assert(Same(A, A) || N === N) }\n", 2},
	{"includes", "function Has(Rows: readonly T[], Row: T): boolean {\nreturn Rows.includes(Row) }\ntheorem Thm(N: number) { assert(Has([V], V) || N === N) }\n", 2},
	{"indexOf", "function At(Rows: readonly T[], Row: T): number {\nreturn Rows.indexOf(Row) }\ntheorem Thm(N: number) { assert(At([V], V) === 0 || N === N) }\n", 2},
	{"lastIndexOf", "function At(Rows: readonly T[], Row: T): number {\nreturn Rows.lastIndexOf(Row) }\ntheorem Thm(N: number) { assert(At([V], V) === 0 || N === N) }\n", 2},
	{"bracket-includes", "function Has(Rows: readonly T[], Row: T): boolean {\nreturn Rows[\"includes\"](Row) }\ntheorem Thm(N: number) { assert(Has([V], V) || N === N) }\n", 2},
	{"literal-includes", "function Has(): boolean {\nreturn [V].includes(V) }\ntheorem Thm(N: number) { assert(Has() || N === N) }\n", 2},
	{"set-element", "function Size(\nRows: ReadonlySet<T>): number { return Rows.size }\ntheorem Thm(Rows: ReadonlySet<T>, N: number) { assert(Size(Rows) === Size(Rows) || N === N) }\n", 2},
	{"map-key", "function Size(\nRows: ReadonlyMap<T, number>): number { return Rows.size }\ntheorem Thm(Rows: ReadonlyMap<T, number>, N: number) { assert(Size(Rows) === Size(Rows) || N === N) }\n", 2},
	{"qualified-map-key", "function Size(\nRows: globalThis.ReadonlyMap<T, number>): number { return Rows.size }\ntheorem Thm(Rows: globalThis.ReadonlyMap<T, number>, N: number) { assert(Size(Rows) === Size(Rows) || N === N) }\n", 2},
}

func proofIdentityKeys() []string {
	var keys []string
	for _, form := range proofIdentityForms {
		for _, shape := range []string{"primitive", "array", "record", "tuple", "nested"} {
			keys = append(keys, form.name+"/"+shape)
		}
	}
	return keys
}

// proofIdentityInput decodes data to a form and the bytes of a type.
func proofIdentityInput(data []byte) (int, []byte) {
	if key, ok := strings.CutPrefix(string(data), "key:"); ok {
		if name, shape, found := strings.Cut(key, "/"); found {
			shapes := map[string][]byte{"primitive": {0}, "array": {0, 1}, "record": {1, 2}, "tuple": {2, 3}, "nested": {3, 1, 2, 3}}
			for i, form := range proofIdentityForms {
				if form.name == name && shapes[shape] != nil {
					return i, shapes[shape]
				}
			}
		}
	}
	if len(data) == 0 {
		return 0, nil
	}
	return int(data[0]) % len(proofIdentityForms), data[1:]
}

func FuzzProofIdentityComparison(f *testing.F) {
	startShortBudget(f)
	r4Quoted(f, proofAppendixFile, proofCompareQuote, proofProveQuote)
	r4Seeds(f, proofIdentityKeys())
	f.Fuzz(func(t *testing.T, data []byte) {
		i, typeData := proofIdentityInput(data)
		form := proofIdentityForms[i]
		typeText, literal, primitive := proofValueType(typeData)
		source := "type T = " + typeText + "\n" + strings.ReplaceAll(form.source, "V", literal)
		sources := map[string]string{"main.vibe": source}
		p := proofFuzzProgram(t, sources)
		proofFuzzCompile(t, p, sources)
		got := proofFuzzVerified(t, p)
		reported := false
		for _, found := range got {
			if strings.HasPrefix(found, "EK4312@") {
				reported = true
				if line, _ := strconv.Atoi(found[len("EK4312@"):]); line < form.line+1 {
					t.Fatalf("%s: EK4312 stands at %s, above line %d:\n%s", form.name, found, form.line+1, source)
				}
			} else if primitive {
				t.Fatalf("%s: the primitive control got %s:\n%s", form.name, found, source)
			}
		}
		if reported == primitive {
			t.Fatalf("%s over %s: EK4312 reported is %v, want %v (got %v):\n%s", form.name, typeText, reported, !primitive, got, source)
		}
	})
}

// ---------------------------------------------------------------------------
// Numbers: number is an unbounded integer in the proof, so a fraction, a
// remainder, a power or a bitwise operator means another value there.

// proofNumericForms are expressions over the numbers A and B: outside says
// whether the number rule excludes the form.
var proofNumericForms = []struct {
	name, expression string
	outside          bool
}{
	{"add", "A + B", false},
	{"subtract", "A - B", false},
	{"multiply", "A * B", false},
	{"negate", "-A", false},
	{"floor-division", "Math.floor(A / B)", false},
	{"floor-division-parenthesized", "Math.floor((A / B))", false},
	{"division", "A / B", true},
	{"remainder", "A % B", true},
	{"power", "A ** B", true},
	{"and", "A & B", true},
	{"or", "A | B", true},
	{"xor", "A ^ B", true},
	{"not", "~A", true},
	{"shift-left", "A << B", true},
	{"shift-right", "A >> B", true},
	{"shift-unsigned", "A >>> B", true},
	{"fraction", "A + 0.5", true},
	{"beyond-safe", "A + 9007199254740993", true},
	{"floor-of-sum", "Math.floor(A / B + 1)", true},
	{"ceil-division", "Math.ceil(A / B)", true},
	{"floor-two-arguments", "Math.max(A / B, 0)", true},
}

// proofNumericWrappers place an expression E in a function body.
var proofNumericWrappers = []struct{ name, body string }{
	{"return", "return E"},
	{"operand", "return (E) + 1"},
	{"conditional", "return A < B ? E : 0"},
	{"local", "const R = E\n  return R"},
	{"argument", "return Id(E)"},
	{"loop", "let R = 0\n  for (let I = 0; I < 2; I = I + 1) { R = E }\n  return R"},
}

// proofNumericMath says which Math the program's Math.floor names.
var proofNumericMath = []string{"standard", "namespace"}

func proofNumericKeys() []string {
	var keys []string
	for i, form := range proofNumericForms {
		wrapper := proofNumericWrappers[i%len(proofNumericWrappers)]
		keys = append(keys, form.name+"/"+wrapper.name+"/standard")
	}
	for _, wrapper := range proofNumericWrappers {
		keys = append(keys, "floor-division/"+wrapper.name+"/namespace", "division/"+wrapper.name+"/standard")
	}
	return append(keys, "add/return/namespace", "assign-division/return/standard")
}

// proofNumericInput decodes data to a form, a wrapper and a Math.
func proofNumericInput(data []byte) (form, wrapper, math int) {
	if key, ok := strings.CutPrefix(string(data), "key:"); ok {
		if parts := strings.Split(key, "/"); len(parts) == 3 {
			for i := range proofNumericForms {
				if proofNumericForms[i].name == parts[0] {
					form = i
				}
			}
			for i := range proofNumericWrappers {
				if proofNumericWrappers[i].name == parts[1] {
					wrapper = i
				}
			}
			if parts[2] == "namespace" {
				math = 1
			}
			if parts[0] == "assign-division" {
				form = -1
			}
			return form, wrapper, math
		}
	}
	at := func(i int) int {
		if i < len(data) {
			return int(data[i])
		}
		return 0
	}
	// One more than the forms: the compound assignments.
	form = at(0)%(len(proofNumericForms)+1) - 1
	return form, at(1) % len(proofNumericWrappers), at(2) % len(proofNumericMath)
}

// proofCompoundOperators are the assignment forms of the excluded operators.
var proofCompoundOperators = []string{"/=", "%=", "**=", "&=", "|=", "^=", "<<=", ">>=", ">>>="}

func FuzzProofNumericForms(f *testing.F) {
	startShortBudget(f)
	r4Quoted(f, proofAppendixFile, proofNumberQuote, proofFloorQuote, proofProveQuote)
	r4Seeds(f, proofNumericKeys())
	for i := range proofCompoundOperators {
		f.Add([]byte{0, 0, 0, byte(i)})
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		form, wrapper, math := proofNumericInput(data)
		name, body, outside := "", "", true
		if form < 0 {
			operator := proofCompoundOperators[0]
			if len(data) > 3 && !strings.HasPrefix(string(data), "key:") {
				operator = proofCompoundOperators[int(data[3])%len(proofCompoundOperators)]
			}
			name, body = "assign "+operator, "let R = A\n  R "+operator+" B\n  return R"
		} else {
			name, outside = proofNumericForms[form].name, proofNumericForms[form].outside
			body = strings.ReplaceAll(proofNumericWrappers[wrapper].body, "E", proofNumericForms[form].expression)
		}
		// Lines 1 and 2 are the import or a blank line and Id; F's body
		// starts on line 4.
		imports := "\n"
		sources := map[string]string{}
		if math == 1 {
			imports = "import * as Math from \"./lib.js\"\n"
			sources["lib.vibe"] = "export function floor(N: number, M?: number): number { return N }\nexport function ceil(N: number): number { return N }\nexport function max(N: number, M: number): number { return N }\n"
			// A module's floor may return a fraction, so it excuses no division.
			outside = outside || strings.Contains(body, "/")
		}
		sources["main.vibe"] = imports + "function Id(N: number): number { return N }\nfunction F(A: number, B: number): number {\n  " + body + "\n}\n" +
			"theorem Thm(A: number, B: number) { const Got = F(A, B)\nassert(Got === Got) }\n"
		p := proofFuzzProgram(t, sources)
		proofFuzzCompile(t, p, sources)
		got := proofFuzzVerified(t, p)
		for _, found := range got {
			line, _ := strconv.Atoi(found[strings.Index(found, "@")+1:])
			if !strings.HasPrefix(found, "EK4313@") || !outside || line < 4 {
				t.Fatalf("%s: unexpected %s (outside the number rule: %v):\n%s", name, found, outside, sources["main.vibe"])
			}
		}
		if outside && len(got) == 0 {
			t.Fatalf("%s: no EK4313 for a form outside the number rule:\n%s", name, fmt.Sprint(sources["main.vibe"]))
		}
	})
}
