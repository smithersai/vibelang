package vibelangfuzz

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

var (
	efMulStars   = []string{"ef * ", "ef* ", "ef *", "ef*"}
	efMulCallees = []string{"fn", "load", "$run", "fn<T>"}
	// The first three are parameter lists too; the rest are arguments only.
	efMulArgs   = []string{"x", "", "x, y", "(a + b)", "g(1)"}
	efMulBodies = []string{"log(x)", "", "let y = 1", "yield 1"}
	// efMulBreaks put the brace on a later line; efMulSameLine keep it on
	// the line of the closing parenthesis.
	efMulBreaks   = []string{"\n", "\r\n", " // why\n", " /* a\nb */ ", "\n\n  ", "\u2028", ";\n"}
	efMulSameLine = []string{" ", "", " /* keep */ ", "\t"}
)

func parseVibeStatements(t *testing.T, source string) []*ast.Node {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute("/fuzz.vibe"),
		PathKey:  tspath.PathKey("/fuzz.vibe"),
	}, source, core.ScriptKindTS)
	if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
		t.Fatalf("unexpected syntax error %v in:\n%s", diagnostics[0], source)
	}
	return file.Statements.Nodes
}

// FuzzMachineEfMultiplicationBlock generates `ef * fn(x)` followed by a block
// and holds the parser to the reading the text had before VIP-82 gave ef a
// meaning: with the brace on a later line it is a multiplication statement and
// a separate block, and only with the brace on the same line is it the
// producer declaration `ef* fn(x) { ... }`. The same generated head, spelled
// `effect function*`, must keep its long spelling under conversion when its
// body starts on a later line, and round-trip either way.
func FuzzMachineEfMultiplicationBlock(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(28) {
		f.Add(i, i/4, i/3, i, i%2 == 0)
	}
	f.Fuzz(func(t *testing.T, star, callee, args, gap uint8, breaks bool) {
		gaps := efMulSameLine
		if breaks {
			gaps = efMulBreaks
		}
		list := efMulArgs[int(args)%len(efMulArgs)]
		if !breaks {
			list = efMulArgs[int(args)%3]
		}
		head := efMulCallees[int(callee)%len(efMulCallees)] + "(" + list + ")"
		between := gaps[int(gap)%len(gaps)]
		body := efMulBodies[int(args)%len(efMulBodies)]
		if breaks && body == "yield 1" {
			body = "log(x)"
		}
		source := "const ef = 2\n" + efMulStars[int(star)%len(efMulStars)] + head + between + "{ " + body + " }\n"
		statements := parseVibeStatements(t, source)
		if breaks {
			if len(statements) != 3 || statements[1].Kind != ast.KindExpressionStatement || statements[2].Kind != ast.KindBlock {
				t.Fatalf("want a multiplication statement and a separate block, got %d statements (%v):\n%s", len(statements), kindsOf(statements), source)
			}
			expression := statements[1].Expression()
			if expression.Kind != ast.KindBinaryExpression || expression.AsBinaryExpression().OperatorToken.Kind != ast.KindAsteriskToken {
				t.Fatalf("want ef * call, got %v:\n%s", expression.Kind, source)
			}
		} else if len(statements) != 2 || statements[1].Kind != ast.KindFunctionDeclaration || statements[1].AsFunctionDeclaration().AsteriskToken == nil {
			t.Fatalf("want a producer declaration, got %v:\n%s", kindsOf(statements), source)
		}
		checkEfProducerConversion(t, efMulCallees[int(callee)%len(efMulCallees)]+"("+efMulArgs[int(args)%3]+")", between, breaks)
	})
}

// checkEfProducerConversion converts `effect function* head { }` with between
// before its body: the machine form spells ef* only where that still parses
// as the declaration.
func checkEfProducerConversion(t *testing.T, head, between string, breaks bool) {
	t.Helper()
	if strings.HasPrefix(between, ";") {
		return
	}
	human := "effect function* " + head + between + "{ yield 1 }\n"
	machine, err := vibelangfmt.Convert("fuzz.vibe", human, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: 1})
	if err != nil {
		t.Fatalf("convert: %v\n%s", err, human)
	}
	if short := strings.HasPrefix(machine, "ef*"); short == breaks {
		t.Fatalf("breaks=%v but machine form is:\n%s", breaks, machine)
	}
	if _, err := vibelangfmt.CheckConvertRoundTrip("fuzz.vibe", human, 1); err != nil {
		t.Fatalf("%v\n%s", err, human)
	}
}

func kindsOf(nodes []*ast.Node) []ast.Kind {
	kinds := make([]ast.Kind, len(nodes))
	for i, node := range nodes {
		kinds[i] = node.Kind
	}
	return kinds
}

// FuzzMachineEffectHeadLineBreaks generates effect declarations with a line
// break at each gap of the head (after effect, after function, on either
// side of a producer's *) and holds Convert to accept every one: the machine
// form keeps the long spelling where ef would not parse, and the round trip
// holds.
func FuzzMachineEffectHeadLineBreaks(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(32) {
		f.Add(i, i/2, i%2 == 0)
	}
	f.Fuzz(func(t *testing.T, where, gap uint8, producer bool) {
		gaps := [4]string{" ", " ", " ", " "}
		broken := efMulBreaks[int(gap)%(len(efMulBreaks)-1)]
		slot := int(where) % 5
		if slot < 4 {
			gaps[slot] = broken
		}
		// effect <0> function <1> * <2> name ... ) <3> {
		source := "effect" + gaps[0] + "function" + gaps[1]
		if producer {
			source += "*" + gaps[2]
		}
		source += "f(n: number)" + gaps[3] + "{ return n }\n"
		if slot == 0 {
			// A line break after effect ends the statement: not a declaration.
			return
		}
		machine, err := vibelangfmt.Convert("fuzz.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeMachine, Indent: 1})
		if err != nil {
			t.Fatalf("convert rejects a valid declaration: %v\n%s", err, source)
		}
		headBreak := slot == 1 || producer && (slot == 2 || slot == 3)
		if short := strings.HasPrefix(machine, "ef"+" ") || strings.HasPrefix(machine, "ef*"); short == headBreak {
			t.Fatalf("slot %d producer=%v: machine form is:\n%s", slot, producer, machine)
		}
		if _, err := vibelangfmt.CheckConvertRoundTrip("fuzz.vibe", source, 1); err != nil {
			t.Fatalf("%v\n%s", err, source)
		}
	})
}
