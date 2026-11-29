; Theorem 1 -- Error-Slot Isolation & Non-Clobbering (spec/proof-obligations.md).
;
; State:  rt = (failed, errTag, errVal, defects)
;   failed/errTag/errVal  the primary failure slot of $EffectRT
;   defects               the chronological reason log (the fiber's Cause)
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
;   sanity      the transition model itself is satisfiable        -> sat
;   premise     the hypotheses of one obligation are satisfiable  -> sat
;   obligation  hypotheses plus the NEGATED goal                  -> unsat
(set-option :smt.mbqi true)

(declare-datatypes ((Reason 0)) ((
  (Fail (failTag Int) (failVal Int))
  (Die (dieVal Int))
  (Interrupt (fiberId Int)))))

(declare-datatypes ((Rt 0)) ((
  (mk-rt (failed Bool) (errTag Int) (errVal Int) (defects (Seq Reason))))))

(define-const DIE_TAG Int (- 1))
(define-const empty-log (Seq Reason) (as seq.empty (Seq Reason)))
(define-const clean Rt (mk-rt false 0 0 empty-log))

; fail(rt, t, v): write the slot and append the reason to the log.
; BEGIN fail
(define-fun rt-fail ((rt Rt) (t Int) (v Int)) Rt
  (mk-rt true t v (seq.++ (defects rt) (seq.unit (Fail t v)))))
; END fail

; die(rt, v): a defect. It takes the slot only when no failure holds it.
(define-fun rt-die ((rt Rt) (v Int)) Rt
  (mk-rt true
         (ite (failed rt) (errTag rt) DIE_TAG)
         (ite (failed rt) (errVal rt) v)
         (seq.++ (defects rt) (seq.unit (Die v)))))

; clear(rt): a catch recovered, or a finalizer/handler frame starts clean.
(define-fun rt-clear ((rt Rt)) Rt clean)

; saveError(rt): snapshot the whole error state into a stack frame.
(define-fun rt-save ((rt Rt)) Rt rt)

; restoreError(rt, saved): discard the inner state, reinstate the snapshot.
; BEGIN restore
(define-fun rt-restore ((rt Rt) (saved Rt)) Rt saved)
; END restore

; mergeFailure(rt, saved): saved is the earlier (body) state, rt is the later
; (finalizer) state. The earlier primary failure keeps the slot; the logs are
; concatenated earlier-first.
; BEGIN merge
(define-fun rt-merge ((rt Rt) (saved Rt)) Rt
  (mk-rt (or (failed saved) (failed rt))
         (ite (failed saved) (errTag saved) (errTag rt))
         (ite (failed saved) (errVal saved) (errVal rt))
         (seq.++ (defects saved) (defects rt))))
; END merge

(declare-const rt0 Rt)
(declare-const inner Rt)
(declare-const mid Rt)
(declare-const t1 Int)
(declare-const v1 Int)
(declare-const t2 Int)
(declare-const v2 Int)
(declare-const t3 Int)
(declare-const v3 Int)
(declare-const k Int)

; ---------------------------------------------------------------------------
; Sanity: the model is satisfiable AND the hazard is real. Without the
; save/restore protocol an inner failure overwrites the outer slot.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-and-unprotected-inner-fail-clobbers sat")
(assert (not (= t1 t2)))
(assert (= (errTag (rt-fail clean t1 v1)) t1))
(assert (not (= (errTag (rt-fail (rt-fail clean t1 v1) t2 v2)) t1)))
(assert (= (seq.len (defects (rt-fail (rt-fail clean t1 v1) t2 v2))) 2))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.1  Nested catch preservation. Outer fails (t1, v1); a frame saves and
; clears; the inner operation fails (t2, v2); the inner catch clears; the
; frame restores. The outer state is identical, log included.
; ---------------------------------------------------------------------------
(push)
(define-const a-outer Rt (rt-fail rt0 t1 v1))
(define-const a-saved Rt (rt-save a-outer))
(define-const a-inner Rt (rt-fail (rt-clear a-outer) t2 v2))
(define-const a-caught Rt (rt-clear a-inner))
(define-const a-final Rt (rt-restore a-caught a-saved))
(assert (not (failed rt0)))
(assert (not (= t1 t2)))
(echo "@check premise 1A.1-nested-catch-preserves-outer sat")
(check-sat)
(assert (not (and (= a-final a-outer)
                  (failed a-final)
                  (= (errTag a-final) t1)
                  (= (errVal a-final) v1)
                  (= (defects a-final) (defects a-outer)))))
(echo "@check obligation 1A.1-nested-catch-preserves-outer unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.2  Isolation from ARBITRARY inner behaviour. Whatever state the inner
; region reaches (any slot, any log), restore reinstates the outer failure.
; ---------------------------------------------------------------------------
(push)
(define-const b-outer Rt (rt-fail rt0 t1 v1))
(define-const b-final Rt (rt-restore inner (rt-save b-outer)))
(assert (failed inner))
(assert (not (= (errTag inner) t1)))
(echo "@check premise 1A.2-restore-isolates-arbitrary-inner-state sat")
(check-sat)
(assert (not (= b-final b-outer)))
(echo "@check obligation 1A.2-restore-isolates-arbitrary-inner-state unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.3  Two nesting levels. Level 1 fails (t1, v1) and saves; level 2 fails
; (t2, v2) and saves; level 3 fails (t3, v3) and is caught. Unwinding restores
; level 2 exactly, then level 1 exactly.
; ---------------------------------------------------------------------------
(push)
(define-const c-l1 Rt (rt-fail rt0 t1 v1))
(define-const c-s1 Rt (rt-save c-l1))
(define-const c-l2 Rt (rt-fail (rt-clear c-l1) t2 v2))
(define-const c-s2 Rt (rt-save c-l2))
(define-const c-l3 Rt (rt-clear (rt-fail (rt-clear c-l2) t3 v3)))
(define-const c-back2 Rt (rt-restore c-l3 c-s2))
(define-const c-back1 Rt (rt-restore (rt-clear c-back2) c-s1))
(assert (distinct t1 t2 t3))
(echo "@check premise 1A.3-two-level-nesting-restores-both sat")
(check-sat)
(assert (not (and (= c-back2 c-l2) (= (errTag c-back2) t2) (= (errVal c-back2) v2)
                  (= c-back1 c-l1) (= (errTag c-back1) t1) (= (errVal c-back1) v1))))
(echo "@check obligation 1A.3-two-level-nesting-restores-both unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.4  Clean recovery. After the inner catch clears, no residue of (t2, v2)
; remains: the state is exactly the clean state.
; ---------------------------------------------------------------------------
(push)
(define-const d-caught Rt (rt-clear (rt-fail (rt-clear (rt-fail rt0 t1 v1)) t2 v2)))
(echo "@check premise 1A.4-inner-recovery-leaves-no-residue sat")
(check-sat)
(assert (not (and (= d-caught clean)
                  (not (failed d-caught))
                  (= (seq.len (defects d-caught)) 0))))
(echo "@check obligation 1A.4-inner-recovery-leaves-no-residue unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.1  Body fails r1 = Fail(t1, v1); the finalizer fails r2 = Fail(t2, v2).
; The merged Cause is exactly [r1, r2] and the slot still holds (t1, v1).
; ---------------------------------------------------------------------------
(push)
(define-const e-body Rt (rt-fail clean t1 v1))
(define-const e-fin Rt (rt-fail (rt-clear e-body) t2 v2))
(define-const e-merged Rt (rt-merge e-fin (rt-save e-body)))
(assert (not (= t1 t2)))
(echo "@check premise 1B.1-body-fail-then-finalizer-fail sat")
(check-sat)
(assert (not (and (failed e-merged)
                  (= (errTag e-merged) t1)
                  (= (errVal e-merged) v1)
                  (= (seq.len (defects e-merged)) 2)
                  (= (seq.nth (defects e-merged) 0) (Fail t1 v1))
                  (= (seq.nth (defects e-merged) 1) (Fail t2 v2)))))
(echo "@check obligation 1B.1-body-fail-then-finalizer-fail unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.2  Body fails r1 = Fail(t1, v1); the finalizer dies r2 = Die(v2).
; ---------------------------------------------------------------------------
(push)
(define-const f-body Rt (rt-fail clean t1 v1))
(define-const f-fin Rt (rt-die (rt-clear f-body) v2))
(define-const f-merged Rt (rt-merge f-fin (rt-save f-body)))
(assert (not (= t1 DIE_TAG)))
(echo "@check premise 1B.2-body-fail-then-finalizer-die sat")
(check-sat)
(assert (not (and (failed f-merged)
                  (= (errTag f-merged) t1)
                  (= (errVal f-merged) v1)
                  (= (defects f-merged)
                     (seq.++ (seq.unit (Fail t1 v1)) (seq.unit (Die v2)))))))
(echo "@check obligation 1B.2-body-fail-then-finalizer-die unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.3  General completeness, arbitrary logs. No reason is dropped: the
; merged log has exactly |saved| + |later| reasons.
; ---------------------------------------------------------------------------
(push)
(define-const g-merged Rt (rt-merge inner (rt-save mid)))
(assert (failed mid))
(assert (failed inner))
(assert (>= (seq.len (defects mid)) 1))
(assert (>= (seq.len (defects inner)) 1))
(echo "@check premise 1B.3-merge-drops-no-reason sat")
(check-sat)
(assert (not (= (seq.len (defects g-merged))
                (+ (seq.len (defects mid)) (seq.len (defects inner))))))
(echo "@check obligation 1B.3-merge-drops-no-reason unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.4  General chronology, arbitrary logs. Every earlier reason keeps its
; index; every later reason sits after all earlier ones, in its own order.
; k is a Skolem index, so the claim holds for every position.
; ---------------------------------------------------------------------------
(push)
(define-const h-merged Rt (rt-merge inner (rt-save mid)))
(assert (>= (seq.len (defects mid)) 1))
(assert (>= (seq.len (defects inner)) 1))
(assert (<= 0 k))
(assert (< k (seq.len (defects h-merged))))
(echo "@check premise 1B.4-merge-is-chronological sat")
(check-sat)
(assert (not (ite (< k (seq.len (defects mid)))
                  (= (seq.nth (defects h-merged) k) (seq.nth (defects mid) k))
                  (= (seq.nth (defects h-merged) k)
                     (seq.nth (defects inner) (- k (seq.len (defects mid))))))))
(echo "@check obligation 1B.4-merge-is-chronological unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.5  The finalizer succeeded: merge is the identity on the body failure.
; ---------------------------------------------------------------------------
(push)
(define-const i-body Rt (rt-fail rt0 t1 v1))
(define-const i-merged Rt (rt-merge (rt-clear i-body) (rt-save i-body)))
(echo "@check premise 1B.5-clean-finalizer-keeps-body-failure sat")
(check-sat)
(assert (not (= i-merged i-body)))
(echo "@check obligation 1B.5-clean-finalizer-keeps-body-failure unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.6  The body succeeded, the finalizer failed: the finalizer failure is
; surfaced, not swallowed.
; ---------------------------------------------------------------------------
(push)
(define-const j-fin Rt (rt-fail (rt-clear clean) t2 v2))
(define-const j-merged Rt (rt-merge j-fin (rt-save clean)))
(echo "@check premise 1B.6-finalizer-failure-surfaces sat")
(check-sat)
(assert (not (and (failed j-merged)
                  (= (errTag j-merged) t2)
                  (= (errVal j-merged) v2)
                  (= (defects j-merged) (seq.unit (Fail t2 v2))))))
(echo "@check obligation 1B.6-finalizer-failure-surfaces unsat")
(check-sat)
(pop)
