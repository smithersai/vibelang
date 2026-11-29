; Theorem 4 -- Bounded Native Stack Trampoline Safety
; (spec/proof-obligations.md).
;
; The program is the generic direct-style recursion of logical depth N
;     f(0) = base            f(n) = combine(n, f(n-1))
; where combine is UNINTERPRETED (cv, cf, ct give value, failed, errTag) and a
; failure short-circuits every enclosing combine. Nothing about combine is
; assumed, so the result holds for every SyncFail body.
;
; Direct machine (unbounded recursion), abstract state Abs:
;   phase 0  descending: n calls still to make
;   phase 1  returning:  frame i is the next one to combine
;   phase 2  done:       (val, fl, tag) is the result
; Trampolined machine, state Tr = Abs + (d, k, peak, heap):
;   d     rt.syncDepth
;   k     native JS frames currently on the stack
;   peak  ghost: the largest native depth any frame was ever entered at
;   heap  continuations parked on the heap trampoline
;
; 4A is an inductive invariant over ALL states and ALL N. 4B is a stuttering
; simulation: every trampolined step is either exactly one direct step or a
; bounce that leaves the abstract state untouched, and two bounces never
; happen in a row.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(define-const MAX_SYNC_DEPTH Int 256)

(declare-const N Int)
(declare-const base Int)
(declare-fun cv (Int Int) Int)
(declare-fun cf (Int Int) Bool)
(declare-fun ct (Int Int) Int)

(declare-datatypes ((Abs 0)) ((
  (mk-abs (phase Int) (n Int) (i Int) (val Int) (fl Bool) (tag Int)))))

(declare-datatypes ((Tr 0)) ((
  (mk-tr (abs Abs) (d Int) (k Int) (peak Int) (heap Int)))))

(define-fun max2 ((x Int) (y Int)) Int (ite (>= x y) x y))

; One step of unbounded direct recursion.
(define-fun direct-step ((a Abs)) Abs
  (ite (= (phase a) 0)
       (ite (> (n a) 0)
            (mk-abs 0 (- (n a) 1) (i a) (val a) (fl a) (tag a))
            (mk-abs 1 0 1 base false 0))
       (ite (= (phase a) 1)
            (ite (> (i a) N)
                 (mk-abs 2 (n a) (i a) (val a) (fl a) (tag a))
                 (ite (fl a)
                      (mk-abs 1 (n a) (+ (i a) 1) (val a) true (tag a))
                      (mk-abs 1 (n a) (+ (i a) 1)
                              (cv (i a) (val a)) (cf (i a) (val a)) (ct (i a) (val a)))))
            a)))

; A frame entered while syncDepth == MAX_SYNC_DEPTH suspends instead of
; running: this is the bounce.
; BEGIN bounce-guard
(define-fun bounces ((t Tr)) Bool
  (and (= (phase (abs t)) 0) (= (d t) MAX_SYNC_DEPTH)))
; END bounce-guard

; One step of the trampolined machine.
(define-fun tramp-step ((t Tr)) Tr
  (ite (bounces t)
       ; The entered frame is native frame k+1. It suspends; all d frames
       ; below it unwind and park their continuations on the heap.
       (mk-tr (abs t) 0 0 (max2 (peak t) (+ (k t) 1)) (+ (heap t) (d t) 1))
  (ite (= (phase (abs t)) 0)
       (ite (> (n (abs t)) 0)
            ; ordinary nested call: one more native frame
            (mk-tr (direct-step (abs t)) (+ (d t) 1) (+ (k t) 1)
                   (max2 (peak t) (+ (k t) 1)) (heap t))
            ; base-case frame: entered at k+1, returns at once
            (mk-tr (direct-step (abs t)) (d t) (k t)
                   (max2 (peak t) (+ (k t) 1)) (heap t)))
  (ite (and (= (phase (abs t)) 1) (<= (i (abs t)) N))
       (ite (> (d t) 0)
            ; return into a native caller frame
            (mk-tr (direct-step (abs t)) (- (d t) 1) (- (k t) 1) (peak t) (heap t))
            ; the trampoline loop resumes one parked continuation
            (mk-tr (direct-step (abs t)) 0 0 (max2 (peak t) 1)
                   (ite (> (heap t) 0) (- (heap t) 1) 0)))
       (mk-tr (direct-step (abs t)) (d t) (k t) (peak t) (heap t))))))

(define-fun inv ((t Tr)) Bool
  (and (<= 0 (d t)) (<= (d t) MAX_SYNC_DEPTH)
       (= (k t) (d t))
       (<= 0 (peak t)) (<= (peak t) (+ MAX_SYNC_DEPTH 1))
       (>= (heap t) 0)))

(define-fun init () Tr (mk-tr (mk-abs 0 N 0 0 false 0) 0 0 0 0))

(declare-const t Tr)

; ---------------------------------------------------------------------------
; Sanity: the machine runs. A depth-1 recursion completes with the combined
; value, and a state at the depth limit really does bounce onto the heap.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-run-completes-and-bounce-is-reachable sat")
(assert (= N 1))
(assert (not (cf 1 base)))
(define-const r4 Tr (tramp-step (tramp-step (tramp-step (tramp-step init)))))
(assert (= (phase (abs r4)) 2))
(assert (= (val (abs r4)) (cv 1 base)))
(assert (not (fl (abs r4))))
(assert (= (peak r4) 2))
(assert (inv t))
(assert (bounces t))
(assert (> (n (abs t)) 0))
(assert (= (heap (tramp-step t)) (+ (heap t) 257)))
(assert (= (peak (tramp-step t)) 257))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.1  Base: the initial state satisfies the invariant for every N >= 0.
; ---------------------------------------------------------------------------
(push)
(assert (>= N 0))
(echo "@check premise 4A.1-stack-invariant-base sat")
(check-sat)
(assert (not (inv init)))
(echo "@check obligation 4A.1-stack-invariant-base unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.2  Step: every trampolined step preserves the invariant, from any state
; and for any N.
; ---------------------------------------------------------------------------
(push)
(assert (>= N 0))
(assert (inv t))
(echo "@check premise 4A.2-stack-invariant-step sat")
(check-sat)
(assert (not (inv (tramp-step t))))
(echo "@check obligation 4A.2-stack-invariant-step unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.3  Bound: under the invariant the live native depth, the depth of the
; next frame to be entered, and the historical peak are all <= 256 + 1.
; ---------------------------------------------------------------------------
(push)
(assert (>= N 0))
(assert (inv t))
(echo "@check premise 4A.3-native-depth-at-most-257 sat")
(check-sat)
(assert (not (and (<= (k t) 256)
                  (<= (+ (k t) 1) 257)
                  (<= (peak t) 257)
                  (<= (peak (tramp-step t)) 257)
                  (<= (k (tramp-step t)) 256))))
(echo "@check obligation 4A.3-native-depth-at-most-257 unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.4  Suspension: at syncDepth == MAX_SYNC_DEPTH the call suspends into a
; heap trampoline step, the native stack empties, and syncDepth resets.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (= (phase (abs t)) 0))
(assert (= (d t) MAX_SYNC_DEPTH))
(echo "@check premise 4A.4-limit-suspends-and-resets-depth sat")
(check-sat)
(assert (not (and (= (d (tramp-step t)) 0)
                  (= (k (tramp-step t)) 0)
                  (> (heap (tramp-step t)) (heap t))
                  (= (abs (tramp-step t)) (abs t)))))
(echo "@check obligation 4A.4-limit-suspends-and-resets-depth unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.1  Simulation: a non-bouncing trampolined step is exactly one step of
; unbounded direct recursion on the abstract state.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (not (bounces t)))
(echo "@check premise 4B.1-step-simulates-direct-recursion sat")
(check-sat)
(assert (not (= (abs (tramp-step t)) (direct-step (abs t)))))
(echo "@check obligation 4B.1-step-simulates-direct-recursion unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.2  Stutter: a bounce changes no observable part of the computation.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (bounces t))
(echo "@check premise 4B.2-bounce-is-a-stutter-step sat")
(check-sat)
(assert (not (and (= (abs (tramp-step t)) (abs t))
                  (= (val (abs (tramp-step t))) (val (abs t)))
                  (= (fl (abs (tramp-step t))) (fl (abs t)))
                  (= (tag (abs (tramp-step t))) (tag (abs t))))))
(echo "@check obligation 4B.2-bounce-is-a-stutter-step unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.3  Progress: the step after a bounce is never a bounce, so stuttering is
; finite and the trampolined run reaches phase 2 exactly when the direct run
; does, with the same (value, failed, errTag).
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (bounces t))
(echo "@check premise 4B.3-no-two-bounces-in-a-row sat")
(check-sat)
(assert (not (and (not (bounces (tramp-step t)))
                  (= (abs (tramp-step (tramp-step t))) (direct-step (abs t))))))
(echo "@check obligation 4B.3-no-two-bounces-in-a-row unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.4  Result: both machines start in the same abstract state, and a final
; state is final for both with an identical result triple.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (= (phase (abs t)) 2))
(echo "@check premise 4B.4-final-result-is-identical sat")
(check-sat)
(assert (not (and (= (abs init) (mk-abs 0 N 0 0 false 0))
                  (= (direct-step (abs t)) (abs t))
                  (= (abs (tramp-step t)) (abs t))
                  (not (bounces t)))))
(echo "@check obligation 4B.4-final-result-is-identical unsat")
(check-sat)
(pop)
