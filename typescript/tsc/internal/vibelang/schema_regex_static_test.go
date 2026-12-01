package vibelang

import "testing"

// VIP-77 §3: the compiler evaluates a where regex only when RE2 reads the
// pattern as ECMAScript does.
func TestStaticRegexPrefix(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		body, flags, prefix string
		ok                  bool
	}{
		{`^[^@\s]+@[^@\s]+\.[^@\s]+$`, "", "", true},
		{`^[a-z]+$`, "i", "(?i)", true},
		{`^a.b$`, "ms", "(?m)(?s)", true},
		{`^\d{2}\/\d{2}$`, "g", "", true},
		{`^(?:a|b)(?<name>c)$`, "", "", true},
		{`^.$`, "u", "", false},           // u changes what . matches
		{`^a$`, "y", "", false},           // sticky
		{`^[[:alpha:]]+$`, "", "", false}, // a POSIX class in RE2 only
		{`^\p{L}+$`, "", "", false},       // a Unicode class in RE2 only
		{`^\Aa\z$`, "", "", false},        // RE2 anchors
		{`^A$`, "", "", false},            // RE2 has no \u escape
		{`^(?i)a$`, "", "", false},        // RE2 inline flags
		{`^a\`, "", "", false},
	} {
		prefix, ok := staticRegexPrefix(test.body, test.flags)
		if ok != test.ok || prefix != test.prefix {
			t.Errorf("staticRegexPrefix(%q, %q) = %q, %v; want %q, %v", test.body, test.flags, prefix, ok, test.prefix, test.ok)
		}
	}
}

func TestStaticRegexSubject(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		value, pattern string
		ok             bool
	}{
		{"not-an-email", `/^[^@\s]+@/`, true},
		{"a b\tc\n", `/\s/`, true},
		{"a b", `/^a\sb$/`, false},  // \s differs outside ASCII
		{"a\vb", `/^a\sb$/`, false}, // and on a vertical tab
		{"a\rb", `/^a.b$/`, false},  // . differs on a carriage return
		{"s", "/^ſ$/i", false},      // case folding differs outside ASCII
	} {
		if got := staticRegexSubject(test.value, test.pattern); got != test.ok {
			t.Errorf("staticRegexSubject(%q, %q) = %v, want %v", test.value, test.pattern, got, test.ok)
		}
	}
}
