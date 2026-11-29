package proofs

import (
	"context"
	"strings"
	"testing"
)

// mutation replaces one `; BEGIN <block>` .. `; END <block>` region of a
// script with a wrong definition and names the check that must then fail.
type mutation struct {
	file, block, replacement, wantFailure string
}

const (
	stHead = "(define-fun fin-invoke ((s St) (o Int)) St (let ((i (- (len s) 1))) "
	sysTl  = " (next s) (total s) (done s) (ro s) (pcO s) 6 (idx s)))"
	trRest = " (tval t) (tfl t) (ttag t) (tthr t) (tfin t) "
)

// errorSlotMutations break Theorem 1: restore, precedence, merge and the
// emitted runtime's boxing and payload reload.
var errorSlotMutations = []mutation{
	{"error_slot.smt2", "restore", "(define-fun rt-restore ((rt Rt) (s Rt)) Rt rt)", "1B.6-"},
	{"error_slot.smt2", "restore",
		"(define-fun rt-restore ((rt Rt) (s Rt)) Rt (mk-rt (failed s) (errTag s) (errObj s) nil (di s)))", "1B.2b-"},
	{"error_slot.smt2", "fail",
		"(define-fun rt-fail ((rt Rt) (t Int) (v Int)) Rt (mk-rt true t v (ite (failed rt) (after rt (Fail t v)) (defects rt)) (ite (failed rt) (len (reasons rt)) 0)))",
		"model-sat-rt-ts-trace-vectors"},
	{"error_slot.smt2", "die",
		"(define-fun rt-die ((rt Rt) (d Int)) Rt (ite (not (failed rt)) (mk-rt true DIE d (seq.unit (Die d)) 0) (mk-rt true (errTag rt) (errObj rt) (after rt (Die d)) (di rt))))",
		"model-sat-rt-ts-trace-vectors"},
	{"error_slot.smt2", "other-wins",
		"(define-fun other-wins ((ot Int) (tt Int)) Bool (or (not (lower ot)) (and (lower tt) (or (= ot DIE) (= tt INT)))))", "1B.2b-"},
	{"error_slot.smt2", "merge",
		"(define-fun rt-merge ((rt Rt) (o Rt)) Rt (ite (not (failed o)) rt (mk-rt true (errTag o) (errObj o) (reasons o) (di o))))", "1B.3-"},
	{"error_slot.smt2", "box",
		"(define-fun em-box ((e Em)) Em (ite (and (efailed e) (not (= (otag (obj e)) (etag e)))) (mk-em true (etag e) (mk-obj (etag e) (pay e)) (pay e) (edefects e)) e))",
		"1B.6-"},
	{"error_slot.smt2", "em-restore",
		"(define-fun em-restore ((e Em) (s Em)) Em (mk-em (efailed s) (etag s) (obj s) (pay e) (edefects s)))", "1B.6-"},
}

// scopeMaskMutations break Theorem 2: LIFO order, settlement, the mask and
// interrupt delivery.
var scopeMaskMutations = []mutation{
	{"scope_mask.smt2", "finstep",
		stHead + "(mk-st i (unint s) (pend s) (deliv s) 0 i (+ (fails s) (failed-outcome o)) (seq.++ (trace s) (seq.unit (* 2 i)) (seq.unit (+ (* 2 i) 1))))))",
		"model-sat-concrete-close-run"},
	{"scope_mask.smt2", "finstep",
		stHead + "(ite (= o ASYNC) (mk-st i (unint s) (pend s) (deliv s) 1 i (fails s) (seq.++ (trace s) (seq.unit (* 2 (len s))))) (mk-st i (unint s) (pend s) (deliv s) 0 i (+ (fails s) (failed-outcome o)) (seq.++ (trace s) (seq.unit (* 2 (len s))) (seq.unit (+ (* 2 (len s)) 1)))))))",
		"model-sat-concrete-close-run"},
	{"scope_mask.smt2", "settle",
		"(define-fun fin-settle ((s St) (rejected Bool)) St (mk-st (len s) (- (unint s) 1) (pend s) (deliv s) 0 (cur s) (+ (fails s) (ite rejected 1 0)) (seq.++ (trace s) (seq.unit (+ (* 2 (cur s)) 1)))))",
		"model-sat-concrete-close-run"},
	{"scope_mask.smt2", "enter", "(define-fun enter-mask ((s St)) St s)", "model-sat-concrete-close-run"},
	{"scope_mask.smt2", "check", "(define-fun check ((s St)) St s)", "model-sat-concrete-close-run"},
	{"scope_mask.smt2", "restore", "(define-fun restore-mask ((s St) (p Int)) St (exit-mask s))", "2B.3-"},
	{"scope_mask.smt2", "deliverable",
		"(define-fun deliverable ((s St)) Bool (and (pend s) (<= (unint s) 1)))", "model-sat-concrete-close-run"},
}

// sendabilityMutations break Theorem 3: the checker, the cursor, the layout
// and the generation fence.
var sendabilityMutations = []mutation{
	{"sendability.smt2", "verdict",
		"(define-fun verdict ((r Int)) Int (ite (or (= r R_LOCAL) (= r R_SENDABLE_FN) (= r R_PROPERTY_WRITE)) 0 (ite (or (= r R_MUTABLE_OUTER) (= r R_MUTABLE_MODULE) (= r R_MODULE_CONST)) 3 (ite (or (= r R_HOST_GLOBAL) (= r R_SERVICE)) 4 5))))",
		"3A.3-"},
	{"sendability.smt2", "scan", "(define-fun scan-step ((res Int) (r Int)) Int (verdict r))", "model-sat-"},
	{"sendability.smt2", "claim",
		"(define-fun claim-index ((cursor Int)) Int (div cursor 2))\n(define-fun claim-next ((cursor Int)) Int (wrap32 (+ cursor 1)))", "3A.4-"},
	{"sendability.smt2", "slice",
		"(define-fun slot-addr ((idx Int) (byte Int)) Int (+ output-base idx byte))\n(define-fun arena-addr ((idx Int) (byte Int)) Int (+ task-arena-base (* idx task-arena) byte))",
		"3A.5-"},
	{"sendability.smt2", "slice",
		"(define-fun slot-addr ((idx Int) (byte Int)) Int (+ output-base (* idx result) byte))\n(define-fun arena-addr ((idx Int) (byte Int)) Int byte)",
		"3A.5-"},
	{"sendability.smt2", "nextgen", "(define-fun next-gen ((g Int)) Int (mod (+ g 2) 1073741824))", "model-sat-"},
	{"sendability.smt2", "quiesce", "(define-fun o-parked-guard ((s Sys)) Bool (= (pcO s) 1))", "3B.2-"},
	{"sendability.smt2", "reread", "(define-fun w-reread ((s Sys)) Sys (set-pc s 3))", "3B.2-"},
	{"sendability.smt2", "run",
		"(define-fun w-run ((s Sys) (fails Bool)) Sys (mk-sys (gen s) (ite fails 1 0)" + sysTl, "3B.4-"},
}

// trampolineMutations break Theorem 4: the bounce, the live native stack,
// exception unwinding and depth restoration.
var trampolineMutations = []mutation{
	{"trampoline_bound.smt2", "bounce-guard", "(define-fun bounces ((t Tr)) Bool false)", "model-sat-run-completes"},
	{"trampoline_bound.smt2", "call",
		"(define-fun tr-call ((t Tr)) Tr (ite (= (drv t) 1) (mk-tr 0 (- (rem t) 1) (nat t) (+ (gen t) 1) 1 0" + trRest + "(peak t)) (ite (bounces t) (mk-tr 0 (- (rem t) 1) 0 1 1 0" + trRest + "(max2 (peak t) 2)) (mk-tr 0 (- (rem t) 1) (+ (nat t) 1) 0 0 (+ (d t) 1)" + trRest + "(max2 (peak t) (+ (nat t) 1))))))",
		"model-sat-run-completes"},
	{"trampoline_bound.smt2", "unwind",
		"(define-fun pop-gen ((t Tr)) Int (ite (= (drv t) 1) (ite (= (mode t) 3) 0 (- (gen t) 1)) 0))", "4B.2-"},
	{"trampoline_bound.smt2", "restore-depth",
		"(define-fun pop-d ((t Tr)) Int (ite (= (drv t) 1) 0 (ite (> (d t) 0) (- (d t) 1) 0)))", "4A.2-"},
}

// TestMutatedModelsAreRefuted breaks each model in one place and requires Z3
// to stop proving it. A proof that survives its own model being wrong would
// be a tautology.
func TestMutatedModelsAreRefuted(t *testing.T) {
	z3 := z3OrSkip(t)
	var all []mutation
	for _, group := range [][]mutation{errorSlotMutations, scopeMaskMutations, sendabilityMutations, trampolineMutations} {
		all = append(all, group...)
	}
	for _, m := range all {
		script, err := Source(m.file)
		if err != nil {
			t.Fatal(err)
		}
		mutated, err := Mutate(script, m.block, m.replacement)
		if err != nil {
			t.Fatal(err)
		}
		_, err = RunSMT(context.Background(), z3, m.file, mutated)
		if err == nil {
			t.Fatalf("%s with block %q mutated still verifies: the proof does not depend on the model", m.file, m.block)
		}
		if !strings.Contains(err.Error(), m.wantFailure) {
			t.Fatalf("%s/%s: failure %q does not mention %q", m.file, m.block, err, m.wantFailure)
		}
		t.Logf("%s/%s refuted: %v", m.file, m.block, err)
	}
	t.Logf("TOTAL: %d model mutations, every one refuted by Z3", len(all))
}
