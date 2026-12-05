; Theorem 2 -- LIFO Scope Unwinding & Uninterruptible Mask Restoration
; (spec/proof-obligations.md).
;
; Transcribed from $ScopeStack.closeTo/closeAsync and the mask methods of
; $EffectRT (packages/aot-runtime/src/scope.ts, rt.ts and the emitted
; bunemit/rtlib/core.go). A finalizer is NOT atomic. Its invocation, its
; suspension on a returned promise and its settlement are separate
; transitions, and it may fail three ways: write the error slot, throw, or
; reject. Interrupts may arrive between any two transitions.
;
; State  st = (len, unint, pend, deliv, phase, cur, fails, trace)
;   len    |scopes|: registered finalizers f_0 .. f_{len-1}
;   unint  the uninterruptible mask depth
;   pend   pendingInterrupt: an interrupt arrived while masked
;   deliv  ghost: number of interrupts raised into the error slot so far
;   phase  0 = at the loop head, 1 = suspended on finalizer cur's promise
;   cur    the finalizer popped last
;   fails  ghost: finalizer failures folded into the Cause so far
;   trace  ghost event log: 2*i = f_i invoked, 2*i+1 = f_i settled
;
; closeTo(mark):
;     prev = unint; unint++                      (enterUninterruptible)
;     while (len > mark) { pop; invoke; [await]; settle }
;     restoreMask(prev)        emitted runtime
;     exitUninterruptible()    rt.ts
; It is proved for ARBITRARY len0, mark and u0 by induction on the loop.
; k is a Skolem index, so ordering claims hold at every trace position.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(declare-datatypes ((St 0)) ((
  (mk-st (len Int) (unint Int) (pend Bool) (deliv Int) (phase Int) (cur Int)
         (fails Int) (trace (Seq Int))))))

; Finalizer outcomes. OK and SLOT return undefined, THROW throws
; synchronously, ASYNC returns a promise (which later resolves or rejects).
(define-const OK Int 0)
(define-const SLOT Int 1)
(define-const THROW Int 2)
(define-const ASYNC Int 3)

; checkInterrupt(): deliver a deferred interrupt once the mask is 0.
; BEGIN check
(define-fun check ((s St)) St
  (ite (and (= (unint s) 0) (pend s))
       (mk-st (len s) (unint s) false (+ (deliv s) 1) (phase s) (cur s) (fails s) (trace s))
       s))
; END check

; BEGIN enter
(define-fun enter-mask ((s St)) St
  (mk-st (len s) (+ (unint s) 1) (pend s) (deliv s) (phase s) (cur s) (fails s) (trace s)))
; END enter

; exitUninterruptible(): relative decrement, clamped at 0, then check.
(define-fun exit-mask ((s St)) St
  (let ((n (- (unint s) 1)))
    (let ((x (mk-st (len s) (ite (< n 0) 0 n) (pend s) (deliv s) (phase s) (cur s) (fails s) (trace s))))
      (ite (> n 0) x (check x)))))

; restoreMask(prev): ABSOLUTE write of a captured depth, then check at 0.
; BEGIN restore
(define-fun restore-mask ((s St) (p Int)) St
  (let ((x (mk-st (len s) p (pend s) (deliv s) (phase s) (cur s) (fails s) (trace s))))
    (ite (= p 0) (check x) x)))
; END restore

; interrupt(by): deferred while masked, raised at once otherwise. It never
; changes len, phase, cur or trace, so it cannot abort anything by itself.
(define-fun interrupt ((s St)) St
  (ite (> (unint s) 0)
       (mk-st (len s) (unint s) true (deliv s) (phase s) (cur s) (fails s) (trace s))
       (mk-st (len s) (unint s) false (+ (deliv s) 1) (phase s) (cur s) (fails s) (trace s))))

(define-fun failed-outcome ((o Int)) Int (ite (or (= o SLOT) (= o THROW)) 1 0))

; One loop iteration up to the first suspension point: pop f_{len-1}, clear,
; invoke. A synchronous outcome settles in the same step ($settle); ASYNC
; leaves the close suspended on the promise.
; BEGIN finstep
(define-fun fin-invoke ((s St) (o Int)) St
  (let ((i (- (len s) 1)))
    (ite (= o ASYNC)
         (mk-st i (unint s) (pend s) (deliv s) 1 i (fails s)
                (seq.++ (trace s) (seq.unit (* 2 i))))
         (mk-st i (unint s) (pend s) (deliv s) 0 i (+ (fails s) (failed-outcome o))
                (seq.++ (trace s) (seq.unit (* 2 i)) (seq.unit (+ (* 2 i) 1)))))))
; END finstep

; closeAsync resumes: the awaited promise resolved, or rejected (-> rt.die).
; BEGIN settle
(define-fun fin-settle ((s St) (rejected Bool)) St
  (mk-st (len s) (unint s) (pend s) (deliv s) 0 (cur s) (+ (fails s) (ite rejected 1 0))
         (seq.++ (trace s) (seq.unit (+ (* 2 (cur s)) 1)))))
; END settle

; BEGIN deliverable
(define-fun deliverable ((s St)) Bool
  (and (pend s) (= (unint s) 0)))
; END deliverable

(declare-const len0 Int)
(declare-const mark Int)
(declare-const u0 Int)
(declare-const d0 Int)
(declare-const p0 Bool)
(declare-const s St)
(declare-const k Int)
(declare-const o Int)
(declare-const rej Bool)
(declare-const m Int)

(define-fun wf () Bool
  (and (<= 0 mark) (<= mark len0) (>= u0 0)))
(define-fun outcome ((x Int)) Bool (and (<= OK x) (<= x ASYNC)))

; Loop invariant of closeTo/closeAsync, at every transition boundary.
(define-fun inv ((x St)) Bool
  (and (= (unint x) (+ u0 1))
       (<= mark (len x))
       (<= (len x) len0)
       (or (= (phase x) 0) (= (phase x) 1))
       (=> (= (phase x) 1) (and (= (cur x) (len x)) (< (len x) len0)))
       (= (seq.len (trace x)) (- (* 2 (- len0 (len x))) (phase x)))
       (= (deliv x) d0)
       (>= (fails x) 0)))

; Position j of the trace: invoke f_{len0-1-j/2} at even j, its settlement at
; odd j. So every settlement directly follows its own invocation and comes
; before the next finalizer starts (strict LIFO, no overlap).
(define-fun ordered-at ((x St) (j Int)) Bool
  (=> (and (<= 0 j) (< j (seq.len (trace x))))
      (= (seq.nth (trace x) j) (+ (* 2 (- (- len0 1) (div j 2))) (mod j 2)))))

(define-fun entry () St (mk-st len0 u0 p0 d0 0 0 0 (as seq.empty (Seq Int))))

; ---------------------------------------------------------------------------
; Sanity: a concrete run. Three finalizers, closeTo(1) from mask depth 0.
; f_2 suspends, an interrupt arrives during the suspension, f_2 rejects, f_1
; throws. The run exists, logs [invoke 2, settle 2, invoke 1, settle 1],
; records two failures, defers the interrupt and delivers it once at exit.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-concrete-close-run sat")
(define-const c0 St (mk-st 3 0 false 0 0 0 0 (as seq.empty (Seq Int))))
(define-const c1 St (enter-mask c0))
(define-const c2 St (fin-invoke c1 ASYNC))
(define-const c3 St (interrupt c2))
(define-const c4 St (fin-settle c3 true))
(define-const c5 St (fin-invoke c4 THROW))
(define-const c6 St (restore-mask c5 0))
(assert (= (trace c6) (seq.++ (seq.unit 4) (seq.unit 5) (seq.unit 2) (seq.unit 3))))
(assert (and (= (len c6) 1) (= (fails c6) 2) (= (phase c2) 1) (= (phase c6) 0)))
(assert (and (pend c3) (= (deliv c3) 0) (= (deliv c5) 0)))
(assert (not (deliverable c3)))
(assert (not (deliverable c5)))
(assert (and (= (deliv c6) 1) (not (pend c6)) (= (unint c6) 0)))
(assert (= (exit-mask c5) c6))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.1  Base: the invariant holds on loop entry.
; ---------------------------------------------------------------------------
(push)
(define-const b-entry St (enter-mask entry))
(assert wf)
(echo "@check premise 2A.1-close-invariant-base sat")
(check-sat)
(assert (not (and (inv b-entry) (ordered-at b-entry k))))
(echo "@check obligation 2A.1-close-invariant-base unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.2  Step at the loop head: invoking the top finalizer with ANY outcome
; (success, slot failure, throw, suspension) preserves the invariant and
; extends the LIFO order, with an interrupt arriving before or after it.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (outcome o))
(assert (inv s))
(assert (= (phase s) 0))
(assert (ordered-at s k))
(assert (> (len s) mark))
(echo "@check premise 2A.2-invoke-preserves-invariant sat")
(check-sat)
(assert (not (and (inv (fin-invoke s o))
                  (ordered-at (fin-invoke s o) k)
                  (inv (fin-invoke (interrupt s) o))
                  (ordered-at (fin-invoke (interrupt s) o) k)
                  (inv (interrupt (fin-invoke s o)))
                  (ordered-at (interrupt (fin-invoke s o)) k)
                  (= (len (fin-invoke s o)) (- (len s) 1)))))
(echo "@check obligation 2A.2-invoke-preserves-invariant unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.3  Step while suspended: the awaited finalizer settles (resolved or
; rejected) before anything else in the close happens. Settlement preserves
; the invariant, logs the settlement of the SAME finalizer directly after
; its invocation, and returns to the loop head.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (= (phase s) 1))
(assert (ordered-at s k))
(assert (ordered-at s (- (seq.len (trace s)) 1)))
(echo "@check premise 2A.3-settle-preserves-invariant sat")
(check-sat)
(assert (not (and (inv (fin-settle s rej))
                  (ordered-at (fin-settle s rej) k)
                  (inv (fin-settle (interrupt s) rej))
                  (ordered-at (fin-settle (interrupt s) rej) k)
                  (= (phase (fin-settle s rej)) 0)
                  (= (seq.nth (trace s) (- (seq.len (trace s)) 1)) (* 2 (cur s)))
                  (= (len (fin-settle s rej)) (len s)))))
(echo "@check obligation 2A.3-settle-preserves-invariant unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.4  Exit: when the loop stops, |scopes| == mark, every finalizer above
; mark was invoked and settled exactly once, the first invoked was
; f_{len0-1}, the last settled was f_mark, each settlement directly follows
; its invocation, and the next invocation is the next finalizer down.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (= (phase s) 0))
(assert (not (> (len s) mark)))
(assert (< mark len0))
(assert (ordered-at s 0))
(assert (ordered-at s (* 2 k)))
(assert (ordered-at s (+ (* 2 k) 1)))
(assert (ordered-at s (+ (* 2 k) 2)))
(assert (ordered-at s (- (seq.len (trace s)) 1)))
(assert (<= 0 k))
(assert (< (+ (* 2 k) 2) (seq.len (trace s))))
(echo "@check premise 2A.4-close-exit-is-strict-lifo sat")
(check-sat)
(assert (not (and (= (len s) mark)
                  (= (seq.len (trace s)) (* 2 (- len0 mark)))
                  (= (seq.nth (trace s) 0) (* 2 (- len0 1)))
                  (= (seq.nth (trace s) (- (seq.len (trace s)) 1)) (+ (* 2 mark) 1))
                  (= (seq.nth (trace s) (+ (* 2 k) 1)) (+ (seq.nth (trace s) (* 2 k)) 1))
                  (= (seq.nth (trace s) (+ (* 2 k) 2)) (- (seq.nth (trace s) (* 2 k)) 2)))))
(echo "@check obligation 2A.4-close-exit-is-strict-lifo unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2A.5  A failing finalizer aborts nothing. After a slot failure, a throw or
; a rejection the close is back at the loop head with the mask held, the
; failure counted, and the next finalizer (if any) is the next one down.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (= (phase s) 0))
(assert (> (len s) (+ mark 1)))
(assert (or (= o SLOT) (= o THROW)))
(echo "@check premise 2A.5-failing-finalizer-does-not-abort-close sat")
(check-sat)
(define-const f-sync St (fin-invoke s o))
(define-const f-async St (fin-settle (fin-invoke s ASYNC) true))
(assert (not (and (= (phase f-sync) 0) (= (phase f-async) 0)
                  (= (fails f-sync) (+ (fails s) 1)) (= (fails f-async) (+ (fails s) 1))
                  (= (unint f-sync) (unint s)) (= (unint f-async) (unint s))
                  (> (len f-sync) mark) (> (len f-async) mark)
                  (= (trace f-sync) (trace f-async))
                  (= (cur (fin-invoke f-sync OK)) (- (cur f-sync) 1))
                  (= (cur (fin-invoke f-async OK)) (- (cur f-async) 1)))))
(echo "@check obligation 2A.5-failing-finalizer-does-not-abort-close unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2B.1  The mask is held across the WHOLE close: at every invocation, during
; every suspension and at every settlement unint >= 1. A pending interrupt
; is never deliverable, and one arriving mid-suspension is only recorded.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (outcome o))
(assert (inv s))
(assert (=> (= (phase s) 0) (> (len s) mark)))
(echo "@check premise 2B.1-cleanup-runs-uninterruptible sat")
(check-sat)
(define-const n1 St (ite (= (phase s) 0) (fin-invoke s o) (fin-settle s rej)))
(assert (not (and (>= (unint s) 1) (>= (unint n1) 1) (= (unint n1) (unint s))
                  (not (deliverable s)) (not (deliverable n1))
                  (not (deliverable (interrupt s)))
                  (pend (interrupt s))
                  (= (deliv (interrupt s)) (deliv s))
                  (= (deliv (check (interrupt s))) (deliv s))
                  (= (deliv n1) d0))))
(echo "@check obligation 2B.1-cleanup-runs-uninterruptible unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2B.2  Exact depth restoration: after closeTo returns, unint == u0, by
; restoreMask(prev) (emitted) and by exitUninterruptible() (rt.ts) alike.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (inv s))
(assert (= (phase s) 0))
(assert (not (> (len s) mark)))
(echo "@check premise 2B.2-mask-depth-restored-exactly sat")
(check-sat)
(assert (not (and (= (unint (restore-mask s u0)) u0)
                  (= (unint (exit-mask s)) u0)
                  (= (restore-mask s u0) (exit-mask s)))))
(echo "@check obligation 2B.2-mask-depth-restored-exactly unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2B.3  restoreMask(prev) is absolute. Whatever depth m a body left behind
; (a finalizer or a masked region that entered more often than it left),
; restoreMask(prev) returns exactly to prev; nesting to any depth composes.
; ---------------------------------------------------------------------------
(push)
(assert (and (>= u0 0) (>= m 0)))
(define-const leaked St (mk-st (len s) m (pend s) (deliv s) (phase s) (cur s) (fails s) (trace s)))
(define-const inner-prev Int (unint (enter-mask (restore-mask leaked u0))))
(echo "@check premise 2B.3-restore-mask-is-absolute sat")
(check-sat)
(assert (not (and (= (unint (restore-mask leaked u0)) u0)
                  (= (unint (restore-mask (enter-mask (enter-mask (restore-mask leaked u0))) u0)) u0)
                  (= (unint (restore-mask (restore-mask (enter-mask (enter-mask (restore-mask leaked u0))) inner-prev) u0)) u0)
                  (=> (> u0 0) (= (deliv (restore-mask leaked u0)) (deliv s)))
                  (= (len (restore-mask leaked u0)) (len s))
                  (= (trace (restore-mask leaked u0)) (trace s)))))
(echo "@check obligation 2B.3-restore-mask-is-absolute unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.1  An interrupt arriving while masked is recorded and aborts nothing.
; ---------------------------------------------------------------------------
(push)
(assert (> (unint s) 0))
(assert (not (pend s)))
(echo "@check premise 2C.1-masked-interrupt-is-deferred sat")
(check-sat)
(assert (not (and (pend (interrupt s))
                  (not (deliverable (interrupt s)))
                  (= (deliv (interrupt s)) (deliv s))
                  (= (len (interrupt s)) (len s))
                  (= (unint (interrupt s)) (unint s))
                  (= (phase (interrupt s)) (phase s))
                  (= (trace (interrupt s)) (trace s)))))
(echo "@check obligation 2C.1-masked-interrupt-is-deferred unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.2  A pending interrupt is never lost: every step either keeps it
; pending or delivers it (deliv grows by one).
; ---------------------------------------------------------------------------
(push)
(assert (pend s))
(assert (>= m 0))
(assert (outcome o))
(define-fun kept ((x St)) Bool (or (pend x) (= (deliv x) (+ (deliv s) 1))))
(echo "@check premise 2C.2-pending-interrupt-is-never-lost sat")
(check-sat)
(assert (not (and (kept (enter-mask s)) (kept (exit-mask s)) (kept (restore-mask s m))
                  (kept (fin-invoke s o)) (kept (fin-settle s rej)) (kept (interrupt s))
                  (kept (check s)))))
(echo "@check obligation 2C.2-pending-interrupt-is-never-lost unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.3  Immediate delivery, exactly once: the very step that returns the
; mask to 0 delivers a pending interrupt, for restoreMask(0) and for
; exitUninterruptible(), and a second poll delivers nothing more.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (= u0 0))
(assert (inv s))
(assert (= (phase s) 0))
(assert (pend s))
(assert (not (> (len s) mark)))
(echo "@check premise 2C.3-delivery-when-mask-reaches-zero sat")
(check-sat)
(assert (not (and (not (deliverable s))
                  (= (deliv (restore-mask s 0)) (+ d0 1))
                  (= (deliv (exit-mask s)) (+ d0 1))
                  (not (pend (restore-mask s 0)))
                  (= (unint (restore-mask s 0)) 0)
                  (= (check (restore-mask s 0)) (restore-mask s 0)))))
(echo "@check obligation 2C.3-delivery-when-mask-reaches-zero unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 2C.4  No early delivery: leaving the close while an outer mask is still
; held (u0 > 0) delivers nothing and keeps the interrupt pending.
; ---------------------------------------------------------------------------
(push)
(assert wf)
(assert (> u0 0))
(assert (inv s))
(assert (pend s))
(echo "@check premise 2C.4-no-delivery-under-outer-mask sat")
(check-sat)
(assert (not (and (= (deliv (restore-mask s u0)) d0)
                  (= (deliv (exit-mask s)) d0)
                  (pend (restore-mask s u0))
                  (pend (exit-mask s))
                  (= (unint (exit-mask s)) u0))))
(echo "@check obligation 2C.4-no-delivery-under-outer-mask unsat")
(check-sat)
(pop)
