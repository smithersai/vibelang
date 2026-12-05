package vibelangfmt

import "testing"

// TestConvertShiftsBlockCommentLines holds the later lines of a block comment
// to the line the comment starts on: the printer writes them relative to that
// line's indentation, so the forms emit the same JavaScript (VIP-82
// guarantee 3) only when they move with it.
func TestConvertShiftsBlockCommentLines(t *testing.T) {
	for _, tc := range []struct {
		name, source, machine, flat string
	}{
		{
			name:    "jsdoc",
			source:  "function f() {\n  /**\n   * doc\n   */\n  return 1\n}\n",
			machine: "function f(){\n /**\n  * doc\n  */\n return 1\n}\n",
			flat:    "function f(){\n/**\n * doc\n */\nreturn 1\n}\n",
		},
		{
			name:    "after code",
			source:  "function f() {\n  const x = 1 /* a\n    b */\n  return x\n}\n",
			machine: "function f(){\n const x=1 /* a\n   b */\n return x\n}\n",
			flat:    "function f(){\nconst x=1 /* a\n  b */\nreturn x\n}\n",
		},
		{
			name:    "tab",
			source:  "function f() {\n\t/**\n\t * doc\n\t */\n\treturn 1\n}\n",
			machine: "function f(){\n /**\n  * doc\n  */\n return 1\n}\n",
			flat:    "function f(){\n/**\n * doc\n */\nreturn 1\n}\n",
		},
		{
			name:    "second comment on a moved line",
			source:  "function f() {\n  /* a\n   b */ /* c\n     d */\n  return 1\n}\n",
			machine: "function f(){\n /* a\n  b */ /* c\n    d */\n return 1\n}\n",
			flat:    "function f(){\n/* a\n b */ /* c\n   d */\nreturn 1\n}\n",
		},
		{
			name:    "template keeps its lines",
			source:  "function f() {\n  const s = `a\n    b` /* c\n    d */\n  return s\n}\n",
			machine: "function f(){\n const s=`a\n    b` /* c\n    d */\n return s\n}\n",
			flat:    "function f(){\nconst s=`a\n    b` /* c\n    d */\nreturn s\n}\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, want := range []struct {
				indent int
				text   string
			}{{1, tc.machine}, {0, tc.flat}} {
				got, err := Convert("main.vibe", tc.source, ConvertOptions{To: ModeMachine, Indent: want.indent})
				if err != nil {
					t.Fatal(err)
				}
				if got != want.text {
					t.Fatalf("indent %d:\ngot:\n%s\nwant:\n%s", want.indent, got, want.text)
				}
				if checked, err := CheckConvertRoundTrip("main.vibe", tc.source, want.indent); !checked || err != nil {
					t.Fatalf("indent %d: round trip: checked=%v %v", want.indent, checked, err)
				}
			}
		})
	}
}
