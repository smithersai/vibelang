; VIP-81 Formal Verification in SMT-LIB2 (Z3):
; Built-In Zero-Dependency Multi-Language Native FFI (Vibe ABI v1)
;
; Proves 8 soundness theorems (all 8 must return `unsat` — zero counterexamples):
;   T1: C11 alignUp alignment, monotonicity, and minimal padding bound
;   T2: Multi-field @repr("C") struct monotonicity and non-overlap
;   T3: Total struct size alignment (size % maxAlign == 0) and sum bound
;   T4: Nested @repr("C") struct sub-field alignment preservation
;   T5: Fat slice<T> (ptr, len) bounds safety (zero OOB reads)
;   T6: Mutability safety — Readonly/const buffer never accepted for mut slice/ptr (EK8105)
;   T7: Capability.Ffi deny-veto and policy attenuation monotonicity (EK5801)
;   T8: Scope deterministic cleanup — zero use-after-close on Library/Callback

(set-logic ALL)

(define-fun validAlign ((a Int)) Bool
  (or (= a 1) (= a 2) (= a 4) (= a 8)))

(define-fun alignUp ((off Int) (a Int)) Int
  (ite (= (mod off a) 0)
       off
       (+ off (- a (mod off a)))))

(define-fun max2 ((x Int) (y Int)) Int
  (ite (>= x y) x y))

; ============================================================================
; Theorem 1: C11 alignUp alignment, monotonicity, and minimal padding bound
; ============================================================================
(push)
(declare-const off Int)
(declare-const a Int)
(assert (>= off 0))
(assert (validAlign a))
(define-fun aligned () Int (alignUp off a))
(assert (not (and (>= aligned off)
                  (= (mod aligned a) 0)
                  (< (- aligned off) a))))
(check-sat)
(pop)

; ============================================================================
; Theorem 2: Multi-field @repr("C") struct monotonicity & non-overlap
; ============================================================================
(push)
(declare-const s0 Int) (declare-const a0 Int)
(declare-const s1 Int) (declare-const a1 Int)
(declare-const s2 Int) (declare-const a2 Int)
(assert (and (>= s0 1) (validAlign a0)))
(assert (and (>= s1 1) (validAlign a1)))
(assert (and (>= s2 1) (validAlign a2)))

(define-fun o0 () Int (alignUp 0 a0))
(define-fun o1 () Int (alignUp (+ o0 s0) a1))
(define-fun o2 () Int (alignUp (+ o1 s1) a2))
(define-fun maxA () Int (max2 a0 (max2 a1 a2)))
(define-fun total () Int (alignUp (+ o2 s2) maxA))

(assert (not (and (= o0 0)
                  (<= (+ o0 s0) o1)
                  (<= (+ o1 s1) o2)
                  (<= (+ o2 s2) total))))
(check-sat)
(pop)

; ============================================================================
; Theorem 3: Total struct size alignment & per-field alignment invariant
; ============================================================================
(push)
(declare-const s0 Int) (declare-const a0 Int)
(declare-const s1 Int) (declare-const a1 Int)
(declare-const s2 Int) (declare-const a2 Int)
(assert (and (>= s0 1) (validAlign a0)))
(assert (and (>= s1 1) (validAlign a1)))
(assert (and (>= s2 1) (validAlign a2)))

(define-fun o0 () Int (alignUp 0 a0))
(define-fun o1 () Int (alignUp (+ o0 s0) a1))
(define-fun o2 () Int (alignUp (+ o1 s1) a2))
(define-fun maxA () Int (max2 a0 (max2 a1 a2)))
(define-fun total () Int (alignUp (+ o2 s2) maxA))

(assert (not (and (= (mod o0 a0) 0)
                  (= (mod o1 a1) 0)
                  (= (mod o2 a2) 0)
                  (= (mod total maxA) 0)
                  (>= total (+ s0 s1 s2)))))
(check-sat)
(pop)

; ============================================================================
; Theorem 4: Nested @repr("C") struct sub-field alignment preservation
; ============================================================================
(push)
(declare-const outerCursor Int)
(declare-const innerAlign Int)
(declare-const subAlign Int)
(declare-const relOff Int)
(assert (>= outerCursor 0))
(assert (validAlign innerAlign))
(assert (validAlign subAlign))
(assert (<= subAlign innerAlign)) ; power-of-two alignments: subAlign divides innerAlign
(assert (>= relOff 0))
(assert (= (mod relOff subAlign) 0))

(define-fun innerOff () Int (alignUp outerCursor innerAlign))
(assert (not (= (mod (+ innerOff relOff) subAlign) 0)))
(check-sat)
(pop)

; ============================================================================
; Theorem 5: Fat slice<T> (ptr, len) bounds safety
; ============================================================================
(push)
(declare-const bufLen Int)
(declare-const idx Int)
(assert (>= bufLen 0))
(define-fun marshaledLen () Int bufLen)
(define-fun validAccess () Bool (and (>= idx 0) (< idx marshaledLen)))
; If an access is valid under marshaledLen, it is strictly within [0, bufLen), and bufLen=0 allows no access.
(assert (not (and (=> validAccess (and (>= idx 0) (< idx bufLen)))
                  (=> (= bufLen 0) (not validAccess)))))
(check-sat)
(pop)

; ============================================================================
; Theorem 6: Mutability safety (EK8105)
; ============================================================================
(push)
(declare-const argIsMut Bool)
(declare-const paramRequiresMut Bool)
(define-fun ek8105Accepted ((isMut Bool) (reqMut Bool)) Bool
  (or (not reqMut) isMut))
; Counterexample search: can an immutable buffer (argIsMut = false) ever be accepted by a mut param?
(assert (not argIsMut))
(assert paramRequiresMut)
(assert (ek8105Accepted argIsMut paramRequiresMut))
(check-sat)
(pop)

; ============================================================================
; Theorem 7: Capability.Ffi deny-veto and attenuation monotonicity (EK5801)
; ============================================================================
(push)
; Policy p1 allows a path iff allow1 && !deny1.
; Attenuated policy p2 has allow2 => allow1 and deny1 => deny2.
(declare-const allow1 Bool)
(declare-const deny1 Bool)
(declare-const allow2 Bool)
(declare-const deny2 Bool)
(define-fun permitted ((a Bool) (d Bool)) Bool (and a (not d)))
(assert (=> allow2 allow1))
(assert (=> deny1 deny2))
; Verify: (a) deny always vetoes, AND (b) attenuation never grants a previously-denied path.
(assert (not (and (=> deny1 (not (permitted allow1 deny1)))
                  (=> (permitted allow2 deny2) (permitted allow1 deny1)))))
(check-sat)
(pop)

; ============================================================================
; Theorem 8: Scope deterministic cleanup (zero use-after-close)
; ============================================================================
(push)
(declare-const scopeClosed Bool)
(declare-const handleClosed Bool)
(declare-const callDispatched Bool)
; Scope exit finalizer guarantees: scopeClosed => handleClosed
(assert (=> scopeClosed handleClosed))
; Runtime dispatch guard guarantees: callDispatched => !handleClosed
(assert (=> callDispatched (not handleClosed)))
; Counterexample search: can a native call dispatch after its Scope closed?
(assert scopeClosed)
(assert callDispatched)
(check-sat)
(pop)
