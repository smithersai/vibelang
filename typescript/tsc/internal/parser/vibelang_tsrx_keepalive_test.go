package parser_test

import (
	"strings"
	"testing"
)

// VIP-76 binds `s` automatically only inside a `keepAlive((s) => ...)`
// callback. An ordinary function whose first parameter happens to be named
// `s` keeps plain JSX.
func TestVibeLangTsrxOrdinarySParameterIsNotABuilder(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"

function label(s: string) { return @{ <span>{s}</span> } }

const kept = (h: any) => h.keepAlive((s) => @{ <Profile key="profile" /> })
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	if strings.Contains(out, "s.span") {
		t.Errorf("ordinary `s` parameter must not become a builder:\n%s", out)
	}
	if !strings.Contains(out, "<span>{s}</span>") {
		t.Errorf("ordinary function must keep plain JSX:\n%s", out)
	}
	if !strings.Contains(out, `Profile(s, { key: "profile"`) {
		t.Errorf("keepAlive callback must lower on `s`:\n%s", out)
	}
}
