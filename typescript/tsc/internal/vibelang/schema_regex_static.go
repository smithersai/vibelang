package vibelang

import "strings"

// VIP-77 §3 reports EK7704 only for a literal that provably violates a regex.
// The compiler evaluates the pattern with Go's RE2 engine, so the check runs
// only where RE2 and ECMAScript agree; everything else stays a runtime check.

// regexSharedEscapes lists the characters that mean the same after a backslash
// in an ECMAScript pattern without the `u` flag and in RE2.
const regexSharedEscapes = `dDwWsSbBtnrfv0/.\-^$*+?()[]{}|`

// staticRegexPrefix returns the RE2 flag prefix for an ECMAScript pattern body
// and flags, and false when RE2 would read the pattern differently.
func staticRegexPrefix(body string, flags string) (string, bool) {
	prefix := ""
	for _, flag := range flags {
		switch flag {
		case 'i', 'm', 's':
			prefix += "(?" + string(flag) + ")"
		case 'g':
		default:
			return "", false // `u`, `v` and `y` change how the pattern matches.
		}
	}
	if strings.Contains(body, "[:") {
		return "", false // RE2 reads `[[:alpha:]]` as a POSIX class.
	}
	for i := 0; i < len(body); i++ {
		switch body[i] {
		case '\\':
			i++
			if i >= len(body) || !strings.ContainsRune(regexSharedEscapes, rune(body[i])) {
				return "", false
			}
		case '(':
			if i+2 < len(body) && body[i+1] == '?' && !strings.ContainsRune(":=!<", rune(body[i+2])) {
				return "", false // RE2 inline flags such as `(?i)`.
			}
		}
	}
	return prefix, true
}

// staticRegexSubject reports whether RE2 and ECMAScript class every character
// of value alike under pattern: `\s` differs outside ASCII and on a vertical
// tab, `.` differs on a carriage return, and `i` folds case differently outside
// ASCII.
func staticRegexSubject(value string, pattern string) bool {
	for _, r := range value {
		if r > 0x7e || r == '\v' || r == '\r' {
			return false
		}
	}
	for _, r := range pattern {
		if r > 0x7e {
			return false
		}
	}
	return true
}
