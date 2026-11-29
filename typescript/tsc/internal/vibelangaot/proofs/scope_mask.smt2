; Theorem 2 -- LIFO Scope Unwinding & Uninterruptible Mask Restoration
; (spec/proof-obligations.md).
;
; State:  st = (len, unint, intr, trace)
;   len    |scopes|, the number of registered finalizers f_0 .. f_{len-1}
;   unint  the uninterruptible mask depth of $EffectRT
;   intr   an interrupt has arrived and is pending
;   trace  ghost log: indices of the finalizers invoked so far, in order
;
; closeTo(mark) is the loop
;     unint++ ; while (len > mark) { run f_{len-1}; len-- } ; unint--
; It is proved for ARBITRARY len0, mark and u0 by induction on the loop:
; base (2A.1), inductive step (2A.2), exit (2A.3). k is a Skolem index, so the
; ordering claim holds at every trace position.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(declare-datatypes ((St 0)) ((
  (mk-st (len Int) (unint Int) (intr Bool) (trace (Seq Int))))))

; BEGIN enter
(define-fun enter-mask ((s St)) St
  (mk-st (len s) (+ (unint s) 1) (intr s) (trace s)))
; END enter

(define-fun exit-mask ((s St)) St
  (mk-st (len s) (- (unint s) 1) (intr s) (trace s)))

; One loop iteration: invoke the top finalizer f_{len-1}, then pop it.
; BEGIN finstep
(define-fun fin-step ((s St)) St
  (mk-st (- (len s) 1) (unint s) (intr s)
         (seq.++ (trace s) (seq.unit (- (len s) 1)))))
; END finstep

; An interrupt request only raises the pending flag. It never changes len,
; trace or the mask, so it cannot abort anything by itself.
(define-fun interrupt ((s St)) St
  (mk-st (len s) (unint s) true (trace s)))

; BEGIN deliverable
(define-fun deliverable ((s St)) Bool
  (and (intr s) (= (unint s) 0)))
; END deliverable

(declare-const len0 Int)
(declare-const mark Int)
(declare-const u0 Int)
(declare-const i0 Bool)
(declare-const s St)
(declare-const k Int)
(declare-const nested Int)

(define-fun wf () Bool
  (and (<= 0 mark) (<= mark len0) (>= u0 0)))

; Loop invariant of closeTo.
(define-fun inv ((x St)) Bool
  (and (= (unint x) (+ u0 1))
       (<= mark (len x))
       (<= (len x) len0)
       (= (seq.len (trace x)) (- len0 (len x)))))

; Position j of the trace holds finalizer index len0-1-j (strict LIFO).
(define-fun ordered-at ((x St) (j Int)) Bool
  (=> (and (<= 0 j) (< j (seq.len (trace x))))
      (= (seq.nth (trace x) j) (- (- len0 1) j))))

; ---------------------------------------------------------------------------
; Sanity: a concrete run. Three finalizers, closeTo(1) from mask depth 0, an
; interrupt arriving between the two finalizer invocations. The run exists,
; invokes [f_2, f_1], and ends deliverable.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-concrete-close-run sat")
(define-const c0 St (mk-st 3 0 false (as seq.empty (Seq Int))))
(define-const c1 St (enter-mask c0))
(define-const c2 St (fin-step c1))
(define-const c3 St (interrupt c2))
(define-const c4 St (fin-step c3))
(define-const c5 St (exit-mask c4))
(assert (= (trace c5) (seq.++ (seq.unit 2) (seq.unit 1))))
(assert (= (len c5) 1))
(assert (not (deliverable c3)))
(assert (not (deliverable c4)))
(assert (deliverable c5))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.1  Base: the invariant holds on loop entry.
; ---------------------------------------------------------------------------
(push)
(define-const b-entry St (enter-mask (mk-st len0 u0 i0 (as seq.empty (Seq Int)))))
(assert wf)
(echo "@check premise 2A.1-close-invariant-base sat")
(check-sat)
(assert (not (and (inv b-entry) (ordered-at b-entry k))))
(echo "@check obligation 2A.1-close-invariant-base unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.2  Step: one iteration preserves the invariant and extends the LIFO
; order, with or without an interrupt arriving around it.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (ordered-at s k))
(assert (> (len s) mark))
(echo "@check premise 2A.2-close-invariant-step sat")
(check-sat)
(assert (not (and (inv (fin-step s))
                  (ordered-at (fin-step s) k)
                  (inv (fin-step (interrupt s)))
                  (ordered-at (fin-step (interrupt s)) k)
                  (inv (interrupt (fin-step s)))
                  (ordered-at (interrupt (fin-step s)) k))))
(echo "@check obligation 2A.2-close-invariant-step unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.3  Exit: when the loop stops, |scopes| == mark, exactly len0 - mark
; finalizers ran, the first was f_{len0-1}, the last was f_mark, and each
; one is the predecessor of the one before it.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (ordered-at s 0))
(assert (ordered-at s k))
(assert (ordered-at s (+ k 1)))
(assert (ordered-at s (- (seq.len (trace s)) 1)))
(assert (not (> (len s) mark)))
(assert (<= 0 k))
(assert (< (+ k 1) (seq.len (trace s))))
(echo "@check premise 2A.3-close-exit-is-strict-lifo sat")
(check-sat)
(assert (not (and (= (len s) mark)
                  (= (seq.len (trace s)) (- len0 mark))
                  (= (seq.nth (trace s) 0) (- len0 1))
                  (= (seq.nth (trace s) (- (seq.len (trace s)) 1)) mark)
                  (= (seq.nth (trace s) (+ k 1)) (- (seq.nth (trace s) k) 1)))))
(echo "@check obligation 2A.3-close-exit-is-strict-lifo unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2B.1  Every finalizer invocation runs with unint >= 1, including under any
; balanced nested masking the finalizer performs (nested >= 0), so a pending
; interrupt is never deliverable during cleanup.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (intr s))
(assert (> (len s) mark))
(assert (>= nested 0))
(echo "@check premise 2B.1-finalizers-run-uninterruptible sat")
(check-sat)
(assert (not (and (>= (unint s) 1)
                  (>= (+ (unint s) nested) 1)
                  (not (deliverable s))
                  (not (deliverable (fin-step s)))
                  (= (unint (fin-step s)) (unint s)))))
(echo "@check obligation 2B.1-finalizers-run-uninterruptible unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2B.2  Exact depth restoration: after closeTo returns, unint == u0.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (not (> (len s) mark)))
(echo "@check premise 2B.2-mask-depth-restored-exactly sat")
(check-sat)
(assert (not (= (unint (exit-mask s)) u0)))
(echo "@check obligation 2B.2-mask-depth-restored-exactly unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.1  An interrupt arriving while masked is recorded and aborts nothing.
; ---------------------------------------------------------------------------
(push)
(assert (> (unint s) 0))
(assert (not (intr s)))
(echo "@check premise 2C.1-masked-interrupt-is-deferred sat")
(check-sat)
(assert (not (and (intr (interrupt s))
                  (not (deliverable (interrupt s)))
                  (= (len (interrupt s)) (len s))
                  (= (unint (interrupt s)) (unint s))
                  (= (trace (interrupt s)) (trace s)))))
(echo "@check obligation 2C.1-masked-interrupt-is-deferred unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.2  A pending interrupt is never lost by any runtime step.
; ---------------------------------------------------------------------------
(push)
(assert (intr s))
(echo "@check premise 2C.2-pending-interrupt-is-sticky sat")
(check-sat)
(assert (not (and (intr (enter-mask s))
                  (intr (exit-mask s))
                  (intr (fin-step s))
                  (intr (interrupt s)))))
(echo "@check obligation 2C.2-pending-interrupt-is-sticky unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.3  Immediate delivery: the very step that returns the mask to 0 makes a
; pending interrupt deliverable, for a plain mask exit and for closeTo.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (= u0 0))
(assert (inv s))
(assert (intr s))
(assert (not (> (len s) mark)))
(echo "@check premise 2C.3-delivery-when-mask-reaches-zero sat")
(check-sat)
(assert (not (and (not (deliverable s))
                  (deliverable (exit-mask s))
                  (= (unint (exit-mask s)) 0))))
(echo "@check obligation 2C.3-delivery-when-mask-reaches-zero unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.4  No early delivery: leaving an inner mask while an outer one is still
; held (u0 > 0) does not deliver.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (> u0 0))
(assert (inv s))
(assert (intr s))
(echo "@check premise 2C.4-no-delivery-under-outer-mask sat")
(check-sat)
(assert (not (and (not (deliverable (exit-mask s)))
                  (= (unint (exit-mask s)) u0))))
(echo "@check obligation 2C.4-no-delivery-under-outer-mask unsat")
(check-sat)
(pop)
