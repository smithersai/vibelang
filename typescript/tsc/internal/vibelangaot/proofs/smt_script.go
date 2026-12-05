package proofs

import (
	"fmt"
	"strings"
)

// Check kinds announced by `(echo "@check <kind> <id> <expect>")`.
const (
	// KindSanity marks the satisfiability check of the transition model.
	KindSanity = "sanity"
	// KindPremise marks the satisfiability check of an obligation's hypotheses.
	KindPremise = "premise"
	// KindObligation marks the unsatisfiability check of a negated goal.
	KindObligation = "obligation"
)

const (
	verdictSat   = "sat"
	verdictUnsat = "unsat"
	checkPrefix  = "@check "
)

// Check is one announced `(check-sat)` of an SMT script.
type Check struct {
	// Kind is KindSanity, KindPremise or KindObligation.
	Kind string
	// ID names the check, for example "1A.1-nested-catch-preserves-outer".
	ID string
	// Expect is the verdict the script announces: "sat" or "unsat".
	Expect string
	// Got is the verdict Z3 returned. It is empty before the script runs.
	Got string
}

// scriptState tracks the structural position while scanning a script.
type scriptState struct {
	depth        int
	pending      *Check
	blockPremise string
	assertsSince int
	checks       []Check
}

// ParseScript statically validates an SMT script and returns its announced
// checks in order. The rules make a vacuous or tautological script fail before
// any solver runs:
//
//   - every (check-sat) is announced by exactly one preceding @check echo;
//   - the first check is a sanity check, inside its own (push)/(pop);
//   - sanity and premise checks expect sat, obligations expect unsat;
//   - every obligation follows a premise with the same id in the same
//     (push) block, with at least one (assert ...) between them;
//   - (push) and (pop) balance and never nest;
//   - at least one obligation exists.
func ParseScript(script string) ([]Check, error) {
	st := &scriptState{}
	for lineNo, raw := range strings.Split(script, "\n") {
		line := stripSMTComment(raw)
		if line == "" {
			continue
		}
		if err := st.consume(line); err != nil {
			return nil, fmt.Errorf("line %d: %w", lineNo+1, err)
		}
	}
	return st.finish()
}

func stripSMTComment(line string) string {
	inString := false
	for i, r := range line {
		switch {
		case r == '"':
			inString = !inString
		case r == ';' && !inString:
			return strings.TrimSpace(line[:i])
		}
	}
	return strings.TrimSpace(line)
}

func (st *scriptState) consume(line string) error {
	switch {
	case line == "(push)":
		if st.depth != 0 {
			return fmt.Errorf("nested (push)")
		}
		st.depth, st.blockPremise, st.assertsSince = 1, "", 0
	case line == "(pop)":
		if st.depth != 1 {
			return fmt.Errorf("(pop) without (push)")
		}
		if st.pending != nil {
			return fmt.Errorf("check %q announced but never run", st.pending.ID)
		}
		st.depth = 0
	case strings.HasPrefix(line, `(echo "`):
		return st.announce(line)
	case line == "(check-sat)":
		return st.runCheck()
	case strings.HasPrefix(line, "(check-sat"):
		return fmt.Errorf("only the plain (check-sat) form is allowed")
	case strings.HasPrefix(line, "(assert"):
		st.assertsSince++
	}
	return nil
}

func (st *scriptState) announce(line string) error {
	text := strings.TrimSuffix(strings.TrimPrefix(line, `(echo "`), `")`)
	if !strings.HasPrefix(text, checkPrefix) {
		return fmt.Errorf("echo must announce a check, got %q", text)
	}
	if st.pending != nil {
		return fmt.Errorf("check %q announced twice before (check-sat)", st.pending.ID)
	}
	c, err := parseAnnouncement(text)
	if err != nil {
		return err
	}
	st.pending = &c
	return nil
}

func parseAnnouncement(text string) (Check, error) {
	fields := strings.Fields(text)
	if len(fields) != 4 {
		return Check{}, fmt.Errorf("announcement %q must be `@check <kind> <id> <expect>`", text)
	}
	c := Check{Kind: fields[1], ID: fields[2], Expect: fields[3]}
	switch c.Kind {
	case KindSanity, KindPremise:
		if c.Expect != verdictSat {
			return c, fmt.Errorf("%s check %q must expect sat", c.Kind, c.ID)
		}
	case KindObligation:
		if c.Expect != verdictUnsat {
			return c, fmt.Errorf("obligation %q must expect unsat", c.ID)
		}
	default:
		return c, fmt.Errorf("unknown check kind %q", c.Kind)
	}
	return c, nil
}

func (st *scriptState) runCheck() error {
	if st.pending == nil {
		return fmt.Errorf("(check-sat) without a preceding @check announcement")
	}
	if st.depth != 1 {
		return fmt.Errorf("check %q is outside (push)/(pop)", st.pending.ID)
	}
	c := *st.pending
	st.pending = nil
	if len(st.checks) == 0 && c.Kind != KindSanity {
		return fmt.Errorf("first check must be the model sanity check, got %s %q", c.Kind, c.ID)
	}
	switch c.Kind {
	case KindPremise:
		st.blockPremise, st.assertsSince = c.ID, 0
	case KindObligation:
		if st.blockPremise != c.ID {
			return fmt.Errorf("obligation %q has no premise check in its block", c.ID)
		}
		if st.assertsSince == 0 {
			return fmt.Errorf("obligation %q asserts no negated goal after its premise", c.ID)
		}
		st.blockPremise = ""
	}
	st.checks = append(st.checks, c)
	return nil
}

func (st *scriptState) finish() ([]Check, error) {
	if st.depth != 0 {
		return nil, fmt.Errorf("unbalanced (push)")
	}
	if st.pending != nil {
		return nil, fmt.Errorf("check %q announced but never run", st.pending.ID)
	}
	seen := map[string]bool{}
	obligations := 0
	for _, c := range st.checks {
		key := c.Kind + " " + c.ID
		if seen[key] {
			return nil, fmt.Errorf("duplicate check %q", key)
		}
		seen[key] = true
		if c.Kind == KindObligation {
			obligations++
		}
	}
	if obligations == 0 {
		return nil, fmt.Errorf("script proves no obligation")
	}
	return st.checks, nil
}

// MatchOutput compares Z3's stdout with the announced checks. Stdout must be
// exactly one announcement line followed by one verdict line per check, in
// order, and every verdict must equal the announced expectation. Any other
// line, such as `unknown`, `timeout` or `(error ...)`, is a failure.
func MatchOutput(checks []Check, stdout string) ([]Check, error) {
	var lines []string
	for _, l := range strings.Split(stdout, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			lines = append(lines, l)
		}
	}
	out := make([]Check, 0, len(checks))
	for i, c := range checks {
		want := checkPrefix + c.Kind + " " + c.ID + " " + c.Expect
		if 2*i+1 >= len(lines) {
			return out, fmt.Errorf("z3 output ended before check %s %q", c.Kind, c.ID)
		}
		if lines[2*i] != want {
			return out, fmt.Errorf("z3 output line %d: got %q, want %q", 2*i+1, lines[2*i], want)
		}
		c.Got = lines[2*i+1]
		out = append(out, c)
		if c.Got != c.Expect {
			return out, fmt.Errorf("%s %q: z3 answered %q, want %q", c.Kind, c.ID, c.Got, c.Expect)
		}
	}
	if len(lines) != 2*len(checks) {
		return out, fmt.Errorf("z3 printed %d extra line(s), first: %q", len(lines)-2*len(checks), lines[2*len(checks)])
	}
	return out, nil
}

// Mutate replaces the text between `; BEGIN <block>` and `; END <block>` in an
// SMT script. Tests use it to confirm that a wrong model is refuted.
func Mutate(script, block, replacement string) (string, error) {
	begin, end := "; BEGIN "+block+"\n", "; END "+block+"\n"
	i := strings.Index(script, begin)
	j := strings.Index(script, end)
	if i < 0 || j < 0 || j < i {
		return "", fmt.Errorf("mutation block %q not found", block)
	}
	return script[:i+len(begin)] + replacement + "\n" + script[j:], nil
}
