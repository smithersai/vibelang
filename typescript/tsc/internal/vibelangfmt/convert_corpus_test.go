package vibelangfmt

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// layoutRank returns the rank of the layout Convert settles on for source,
// which parses: 0 when the full layout holds, more when Convert fell back.
func layoutRank(t *testing.T, name, source string, opts ConvertOptions) int {
	t.Helper()
	file, forms := parser.ParseVibeLangSyntax(sourceOptions(name), source)
	_, rank, err := convertLayout(name, source, rewriteSyntaxWords(source, file, forms, opts.To), opts)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return rank
}

// corpusFiles returns every .vibe and .vibex file under
// typescript/vibelang/cases, sorted.
func corpusFiles(t testing.TB) []string {
	t.Helper()
	root := filepath.Join("..", "..", "..", "vibelang", "cases")
	var files []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && (strings.HasSuffix(path, ".vibe") || strings.HasSuffix(path, ".vibex")) {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("cannot walk the case corpus: %v", err)
	}
	sort.Strings(files)
	return files
}

// TestConvertRoundTripCorpus holds the VIP-82 round trip on every .vibe and
// .vibex file of the acceptance corpus that parses: the human and the machine
// form are each a fixed point, each converts to the other byte for byte, and
// both are the same program as the file.
func TestConvertRoundTripCorpus(t *testing.T) {
	files := corpusFiles(t)
	if len(files) < 4000 {
		t.Fatalf("the corpus has %d files; expected the whole typescript/vibelang/cases tree", len(files))
	}
	for _, indent := range []int{1, 0} {
		parsed, failed, fallbacks, lossless := 0, 0, 0, 0
		for _, path := range files {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			name, source := filepath.Base(path), string(data)
			checked, violation := CheckConvertRoundTrip(name, source, indent)
			if !checked {
				continue
			}
			parsed++
			if violation != nil {
				failed++
				if failed <= 40 {
					t.Errorf("indent=%d %s: %v", indent, path, violation)
				}
				continue
			}
			toMachine := ConvertOptions{To: ModeMachine, Indent: indent}
			if layoutRank(t, name, source, toMachine) != 0 || layoutRank(t, name, source, ConvertOptions{To: ModeHuman}) != 0 {
				fallbacks++
				t.Errorf("indent=%d %s: the full layout changed the program, so Convert fell back", indent, path)
			}
			// Blank lines and the line breaks of a short block are layout the
			// machine form does not carry, so only a file without them comes
			// back byte for byte from its own human form.
			machine, _ := Convert(name, source, toMachine)
			back, _ := Convert(name, machine, ConvertOptions{To: ModeHuman})
			if direct, _ := Convert(name, source, ConvertOptions{To: ModeHuman}); back == direct {
				lossless++
			}
		}
		t.Logf("indent=%d: %d files, %d parse, %d break the round trip, %d fall back, %d keep every line of their human form", indent, len(files), parsed, failed, fallbacks, lossless)
		if failed > 40 {
			t.Errorf("indent=%d: %d more counterexamples not shown", indent, failed-40)
		}
	}
}
