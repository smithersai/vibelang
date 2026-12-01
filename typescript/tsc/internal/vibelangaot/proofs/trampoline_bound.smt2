; Theorem 4 -- Bounded Native Stack Trampoline Safety
; (spec/proof-obligations.md).
;
; The program is the generic direct-style recursion of logical depth N
;     f(0) = leaf            f(n) = try { combine(n, f(n-1)) } finally { cleanup }
; where combine is UNINTERPRETED (cv, cf, ct give value, failed, errTag), a
; failed error slot short-circuits every enclosing combine, and the leaf may
; THROW a JavaScript exception (leaf-throws) that unwinds every frame.
;
; Direct machine (unbounded native recursion), state Abs, indexed by frames:
;   phase 0  descending: n calls still to make
;   phase 1  returning:  frame i-1 exits, frame i combines
;   phase 3  throwing:   frame i-1 exits through its finally, frame i is next
;   phase 2  done:       (val, fl, tag, thr) is the result, fin finallys ran
;
; Trampolined machine, state Tr, transcribed from emitEffectCall (bunemit/
; expr.go) and $Trampoline (bunemit/rtlib/core.go). It knows NO frame index.
; It has two stacks:
;   nat   live NATIVE frames of f. They stay live across a bounce: the
;         frame at syncDepth == MAX calls $Trampoline and waits for it.
;   gen   suspended generator twins on $Trampoline's HEAP stack.
;   drv   1 while a $Trampoline driver frame (and the generator frame it is
;         resuming) sit on top of the native frames.
;   d     rt.syncDepth. The driver stores 0 before every step and restores
;         the entry depth in its finally, on return and on throw alike.
;   peak  ghost: the deepest native stack ever reached (nat + 2 * drv).
; The frame a pop resumes is derived from the stack HEIGHT (nat + gen). A
; throw is delivered with top.throw() to each suspended generator in turn,
; so every finally runs.
;
; 4A is an inductive invariant over ALL states and ALL N. 4B is a lockstep
; simulation between two machines with different data paths, coupled by R.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(define-const MAX_SYNC_DEPTH Int 256)
; Native frames above the entry: MAX + 1 frames of f, the driver, and the one
; generator frame it is resuming.
(define-const NATIVE_BOUND Int (+ MAX_SYNC_DEPTH 3))

(declare-const N Int)
(declare-const base Int)
(declare-const leaf-throws Bool)
(declare-fun cv (Int Int) Int)
(declare-fun cf (Int Int) Bool)
(declare-fun ct (Int Int) Int)

(declare-datatypes ((Abs 0)) ((
  (mk-abs (phase Int) (n Int) (i Int) (val Int) (fl Bool) (tag Int) (thr Bool) (fin Int)))))

(declare-datatypes ((Tr 0)) ((
  (mk-tr (mode Int) (rem Int) (nat Int) (gen Int) (drv Int) (d Int)
         (tval Int) (tfl Bool) (ttag Int) (tthr Bool) (tfin Int) (peak Int)))))

(define-fun max2 ((x Int) (y Int)) Int (ite (>= x y) x y))

; ---- the direct machine ---------------------------------------------------
(define-fun direct-step ((a Abs)) Abs
  (ite (= (phase a) 0)
       (ite (> (n a) 0)
            (mk-abs 0 (- (n a) 1) (i a) (val a) (fl a) (tag a) (thr a) (fin a))
            (ite leaf-throws
                 (mk-abs 3 0 1 (val a) (fl a) (tag a) true (fin a))
                 (mk-abs 1 0 1 base false 0 false (fin a))))
  (ite (or (= (phase a) 1) (= (phase a) 3))
       (ite (> (i a) N)
            (mk-abs 2 (n a) (i a) (val a) (fl a) (tag a) (thr a) (+ (fin a) 1))
            (ite (or (= (phase a) 3) (fl a))
                 (mk-abs (phase a) (n a) (+ (i a) 1) (val a) (fl a) (tag a) (thr a) (+ (fin a) 1))
                 (mk-abs 1 (n a) (+ (i a) 1)
                         (cv (i a) (val a)) (cf (i a) (val a)) (ct (i a) (val a)) false (+ (fin a) 1))))
       a)))

; ---- the trampolined machine ----------------------------------------------
; A native frame bounces when rt.syncDepth has reached the limit.
; BEGIN bounce-guard
(define-fun bounces ((t Tr)) Bool
  (and (= (drv t) 0) (>= (d t) MAX_SYNC_DEPTH)))
; END bounce-guard

; A call. Native mode: recurse natively, or hand the callee's generator twin
; to $Trampoline (the caller and all its native ancestors stay live). Heap
; mode: the running generator yields the callee's twin; the driver pushes it.
; BEGIN call
(define-fun tr-call ((t Tr)) Tr
  (ite (= (drv t) 1)
       (mk-tr 0 (- (rem t) 1) (nat t) (+ (gen t) 1) 1 0
              (tval t) (tfl t) (ttag t) (tthr t) (tfin t) (peak t))
  (ite (bounces t)
       (mk-tr 0 (- (rem t) 1) (nat t) 1 1 0
              (tval t) (tfl t) (ttag t) (tthr t) (tfin t) (max2 (peak t) (+ (nat t) 2)))
       (mk-tr 0 (- (rem t) 1) (+ (nat t) 1) 0 0 (+ (d t) 1)
              (tval t) (tfl t) (ttag t) (tthr t) (tfin t) (max2 (peak t) (+ (nat t) 1))))))
; END call

; The top frame exits, by return or by throw. Its finally runs (tfin + 1).
; Heap mode: the top generator is popped; when it was the last one the
; driver's own finally restores the entry depth and control is back in the
; native caller. Native mode: the frame's finally restores its caller's depth.
(define-fun pop-nat ((t Tr)) Int (ite (= (drv t) 1) (nat t) (- (nat t) 1)))
; BEGIN unwind
(define-fun pop-gen ((t Tr)) Int (ite (= (drv t) 1) (- (gen t) 1) 0))
; END unwind
(define-fun pop-drv ((t Tr)) Int (ite (and (= (drv t) 1) (> (pop-gen t) 0)) 1 0))
; BEGIN restore-depth
(define-fun pop-d ((t Tr)) Int
  (ite (= (drv t) 1)
       (ite (> (pop-gen t) 0) 0 MAX_SYNC_DEPTH)
       (ite (> (d t) 0) (- (d t) 1) 0)))
; END restore-depth

; The frame resumed after a pop, derived from the stack height alone.
(define-fun resumed ((t Tr)) Int (+ (- N (+ (pop-nat t) (pop-gen t))) 1))

(define-fun tr-exit ((t Tr)) Tr
  (let ((live (+ (pop-nat t) (pop-gen t))) (r (resumed t)))
    (ite (= live 0)
         (mk-tr 2 (rem t) 0 0 0 (pop-d t) (tval t) (tfl t) (ttag t) (tthr t) (+ (tfin t) 1) (peak t))
    (ite (or (= (mode t) 3) (tfl t))
         (mk-tr (mode t) (rem t) (pop-nat t) (pop-gen t) (pop-drv t) (pop-d t)
                (tval t) (tfl t) (ttag t) (tthr t) (+ (tfin t) 1) (peak t))
         (mk-tr 1 (rem t) (pop-nat t) (pop-gen t) (pop-drv t) (pop-d t)
                (cv r (tval t)) (cf r (tval t)) (ct r (tval t)) false (+ (tfin t) 1) (peak t))))))

(define-fun tramp-step ((t Tr)) Tr
  (ite (= (mode t) 0)
       (ite (> (rem t) 0)
            (tr-call t)
            (ite leaf-throws
                 (mk-tr 3 0 (nat t) (gen t) (drv t) (d t) (tval t) (tfl t) (ttag t) true (tfin t) (peak t))
                 (mk-tr 1 0 (nat t) (gen t) (drv t) (d t) base false 0 false (tfin t) (peak t))))
  (ite (or (= (mode t) 1) (= (mode t) 3)) (tr-exit t) t)))

(define-fun native-depth ((t Tr)) Int (+ (nat t) (* 2 (drv t))))

; The concrete invariant.
(define-fun inv ((t Tr)) Bool
  (and (>= N 0)
       (<= 0 (d t)) (<= (d t) MAX_SYNC_DEPTH)
       (or (= (drv t) 0) (= (drv t) 1))
       (>= (gen t) 0)
       (= (= (drv t) 1) (>= (gen t) 1))
       (=> (= (drv t) 1) (and (= (nat t) (+ MAX_SYNC_DEPTH 1)) (= (d t) 0)))
       (=> (and (= (drv t) 0) (>= (nat t) 1)) (= (d t) (- (nat t) 1)))
       (<= 0 (nat t)) (<= (nat t) (+ MAX_SYNC_DEPTH 1))
       (=> (not (= (mode t) 2)) (>= (nat t) 1))
       (=> (= (mode t) 2) (and (= (nat t) 0) (= (gen t) 0) (= (d t) 0)))
       (<= (native-depth t) (peak t))
       (<= (peak t) NATIVE_BOUND)))

; The abstract invariant: every exited frame ran its finally exactly once.
(define-fun abs-inv ((a Abs)) Bool
  (and (>= N 0)
       (=> (= (phase a) 0) (and (<= 0 (n a)) (<= (n a) N) (= (fin a) 0)))
       (=> (or (= (phase a) 1) (= (phase a) 3))
           (and (<= 1 (i a)) (<= (i a) (+ N 1)) (= (fin a) (- (i a) 1))))
       (=> (= (phase a) 3) (thr a))
       (=> (= (phase a) 1) (not (thr a)))
       (=> (= (phase a) 2) (= (fin a) (+ N 1)))
       (or (= (phase a) 0) (= (phase a) 1) (= (phase a) 2) (= (phase a) 3))))

; The coupling: same control state, same registers, and the two stacks
; together hold exactly the frames the direct machine has live.
(define-fun R ((t Tr) (a Abs)) Bool
  (and (= (mode t) (phase a))
       (=> (= (phase a) 0) (and (= (rem t) (n a)) (= (+ (nat t) (gen t)) (+ (- N (n a)) 1))))
       (=> (or (= (phase a) 1) (= (phase a) 3)) (= (+ (nat t) (gen t)) (+ (- N (i a)) 2)))
       (= (tval t) (val a)) (= (tfl t) (fl a)) (= (ttag t) (tag a))
       (= (tthr t) (thr a)) (= (tfin t) (fin a))))

(define-fun init-tr () Tr (mk-tr 0 N 1 0 0 0 0 false 0 false 0 1))
(define-fun init-abs () Abs (mk-abs 0 N 0 0 false 0 false 0))

(declare-const t Tr)
(declare-const a Abs)

; ---------------------------------------------------------------------------
; Sanity: the machines run. A depth-1 recursion returns the combined value;
; with a throwing leaf it ends thrown after BOTH finallys ran; and a state
; at the depth limit really does hand the next call to the heap driver.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-run-completes-and-bounce-is-reachable sat")
(assert (= N 1))
(assert (not (cf 1 base)))
(define-const r4 Tr (tramp-step (tramp-step (tramp-step (tramp-step init-tr)))))
(assert (=> (not leaf-throws)
            (and (= (mode r4) 2) (= (tval r4) (cv 1 base)) (not (tfl r4)) (not (tthr r4)))))
(assert (=> leaf-throws (and (= (mode r4) 2) (tthr r4))))
(assert (and (= (tfin r4) 2) (= (peak r4) 2) (= (d r4) 0)))
(assert (inv t))
(assert (and (= (mode t) 0) (> (rem t) 0) (bounces t)))
(assert (and (= (drv (tramp-step t)) 1) (= (gen (tramp-step t)) 1) (= (nat (tramp-step t)) 257)))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.1  The invariants and the coupling hold initially, for every N >= 0.
; ---------------------------------------------------------------------------
(push)
(assert (>= N 0))
(echo "@check premise 4A.1-invariant-holds-initially sat")
(check-sat)
(assert (not (and (inv init-tr) (abs-inv init-abs) (R init-tr init-abs))))
(echo "@check obligation 4A.1-invariant-holds-initially unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.2  The concrete invariant is inductive: every step (native call,
; bounce, heap call, leaf return, leaf throw, native return, generator
; return, throw through a native frame, throw through a suspended generator,
; driver exit) preserves it. R supplies the stack height.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(echo "@check premise 4A.2-invariant-is-inductive sat")
(check-sat)
(assert (not (inv (tramp-step t))))
(echo "@check obligation 4A.2-invariant-is-inductive unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.3  The bound, for any N: at most MAX_SYNC_DEPTH + 1 native frames of f
; are ever live, and with the driver and the generator frame it resumes the
; native stack never exceeds MAX_SYNC_DEPTH + 3. Everything deeper is on the
; heap stack, which holds exactly the frames beyond the native limit.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(echo "@check premise 4A.3-native-stack-is-bounded sat")
(check-sat)
(assert (not (and (<= (nat t) (+ MAX_SYNC_DEPTH 1))
                  (<= (native-depth t) NATIVE_BOUND)
                  (<= (peak t) NATIVE_BOUND)
                  (<= (peak (tramp-step t)) NATIVE_BOUND)
                  (=> (= (phase a) 0)
                      (= (gen t) (max2 0 (- (+ (- N (n a)) 1) (+ MAX_SYNC_DEPTH 1))))))))
(echo "@check obligation 4A.3-native-stack-is-bounded unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.4  At the limit the call goes to the heap and syncDepth is reset. The
; native frames below the driver stay LIVE (nat is unchanged, not emptied),
; and every further call grows the heap stack only.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (and (= (mode t) 0) (> (rem t) 1)))
(assert (= (d t) MAX_SYNC_DEPTH))
(assert (= (drv t) 0))
(define-const s1 Tr (tramp-step t))
(define-const s2 Tr (tramp-step s1))
(echo "@check premise 4A.4-limit-bounces-to-heap-and-resets-depth sat")
(check-sat)
(assert (not (and (= (drv s1) 1) (= (gen s1) 1) (= (d s1) 0)
                  (= (nat s1) (nat t)) (= (nat s1) (+ MAX_SYNC_DEPTH 1))
                  (= (gen s2) 2) (= (nat s2) (nat t)) (= (d s2) 0)
                  (= (native-depth s2) (native-depth s1)))))
(echo "@check obligation 4A.4-limit-bounces-to-heap-and-resets-depth unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.5  syncDepth is restored on EVERY exit, return or throw: leaving the
; driver gives the native caller its entry depth back, leaving a native
; frame gives its caller's, and a finished run ends at depth 0.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(assert (or (= (mode t) 1) (= (mode t) 3)))
(define-const x1 Tr (tramp-step t))
(echo "@check premise 4A.5-sync-depth-restored-on-return-and-throw sat")
(check-sat)
(assert (not (and (=> (and (= (drv t) 1) (= (gen t) 1))
                      (and (= (drv x1) 0) (= (d x1) MAX_SYNC_DEPTH) (= (d x1) (- (nat x1) 1))))
                  (=> (and (= (drv t) 0) (> (nat t) 1)) (= (d x1) (- (d t) 1)))
                  (=> (= (mode x1) 2) (= (d x1) 0))
                  (= (tfin x1) (+ (tfin t) 1)))))
(echo "@check obligation 4A.5-sync-depth-restored-on-return-and-throw unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4A.6  The bound is not vacuous: at the leaf the direct machine has N + 1
; frames live, so for N beyond the limit unbounded direct recursion exceeds
; any fixed native bound while the trampolined native stack does not.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(assert (and (= (phase a) 0) (= (n a) 0)))
(assert (> N NATIVE_BOUND))
(echo "@check premise 4A.6-direct-recursion-is-unbounded sat")
(check-sat)
(assert (not (and (= (+ (nat t) (gen t)) (+ N 1))
                  (> (+ N 1) NATIVE_BOUND)
                  (<= (native-depth t) NATIVE_BOUND)
                  (= (gen t) (- N MAX_SYNC_DEPTH)))))
(echo "@check obligation 4A.6-direct-recursion-is-unbounded unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.1  The abstract invariant is inductive: on return and on throw every
; frame's finally runs exactly once.
; ---------------------------------------------------------------------------
(push)
(assert (abs-inv a))
(echo "@check premise 4B.1-every-finally-runs-once sat")
(check-sat)
(assert (not (abs-inv (direct-step a))))
(echo "@check obligation 4B.1-every-finally-runs-once unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.2  Lockstep simulation: from any coupled pair, one step of the
; trampolined machine and one step of the direct machine are coupled again.
; The trampolined step picks the resumed frame from its stack height and
; never reads the direct machine's frame index.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(echo "@check premise 4B.2-trampoline-simulates-direct-recursion sat")
(check-sat)
(assert (not (R (tramp-step t) (direct-step a))))
(echo "@check obligation 4B.2-trampoline-simulates-direct-recursion unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.3  A throw unwinds through suspended parent generators one at a time.
; Each step pops exactly one generator, runs its finally, keeps the throw
; pending and touches no native frame; nothing is skipped.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(assert (and (= (mode t) 3) (>= (gen t) 2)))
(define-const u1 Tr (tramp-step t))
(echo "@check premise 4B.3-throw-unwinds-every-suspended-generator sat")
(check-sat)
(assert (not (and (= (mode u1) 3) (tthr u1)
                  (= (gen u1) (- (gen t) 1))
                  (= (nat u1) (nat t))
                  (= (tfin u1) (+ (tfin t) 1))
                  (= (d u1) 0) (= (drv u1) 1)
                  (= (phase (direct-step a)) 3)
                  (= (i (direct-step a)) (+ (i a) 1)))))
(echo "@check obligation 4B.3-throw-unwinds-every-suspended-generator unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 4B.4  Result preservation: when the trampolined run is done, so is the
; direct run, with the same (value, failed, errTag), the same thrown flag,
; all N + 1 finallys run, an empty stack and the entry syncDepth.
; ---------------------------------------------------------------------------
(push)
(assert (inv t))
(assert (abs-inv a))
(assert (R t a))
(assert (= (mode t) 2))
(echo "@check premise 4B.4-terminal-results-are-equal sat")
(check-sat)
(assert (not (and (= (phase a) 2)
                  (= (tval t) (val a)) (= (tfl t) (fl a)) (= (ttag t) (tag a)) (= (tthr t) (thr a))
                  (= (tfin t) (+ N 1))
                  (= (nat t) 0) (= (gen t) 0) (= (d t) 0)
                  (= (tramp-step t) t) (= (direct-step a) a))))
(echo "@check obligation 4B.4-terminal-results-are-equal unsat")
(check-sat)
(pop)
